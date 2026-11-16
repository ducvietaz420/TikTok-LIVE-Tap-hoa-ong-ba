[CmdletBinding()]
param([string]$Python = 'python')

$ErrorActionPreference = 'Stop'
$projectRoot = [IO.Path]::GetFullPath((Split-Path -Parent $PSScriptRoot))
if (-not (Test-Path -LiteralPath (Join-Path $projectRoot 'server.mjs') -PathType Leaf)) {
    throw 'Khong tim thay thu muc bo canh.'
}
$runtimeRoot = [IO.Path]::GetFullPath((Join-Path $projectRoot '.runtime'))
$voiceRoot = [IO.Path]::GetFullPath((Join-Path $runtimeRoot 'local-voice'))
$cacheDir = [IO.Path]::GetFullPath((Join-Path $voiceRoot 'hf-cache'))
$venvPython = [IO.Path]::GetFullPath((Join-Path $voiceRoot 'venv\Scripts\python.exe'))
$requirementsPath = Join-Path $voiceRoot 'requirements.txt'
$configPath = Join-Path $runtimeRoot 'local-voice.json'
foreach ($target in @($voiceRoot, $cacheDir, $venvPython, $requirementsPath, $configPath)) {
    if (-not $target.StartsWith($runtimeRoot + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
        throw 'Duong dan cai dat khong nam trong .runtime cua bo canh.'
    }
}
foreach ($existing in @($runtimeRoot, $voiceRoot, (Join-Path $voiceRoot 'venv'), (Split-Path -Parent $venvPython), $cacheDir, $requirementsPath, $configPath)) {
    if (Test-Path -LiteralPath $existing) {
        if (((Get-Item -LiteralPath $existing -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
            throw 'Thu muc runtime khong duoc la lien ket ra duong dan khac.'
        }
    }
}

& $Python -c "import sys; sys.exit(0 if sys.version_info[:2] == (3,12) else 1)"
if ($LASTEXITCODE -ne 0) { throw 'Can Python 3.12. Truyen -Python voi duong dan python.exe phu hop.' }
New-Item -ItemType Directory -Path $voiceRoot -Force | Out-Null
if (-not (Test-Path -LiteralPath $venvPython -PathType Leaf)) {
    & $Python -m venv (Join-Path $voiceRoot 'venv')
    if ($LASTEXITCODE -ne 0) { throw 'Khong tao duoc moi truong Python rieng.' }
}

# Exact tested CPU CLI runtime. The optional Gradio UI and PyTorch are excluded.
$requirements = @'
anyio==4.16.0
certifi==2026.10.23
cffi==2.1.1
charset-normalizer==3.5.2
click==8.5.1
cloudpickle==3.1.2
colorama==0.4.6
decorator==5.3.1
filelock==4.2.10
flatbuffers==25.12.19
fsspec==2026.9.0
h11==0.16.0
hf-xet==1.8.0
httpcore2==2.16.0
httpx2==2.16.0
huggingface_hub==2.4.0
idna==3.20
joblib==1.6.0
kaldi_native_fbank==1.23.1
lazy-loader==0.6
librosa==1.0.1
llvmlite==0.50.0
msgpack==1.2.4
narwhals==2.28.0
numba==0.68.1
numpy==2.5.5
onnxruntime==1.32.0
packaging==26.3
platformdirs==4.14.5
pooch==1.9.0
protobuf==7.36.2
pycparser==3.12
PyYAML==6.0.3
requests==2.34.2
scikit-learn==1.9.1
scipy==1.18.1
sea-g2p==0.10.0
soundfile==0.14.0
soxr==1.1.0
threadpoolctl==3.8.0
tokenizers==0.23.3
tqdm==4.70.1
truststore==0.10.5
typing_extensions==4.16.0
urllib3==2.8.0
vieneu==3.8.4
'@
[IO.File]::WriteAllText($requirementsPath, $requirements, (New-Object Text.UTF8Encoding($false)))
Write-Host 'Dang cai runtime giong cuc bo vao .runtime/local-voice (khong cai Python toan may)...'
& $venvPython -m pip install --disable-pip-version-check --no-cache-dir --no-deps -r $requirementsPath
if ($LASTEXITCODE -ne 0) { throw 'Chua cai xong runtime giong cuc bo.' }

# Setup is the only online step. Models are pinned to the exact tested commits;
# serving always uses HF_HUB_OFFLINE=1. Complete artifacts total 636,939,541 bytes.
$download = @'
import json, os, pathlib, sys
cache = pathlib.Path(sys.argv[1]).resolve()
os.environ['HF_HOME'] = str(cache)
os.environ['HF_HUB_DISABLE_IMPLICIT_TOKEN'] = '1'
os.environ['HF_HUB_DISABLE_XET'] = '1'
os.environ['HF_HUB_DISABLE_SYMLINKS_WARNING'] = '1'
os.environ.pop('HF_HUB_OFFLINE', None)
from huggingface_hub import hf_hub_download
groups = [
 ('pnnbao-ump/VieNeu-TTS-v3-Turbo', '61b85e3d937fbbacb387714180e8182823512523', [
  ('onnx_update/vieneu_prefill.onnx',324499), ('onnx_update/vieneu_decode_step.onnx',306134),
  ('onnx_update/vieneu_acoustic_cached.onnx',7207223), ('onnx_update/vieneu_backbone_shared.data',415319040),
  ('onnx_update/vieneu_v3_heads.npz',52219622), ('onnx_update/config.json',2152), ('onnx_update/tokenizer.json',22320),
  ('config.json',1553), ('speaker_encoder.onnx',28303423), ('denoiser.onnx',42661414)]),
 ('OpenMOSS-Team/MOSS-Audio-Tokenizer-Nano-ONNX', 'ceff0d0749bfb3fa2d61149794ec6feef0d1e1ae', [
  ('moss_audio_tokenizer_decode_full.onnx',681902), ('moss_audio_tokenizer_decode_shared.data',44198912),
  ('moss_audio_tokenizer_decode_step.onnx',351400), ('codec_browser_onnx_meta.json',17036),
  ('moss_audio_tokenizer_encode.onnx',815775), ('moss_audio_tokenizer_encode.data',44507136)])]
expected = sum(size for _,_,files in groups for _,size in files)
if expected != 636939541:
    raise RuntimeError('Unexpected model download size')
print('Tai model offline: 636,939,541 bytes (khoang 607 MiB).', flush=True)
for repo, revision, files in groups:
    for filename, size in files:
        path = pathlib.Path(hf_hub_download(repo_id=repo, filename=filename, revision=revision))
        if path.stat().st_size != size:
            raise RuntimeError('Model artifact size mismatch')
    refs = cache / 'hub' / ('models--' + repo.replace('/','--')) / 'refs'
    refs.mkdir(parents=True, exist_ok=True)
    (refs/'main').write_text(revision, encoding='utf-8')
(cache.parent/'model-manifest.json').write_text(json.dumps({'bytes':expected,'groups':groups},indent=2),encoding='utf-8')
(cache.parent/'MODEL-NOTICES.txt').write_text(
 'VieNeu-TTS v3 Turbo: Apache-2.0; https://huggingface.co/pnnbao-ump/VieNeu-TTS-v3-Turbo\n'
 'MOSS-Audio-Tokenizer-Nano: Apache-2.0; https://huggingface.co/OpenMOSS-Team/MOSS-Audio-Tokenizer-Nano\n'
 'Local output approximates the approved reference voice; it is not Microsoft Nam Minh TTS.\n', encoding='utf-8')
print('Da tai du model; luc doc se khong can mang.', flush=True)
'@
& $venvPython -c $download $cacheDir
if ($LASTEXITCODE -ne 0) { throw 'Chua tai du model. Co the chay lai setup nay de tiep tuc.' }

$config = @{enabled = $true; python = $venvPython; cacheDir = $cacheDir} | ConvertTo-Json
[IO.File]::WriteAllText($configPath, $config, (New-Object Text.UTF8Encoding($false)))
Write-Host 'Da san sang giong mo phong cuc bo. Khoi dong lai bo canh de nap runtime.'
