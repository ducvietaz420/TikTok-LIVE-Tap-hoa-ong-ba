"""Optional CUDA implementation. Imported only after an explicit --backend cuda.

All models and voice inputs must already exist locally and match pinned hashes.
The normal CPU worker never imports torch or this module.
"""
import gc
import hashlib
import json
import os
import pathlib

MODEL_REVISION = '61b85e3d937fbbacb387714180e8182823512523'
CODEC_REVISION = '6aa02b01e445cc585582cf0ba480bc3ea6c8dd68'
REPOSITORIES = {'turbo': ('pnnbao-ump/VieNeu-TTS-v3-Turbo', MODEL_REVISION),
                'moss': ('OpenMOSS-Team/MOSS-Audio-Tokenizer-Nano', CODEC_REVISION)}
REQUIRED = {('turbo', name) for name in (
    'update/model.safetensors', 'update/config.json', 'update/tokenizer.json',
    'update/tokenizer_config.json', 'update/special_tokens_map.json', 'speaker_encoder.onnx',
)} | {('moss', name) for name in (
    'config.json', 'configuration_moss_audio_tokenizer.py', 'modeling_moss_audio_tokenizer.py',
    'model.safetensors.index.json', 'model-00001-of-00001.safetensors',
)}


def sha256_file(filename):
    result = hashlib.sha256()
    with filename.open('rb') as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b''):
            result.update(chunk)
    return result.hexdigest()


def validate_manifest(root, model_dir):
    root = pathlib.Path(root).resolve(strict=True)
    models = pathlib.Path(model_dir).resolve(strict=True)
    if not models.is_relative_to(root / '.runtime'):
        raise ValueError('CUDA models must be private local artifacts')
    manifest = json.loads((models / 'manifest.json').read_text(encoding='utf-8-sig'))
    if not isinstance(manifest, list) or not 11 <= len(manifest) <= 64:
        raise ValueError('Invalid CUDA manifest')
    seen = set()
    for item in manifest:
        expected = REPOSITORIES.get(item.get('folder'))
        if expected is None or (item.get('repo'), item.get('revision')) != expected:
            raise ValueError('Unexpected CUDA checkpoint revision')
        filename = (models / item['folder'] / item['name']).resolve(strict=True)
        if not filename.is_relative_to(models) or not filename.is_file() or filename.stat().st_size != item['bytes'] or sha256_file(filename) != item['sha256']:
            raise ValueError('CUDA artifact verification failed')
        seen.add((item['folder'], item['name']))
    if not REQUIRED.issubset(seen):
        raise ValueError('Incomplete CUDA model set')
    return root, models


def load_reference(root, reference_file):
    import numpy as np
    reference = pathlib.Path(reference_file).resolve(strict=True)
    if not reference.is_relative_to(root / '.runtime') or reference.suffix != '.npz':
        raise ValueError('Private reference inputs required')
    metadata = json.loads(reference.with_suffix('.json').read_text(encoding='utf-8'))
    if metadata['modelRevision'] != MODEL_REVISION or metadata['referenceAudioSha256'] != sha256_file(root / 'public' / 'audio' / 'greeting-01.mp3'):
        raise ValueError('Reference provenance mismatch')
    with np.load(reference, allow_pickle=False) as saved:
        speaker, codes = saved['speaker_emb'].copy(), saved['codes'].copy()
    if speaker.dtype != np.float32 or speaker.shape != (192,) or not np.isfinite(speaker).all() or not speaker.any() or codes.dtype != np.int64 or codes.ndim != 2 or codes.shape[1] != 16 or not 1 <= len(codes) <= 100 or (codes < 0).any() or (codes >= 1024).any():
        raise ValueError('Invalid reference voice')
    if hashlib.sha256(speaker.tobytes()).hexdigest() != metadata['speakerSha256'] or hashlib.sha256(codes.tobytes()).hexdigest() != metadata['codesSha256']:
        raise ValueError('Reference input hash mismatch')
    heads = pathlib.Path(metadata['cpuHeadsFile']).resolve(strict=True)
    if not heads.is_relative_to(root / '.runtime'):
        raise ValueError('Private CPU comparison artifact required')
    return {'speaker_emb': speaker, 'codes': codes}, metadata, heads


