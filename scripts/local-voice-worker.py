"""Offline, persistent Vietnamese reference-voice worker (UTF-8 JSON Lines).

Only the explicit setup helper downloads public models. This worker never does.
The result is a local approximation of the approved reference, not Microsoft TTS.
"""
import argparse
import array
import contextlib
import gc
import importlib.util
import json
import math
import os
import pathlib
import re
import sys
import tempfile
import time
import unicodedata
import uuid
import wave

PROVIDER = 'local'
VOICE = 'Ông Ba · mô phỏng cục bộ'
ERROR = 'LOCAL_UNAVAILABLE'
MAX_LINE_BYTES = 4096
MAX_TEXT = 240
MAX_AUDIO_SECONDS = 30
SAMPLE_RATE = 48000
REFERENCE_TEXT = 'Ông Ba chào bà con nghen. Ghé tiệm chơi, uống với ông ly trà cho vui nhà vui cửa.'
UUID_NAME = re.compile(r'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')


class LocalUnavailable(Exception):
    pass


def configure_cpu_limits(threads):
    if threads not in (1, 2):
        raise LocalUnavailable()
    # ORT's intra-op setting does not control NumPy's OpenBLAS pool. On this
    # eight-thread laptop its default was eight, starving the live 3D browser.
    for name in ('OPENBLAS_NUM_THREADS', 'OMP_NUM_THREADS', 'MKL_NUM_THREADS', 'NUMEXPR_NUM_THREADS'):
        os.environ[name] = str(threads)


@contextlib.contextmanager
def quiet_sdk():
    # SDK logs can contain phonemes/viewer words. Keep stdout JSON-only and discard
    # SDK diagnostics; our own failures use a fixed, safe message below.
    with open(os.devnull, 'w', encoding='utf-8') as sink:
        saved = {}
        try:
            for descriptor in (1, 2):
                try:
                    saved[descriptor] = os.dup(descriptor)
                    os.dup2(sink.fileno(), descriptor)
                except OSError:
                    pass
            with contextlib.redirect_stdout(sink), contextlib.redirect_stderr(sink):
                yield
        finally:
            for descriptor, original in saved.items():
                os.dup2(original, descriptor)
                os.close(original)


def validate_paths(root, cache_dir, output_dir, script_root=None):
    root = pathlib.Path(root).resolve(strict=True)
    owner = pathlib.Path(script_root or pathlib.Path(__file__).resolve().parents[1]).resolve(strict=True)
    if root != owner or not (root / 'server.mjs').is_file():
        raise LocalUnavailable()
    runtime = (root / '.runtime').resolve()
    if not runtime.is_relative_to(root):
        raise LocalUnavailable()
    cache = pathlib.Path(cache_dir).resolve(strict=True)
    output = pathlib.Path(output_dir).resolve()
    if not cache.is_dir() or not cache.is_relative_to(runtime):
        raise LocalUnavailable()
    if not output.is_relative_to(runtime) or output.name != 'ai-audio':
        raise LocalUnavailable()
    output.mkdir(parents=True, exist_ok=True)
    if output.resolve() != output:
        raise LocalUnavailable()
    return root, cache, output


def parse_request(line):
    if not isinstance(line, bytes) or len(line) > MAX_LINE_BYTES:
        raise LocalUnavailable()
    request = json.loads(line.decode('utf-8'))
    if not isinstance(request, dict):
        raise LocalUnavailable()
    request_id = request.get('id')
    if not isinstance(request_id, str) or not UUID_NAME.fullmatch(request_id):
        raise LocalUnavailable()
    if str(uuid.UUID(request_id)) != request_id:
        raise LocalUnavailable()
    text = request.get('text')
    if not isinstance(text, str) or not 1 <= len(text) <= MAX_TEXT:
        raise LocalUnavailable()
    text = unicodedata.normalize('NFC', text)
    text = re.sub(r'[\x00-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2066-\u2069]', ' ', text)
    text = re.sub(r'\s+', ' ', text).strip()
    if not text:
        raise LocalUnavailable()
    return request_id, text


def pcm_audio(samples, sample_rate):
    if sample_rate != SAMPLE_RATE:
        raise LocalUnavailable()
    count = len(samples)
    if count < SAMPLE_RATE // 4 or count > SAMPLE_RATE * MAX_AUDIO_SECONDS:
        raise LocalUnavailable()
    if hasattr(samples, '__array_interface__'):
        # The model already returns NumPy audio. Keep the same float64 conversion,
        # clipping and ties-to-even rounding as the scalar path, in vector code.
        import numpy as np
        values = np.asarray(samples, dtype=np.float64)
        if values.ndim != 1 or not np.isfinite(values).all():
            raise LocalUnavailable()
        peak = float(np.max(np.abs(values)))
        energy = float(np.mean(np.square(values)))
        if peak < 0.0001 or energy < 0.00000001:
            raise LocalUnavailable()
        pcm = np.rint(np.clip(values, -1.0, 1.0) * 32767).astype('<i2')
        return pcm.tobytes(), count
    pcm = array.array('h')
    peak, energy = 0.0, 0.0
    for sample in samples:
        sample = float(sample)
        if not math.isfinite(sample):
            raise LocalUnavailable()
        peak = max(peak, abs(sample))
        energy += sample * sample
        pcm.append(round(max(-1.0, min(1.0, sample)) * 32767))
    if peak < 0.0001 or energy / count < 0.00000001:
        raise LocalUnavailable()
    if sys.byteorder != 'little':
        pcm.byteswap()
    return pcm.tobytes(), count


