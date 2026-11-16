"""Export the exact configured CPU speaker embedding and reference codes once.

The helper never changes an original MP3 or local-voice.json. CUDA can reuse the
same NPZ inputs without enrolling the voice again on a different backend.
"""
import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import sys
import tempfile
import time

REVISION = '61b85e3d937fbbacb387714180e8182823512523'


def digest(value):
    return hashlib.sha256(value).hexdigest()


def validate_arrays(speaker, codes):
    import numpy as np
    if speaker.dtype != np.float32 or speaker.shape != (192,) or not np.isfinite(speaker).all() or not speaker.any():
        raise ValueError('Invalid speaker embedding')
    if codes.dtype != np.int64 or codes.ndim != 2 or codes.shape[1] != 16 or not 1 <= len(codes) <= 100:
        raise ValueError('Invalid reference codes')
    if not ((codes >= 0) & (codes < 1024)).all():
        raise ValueError('Reference codes are out of range')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', default=str(Path(__file__).resolve().parents[1]))
    parser.add_argument('--output')
    parser.add_argument('--cpu-config')
    args = parser.parse_args()
    root = Path(args.root).resolve(strict=True)
    if root != Path(__file__).resolve().parents[1] or not (root / 'server.mjs').is_file():
        raise ValueError('Unexpected kit root')
    runtime = root / '.runtime'
    if runtime.resolve() != runtime:
        raise ValueError('Runtime directory must not be a link')
    output = Path(args.output).absolute() if args.output else runtime / 'voice-cuda-qa' / 'reference-greeting01.npz'
    if output.resolve() != output or not output.is_relative_to(runtime) or output.suffix != '.npz':
        raise ValueError('Reference output must stay in runtime without links')
    metadata_file = output.with_suffix('.json')
    if metadata_file.resolve() != metadata_file:
        raise ValueError('Reference metadata must not be a link')
    source = root / 'public' / 'audio' / 'greeting-01.mp3'
    source_sha = digest(source.read_bytes())
    import numpy as np
    if output.exists() and metadata_file.exists():
        if output.stat().st_size > 1024 * 1024 or metadata_file.stat().st_size > 65536:
            raise ValueError('Reference cache is too large')
        metadata = json.loads(metadata_file.read_text(encoding='utf-8'))
        with np.load(output, allow_pickle=False) as saved:
            if set(saved.files) != {'speaker_emb', 'codes'}:
                raise ValueError('Unexpected reference arrays')
            speaker, codes = saved['speaker_emb'], saved['codes']
        validate_arrays(speaker, codes)
        if (metadata['referenceAudioSha256'] != source_sha or metadata['modelRevision'] != REVISION
                or metadata['speakerSha256'] != digest(speaker.tobytes()) or metadata['codesSha256'] != digest(codes.tobytes())
                or metadata['speakerShape'] != list(speaker.shape) or metadata['codesShape'] != list(codes.shape)):
            raise ValueError('Stale reference cache')
        print(json.dumps({'ready': True, 'reused': True, 'referenceAudioSha256': source_sha}), flush=True)
        return
    config_path = Path(args.cpu_config).resolve(strict=True) if args.cpu_config else runtime / 'local-voice.json'
    if not config_path.is_relative_to(runtime):
        raise ValueError('CPU configuration must stay in this kit runtime')
    config = json.loads(config_path.read_text(encoding='utf-8-sig'))
    cache = Path(config['cacheDir']).resolve(strict=True)
    if not cache.is_relative_to(runtime):
        raise ValueError('CPU model cache is outside this kit runtime')
    hub = cache / 'hub' / 'models--pnnbao-ump--VieNeu-TTS-v3-Turbo'
    if (hub / 'refs' / 'main').read_text().strip() != REVISION:
        raise ValueError('Unexpected CPU model revision')
    spec = importlib.util.spec_from_file_location('ongba_reference_worker', root / 'scripts' / 'local-voice-worker.py')
    worker = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(worker)
    started = time.perf_counter()
    backend = worker.LocalBackend(root, cache, 2)
    try:
        speaker, codes = backend.tts._resolve_ref(backend.voice, None, False, True)
        speaker = np.asarray(speaker, dtype=np.float32).reshape(-1).copy()
        codes = np.asarray(codes, dtype=np.int64).copy()
        validate_arrays(speaker, codes)
        metadata = {
            'modelRevision': REVISION, 'referenceAudioSha256': source_sha,
            'speakerSha256': digest(speaker.tobytes()), 'codesSha256': digest(codes.tobytes()),
            'speakerShape': list(speaker.shape), 'codesShape': list(codes.shape),
            'cpuHeadsFile': str(hub / 'snapshots' / REVISION / 'onnx_update' / 'vieneu_v3_heads.npz'),
            'prepareMs': round((time.perf_counter() - started) * 1000, 2),
        }
        output.parent.mkdir(parents=True, exist_ok=True)
        temporary = None
        metadata_temporary = None
        try:
            fd, name = tempfile.mkstemp(prefix='.' + output.name + '-', suffix='.part', dir=output.parent)
            temporary = Path(name)
            with os.fdopen(fd, 'wb') as stream:
                np.savez(stream, speaker_emb=speaker, codes=codes)
            fd, name = tempfile.mkstemp(prefix='.' + metadata_file.name + '-', suffix='.part', dir=output.parent)
            metadata_temporary = Path(name)
            with os.fdopen(fd, 'w', encoding='utf-8') as stream:
                stream.write(json.dumps(metadata, indent=2) + '\n')
            os.replace(temporary, output)
            temporary = None
            os.replace(metadata_temporary, metadata_file)
            metadata_temporary = None
        finally:
            if temporary:
                temporary.unlink(missing_ok=True)
            if metadata_temporary:
                metadata_temporary.unlink(missing_ok=True)
        print(json.dumps({'ready': True, 'reused': False, 'referenceAudioSha256': source_sha}), flush=True)
    finally:
        backend.tts.close()


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        print(json.dumps({'ready': False, 'code': 'REFERENCE_PREPARATION_FAILED', 'errorType': type(error).__name__}), file=sys.stderr)
        sys.exit(1)