class CudaBackend:
    compute_device = 'cuda'

    def __init__(self, root, cache_dir, threads, *, model_dir, reference_file):
        self.tts = None
        self._torch = None
        self.voice = None
        root, models = validate_manifest(root, model_dir)
        self.voice, self.reference_metadata, heads_path = load_reference(root, reference_file)
        if threads not in (1, 2):
            raise ValueError('Invalid CPU support threads')
        runtime = models.parent
        for name, value in {'HF_HOME': cache_dir, 'HF_MODULES_CACHE': runtime / 'hf-modules',
                            'TORCH_HOME': runtime / 'torch-cache', 'NUMBA_CACHE_DIR': runtime / 'numba-cache',
                            'XDG_CACHE_HOME': runtime / 'app-cache'}.items():
            os.environ[name] = str(value)
        for name, value in {'HF_HUB_OFFLINE': '1', 'TRANSFORMERS_OFFLINE': '1', 'HF_HUB_DISABLE_IMPLICIT_TOKEN': '1',
                            'HF_HUB_DISABLE_XET': '1', 'VIENEU_FUSED_FRAME': '1', 'VIENEU_FUSED_SAMPLINGS': '1'}.items():
            os.environ[name] = value
        for name in ('HF_TOKEN', 'HUGGING_FACE_HUB_TOKEN'):
            os.environ.pop(name, None)
        try:
            import numpy as np
            import torch
            from vieneu import Vieneu
            self._torch = torch
            if not torch.cuda.is_available():
                raise RuntimeError('CUDA is unavailable')
            torch.set_num_threads(threads)
            try:
                torch.set_num_interop_threads(1)
            except RuntimeError:
                pass
            torch.backends.cuda.matmul.allow_tf32 = False
            torch.backends.cudnn.allow_tf32 = False
            free, total = torch.cuda.mem_get_info()
            if free < 1300 * 1024 ** 2:
                raise RuntimeError('Insufficient CUDA memory')
            torch.cuda.set_per_process_memory_fraction(min(2000 * 1024 ** 2 / total, (free - 256 * 1024 ** 2) / total))
            self.tts = Vieneu(backbone_repo=str(models / 'turbo'), model_subfolder='update',
                              moss_tokenizer=str(models / 'moss'), backend='pytorch', device='cuda',
                              dtype='float32', max_batch_size=1, max_streams=1)
            if next(self.tts.engine.model.parameters()).dtype != torch.float32:
                raise RuntimeError('Unexpected CUDA model dtype')
            # Compare the tied embeddings with the tested CPU export, beyond merely
            # trusting the revision label. Reference enrollment never runs on GPU.
            with np.load(heads_path, allow_pickle=False) as heads:
                if not np.array_equal(self.tts.engine.model.text_embeddings.weight.detach().cpu().numpy(), heads['text_emb']):
                    raise ValueError('CPU and CUDA text weights differ')
                audio_heads = heads['audio_emb']
                for index, embedding in enumerate(self.tts.engine.model.audio_embeddings):
                    if not np.array_equal(embedding.weight.detach().cpu().numpy(), audio_heads[index]):
                        raise ValueError('CPU and CUDA audio weights differ')
            if not self.tts._fused_available():
                raise RuntimeError('Fused CUDA implementation unavailable')
            batch = self.tts._get_batch_engine()
            # The SDK default includes B=16; only B=1 is safe on this laptop.
            batch.warm_fused(batch_sizes=(1,), max_len=512, temperature=.8, top_k=25, top_p=.95, repetition_penalty=1.2)
            # Warm both graph replay and the codec before announcing readiness.
            # This is discarded startup work, never a reply or a cached utterance.
            self.render('Bán chịu là ông hết vốn đó con!')
        except Exception:
            self.close()
            raise

    def render(self, text):
        import numpy as np
        audio = self.tts.infer(text, voice=self.voice, use_ref_codes=True, denoise=False,
                               temperature=.8, top_k=25, top_p=.95, repetition_penalty=1.2,
                               max_new_frames=300, max_chars=240)
        if audio.ndim != 1 or not np.isfinite(audio).all() or self.tts.sample_rate != 48000:
            raise ValueError('Invalid CUDA waveform')
        return audio, self.tts.sample_rate

    def close(self):
        previous = self.tts
        self.tts = None
        if previous is not None:
            try:
                previous.close()
            except Exception:
                pass
        del previous
        gc.collect()
        if self._torch is not None:
            try:
                self._torch.cuda.empty_cache()
            except Exception:
                pass