def write_atomic_audio(output_dir, request_id, samples, sample_rate):
    candidate = pathlib.Path(output_dir).absolute()
    output = candidate.resolve(strict=True)
    if output != candidate:
        raise LocalUnavailable()
    if not UUID_NAME.fullmatch(request_id):
        raise LocalUnavailable()
    target = output / (request_id + '.wav')
    if target.exists() or target.is_symlink():
        raise LocalUnavailable()
    pcm, frames = pcm_audio(samples, sample_rate)
    temporary = None
    try:
        fd, name = tempfile.mkstemp(prefix='.' + request_id + '-', suffix='.tmp', dir=str(output))
        temporary = pathlib.Path(name)
        with os.fdopen(fd, 'wb') as stream:
            with wave.open(stream, 'wb') as wav:
                wav.setnchannels(1)
                wav.setsampwidth(2)
                wav.setframerate(sample_rate)
                wav.writeframes(pcm)
        with wave.open(str(temporary), 'rb') as wav:
            if (wav.getnchannels(), wav.getsampwidth(), wav.getframerate(), wav.getnframes()) != (1, 2, sample_rate, frames):
                raise LocalUnavailable()
        if target.exists() or target.is_symlink():
            raise LocalUnavailable()
        os.replace(temporary, target)
        temporary = None
        return {'filename': target.name, 'durationMs': round(frames * 1000 / sample_rate), 'completed': True}
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


class LocalBackend:
    compute_device = 'cpu'

    def __init__(self, root, cache_dir, threads):
        configure_cpu_limits(threads)
        # Set these before importing the SDK/HF client. Never use user credentials
        # or implicit network/model downloads while serving viewer requests.
        os.environ['HF_HOME'] = str(cache_dir)
        os.environ['HF_HUB_OFFLINE'] = '1'
        os.environ['HF_HUB_DISABLE_IMPLICIT_TOKEN'] = '1'
        os.environ['HF_HUB_DISABLE_XET'] = '1'
        os.environ['HF_HUB_DISABLE_SYMLINKS_WARNING'] = '1'
        os.environ['NUMBA_CACHE_DIR'] = str(pathlib.Path(cache_dir).parent / 'numba-cache')
        os.environ['XDG_CACHE_HOME'] = str(pathlib.Path(cache_dir).parent / 'app-cache')
        with quiet_sdk():
            import numpy as np
            import soundfile as sf
            from vieneu import Vieneu
            # Retain the limit for the warm worker's lifetime, including libraries
            # which may have loaded BLAS before honoring the environment above.
            try:
                from threadpoolctl import threadpool_limits
                self._blas_limit = threadpool_limits(limits=threads, user_api='blas')
            except ImportError:
                self._blas_limit = None
            manifest = json.loads((root / 'voice-lines.json').read_text(encoding='utf-8-sig'))
            reference = manifest['greeting'][0]
            if reference['src'] != '/audio/greeting-01.mp3' or reference['text'] != REFERENCE_TEXT:
                raise LocalUnavailable()
            source = (root / 'public' / 'audio' / 'greeting-01.mp3').resolve(strict=True)
            if not source.is_relative_to(root / 'public' / 'audio'):
                raise LocalUnavailable()
            samples, rate = sf.read(str(source), dtype='float32', always_2d=False)
            if getattr(samples, 'ndim', 1) > 1:
                samples = samples.mean(axis=1)
            if not 3 <= len(samples) / rate <= 8 or not np.isfinite(samples).all():
                raise LocalUnavailable()
            # Same top_db=30 trim as the SDK/sample, entirely in RAM. The SDK's
            # convenience method would create ~/.cache/vieneu/tmp outside the kit.
            try:
                import librosa
                samples, _ = librosa.effects.trim(samples, top_db=30)
            except ImportError:
                nonzero = np.flatnonzero(np.abs(samples) > 0.00001)
                if not len(nonzero):
                    raise LocalUnavailable()
                samples = samples[max(0, int(nonzero[0]) - int(rate * .01)):min(len(samples), int(nonzero[-1]) + int(rate * .01))]
            self.tts = Vieneu(mode='v3turbo', backend='onnx', device='cpu', precision='fp32', threads=threads)
            speaker_emb, codes = self.tts.engine.prepare_reference(samples, sr=rate, denoise=False, use_ref_codes=True)
            self.voice = {'speaker_emb': speaker_emb, 'codes': codes}

    def render(self, text):
        with quiet_sdk():
            audio = self.tts.infer(text, voice=self.voice, denoise=False, temperature=.8, max_new_frames=300, max_chars=240)
        return audio, self.tts.sample_rate


class CudaWithCpuFallback:
    """One CUDA attempt, then the original CPU implementation if it fails."""
    def __init__(self, cpu_factory, cuda_factory):
        self._cpu_factory = cpu_factory
        self._backend = None
        self.compute_device = 'cuda'
        try:
            self._backend = cuda_factory()
        except Exception:
            pass
        if self._backend is None:
            self.compute_device = 'cpu'
            self._backend = cpu_factory()

    def render(self, text):
        try:
            return self._backend.render(text)
        except Exception:
            if self.compute_device != 'cuda':
                raise
        # Leave the exception frame before freeing GPU resources. A traceback
        # otherwise holds model tensors alive during CPU fallback construction.
        previous = self._backend
        self._backend = None
        try:
            close = getattr(previous, 'close', None)
            if callable(close):
                close()
        except Exception:
            pass
        del previous
        gc.collect()
        self.compute_device = 'cpu'
        self._backend = self._cpu_factory()
        return self._backend.render(text)

    def close(self):
        previous = self._backend
        self._backend = None
        close = getattr(previous, 'close', None)
        if callable(close):
            close()


def create_backend(root, cache_dir, threads, requested='cpu', model_dir=None,
                   reference_file=None, *, cpu_factory=None, cuda_factory=None):
    cpu_factory = cpu_factory or LocalBackend
    if requested == 'cpu':
        return cpu_factory(root, cache_dir, threads)
    if requested != 'cuda':
        raise LocalUnavailable()
    configure_cpu_limits(threads)

    def make_cuda():
        selected = cuda_factory
        if selected is None:
            source = pathlib.Path(__file__).with_name('local-voice-cuda.py')
            spec = importlib.util.spec_from_file_location('tap_hoa_local_voice_cuda', source)
            module = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(module)
            selected = module.CudaBackend
        return selected(root, cache_dir, threads, model_dir=model_dir, reference_file=reference_file)

    return CudaWithCpuFallback(lambda: cpu_factory(root, cache_dir, threads), make_cuda)


def emit(stream, value):
    stream.write(json.dumps(value, ensure_ascii=False, separators=(',', ':')) + '\n')
    stream.flush()


def serve(backend, output_dir, input_stream, output_stream):
    emit(output_stream, {'type': 'ready', 'provider': PROVIDER, 'voice': VOICE,
                         'computeDevice': getattr(backend, 'compute_device', 'cpu')})
    while True:
        line = input_stream.readline(MAX_LINE_BYTES + 1)
        if not line:
            return
        if len(line) > MAX_LINE_BYTES:
            while line and not line.endswith(b'\n'):
                line = input_stream.readline(MAX_LINE_BYTES + 1)
            emit(output_stream, {'id': None, 'ok': False, 'errorCode': ERROR})
            continue
        request_id, text = None, None
        try:
            request_id, text = parse_request(line)
            started = time.perf_counter()
            with quiet_sdk():
                samples, rate = backend.render(text)
            inference_ms = round((time.perf_counter() - started) * 1000)
            result = write_atomic_audio(output_dir, request_id, samples, rate)
            emit(output_stream, {'id': request_id, 'ok': True, **result, 'provider': PROVIDER,
                                 'voice': VOICE, 'inferenceMs': inference_ms,
                                 'computeDevice': getattr(backend, 'compute_device', 'cpu')})
        except Exception:
            emit(output_stream, {'id': request_id, 'ok': False, 'errorCode': ERROR})
        finally:
            text = None


def main(argv=None):
    for stream in (sys.stdin, sys.stdout, sys.stderr):
        if hasattr(stream, 'reconfigure'):
            stream.reconfigure(encoding='utf-8', errors='strict')
    parser = argparse.ArgumentParser(description='Offline local reference-voice worker')
    parser.add_argument('--cache-dir', required=True)
    parser.add_argument('--root', required=True)
    parser.add_argument('--output-dir', required=True)
    parser.add_argument('--threads', type=int, default=2, choices=(1, 2))
    parser.add_argument('--backend', choices=('cpu', 'cuda'), default='cpu')
    parser.add_argument('--model-dir')
    parser.add_argument('--reference-file')
    args = parser.parse_args(argv)
    backend = None
    try:
        root, cache, output = validate_paths(args.root, args.cache_dir, args.output_dir)
        with quiet_sdk():
            backend = create_backend(root, cache, args.threads, args.backend, args.model_dir, args.reference_file)
        serve(backend, output, sys.stdin.buffer, sys.stdout)
        return 0
    except Exception:
        print('Local voice unavailable.', file=sys.stderr, flush=True)
        return 1
    finally:
        close = getattr(backend, 'close', None)
        if callable(close):
            try:
                with quiet_sdk():
                    close()
            except Exception:
                pass


if __name__ == '__main__':
    sys.exit(main())
