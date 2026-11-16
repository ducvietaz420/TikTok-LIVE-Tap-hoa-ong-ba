[CmdletBinding()]
param(
    [string]$CpuConfig = '',
    [string]$DirectoryName = 'voice-cuda-qa',
    [switch]$SkipHardwareCheck
)

$ErrorActionPreference = 'Stop'
$projectRoot = [IO.Path]::GetFullPath((Split-Path -Parent $PSScriptRoot))
$runtimeRoot = [IO.Path]::GetFullPath((Join-Path $projectRoot '.runtime'))
if (-not (Test-Path -LiteralPath (Join-Path $projectRoot 'server.mjs') -PathType Leaf)) {
    throw 'Khong tim thay thu muc bo canh.'
}
if ($DirectoryName -notmatch '^[a-zA-Z0-9][a-zA-Z0-9._-]{0,60}$') {
    throw 'DirectoryName phai la ten thu muc con trong .runtime.'
}

function Assert-RuntimePath([string]$Value) {
    $resolved = [IO.Path]::GetFullPath($Value)
    if (-not $resolved.StartsWith($runtimeRoot + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
        throw 'Duong dan cai dat phai nam trong .runtime cua bo canh.'
    }
    $current = $resolved
    while ($current -and -not $current.Equals($projectRoot, [StringComparison]::OrdinalIgnoreCase)) {
        if (Test-Path -LiteralPath $current) {
            if (((Get-Item -LiteralPath $current -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
                throw 'Duong dan cai dat khong duoc di qua lien ket thu muc.'
            }
        }
        $current = [IO.Path]::GetDirectoryName($current)
    }
    return $resolved
}

if ([string]::IsNullOrWhiteSpace($CpuConfig)) { $CpuConfig = Join-Path $runtimeRoot 'local-voice.json' }
$cpuConfigPath = Assert-RuntimePath $CpuConfig
if (-not (Test-Path -LiteralPath $cpuConfigPath -PathType Leaf)) {
    throw 'Cai giong CPU truoc bang scripts/setup-local-voice.ps1.'
}
$cpuSettings = Get-Content -LiteralPath $cpuConfigPath -Raw -Encoding UTF8 | ConvertFrom-Json
$cpuRuntimeSettings = $cpuSettings
if ($cpuSettings.backend -eq 'cuda') {
    if (-not [string]::IsNullOrWhiteSpace($cpuSettings.cpuPython)) {
        $cpuRuntimeSettings = @{python = $cpuSettings.cpuPython; cacheDir = $cpuSettings.cacheDir}
    } else {
        $backupPath = Assert-RuntimePath (Join-Path $runtimeRoot 'local-voice-before-cuda.json')
        if (-not (Test-Path -LiteralPath $backupPath -PathType Leaf)) {
            throw 'Truyen -CpuConfig voi ban cau hinh CPU goc de dung lai thu vien va giong da chon.'
        }
        $cpuRuntimeSettings = Get-Content -LiteralPath $backupPath -Raw -Encoding UTF8 | ConvertFrom-Json
    }
}
if ([string]::IsNullOrWhiteSpace($cpuRuntimeSettings.python) -or [string]::IsNullOrWhiteSpace($cpuRuntimeSettings.cacheDir)) {
    throw 'Cau hinh CPU chua co Python va model cache.'
}
$cpuPython = Assert-RuntimePath $cpuRuntimeSettings.python
$cpuCache = Assert-RuntimePath $cpuRuntimeSettings.cacheDir
$cpuSite = Assert-RuntimePath (Join-Path (Split-Path -Parent (Split-Path -Parent $cpuPython)) 'Lib\site-packages')
if (-not (Test-Path -LiteralPath $cpuPython -PathType Leaf) -or -not (Test-Path -LiteralPath $cpuCache -PathType Container)) {
    throw 'Runtime CPU chua day du. Chay lai setup-local-voice.ps1.'
}
& $cpuPython -I -c "import sys,struct,importlib.metadata as m; assert sys.version_info[:2]==(3,12) and struct.calcsize('P')==8; assert m.version('vieneu')=='3.8.4'"
if ($LASTEXITCODE -ne 0) { throw 'Can runtime CPU VieNeu 3.8.4 tren Python 3.12 64-bit.' }

$voiceRoot = Assert-RuntimePath (Join-Path $runtimeRoot $DirectoryName)
$gpuVenv = Assert-RuntimePath (Join-Path $voiceRoot 'venv')
$gpuPython = Assert-RuntimePath (Join-Path $gpuVenv 'Scripts\python.exe')
$gpuSite = Assert-RuntimePath (Join-Path $gpuVenv 'Lib\site-packages')
if ($cpuSite.Equals($gpuSite, [StringComparison]::OrdinalIgnoreCase)) {
    throw 'CPU base khong duoc tro vao chinh moi truong CUDA. Kiem tra cpuPython trong cau hinh.'
}
$sharedPath = Assert-RuntimePath (Join-Path $gpuSite 'ongba-cpu-shared.pth')
$models = Assert-RuntimePath (Join-Path $voiceRoot 'models')
$reference = Assert-RuntimePath (Join-Path $voiceRoot 'reference-greeting01.npz')
$metadataPath = Assert-RuntimePath (Join-Path $voiceRoot 'setup-metadata.json')
$metadataTemporary = Assert-RuntimePath ($metadataPath + '.part')
New-Item -ItemType Directory -Path $voiceRoot -Force | Out-Null
if (-not (Test-Path -LiteralPath $gpuPython -PathType Leaf)) {
    & $cpuPython -I -m venv $gpuVenv
    if ($LASTEXITCODE -ne 0) { throw 'Khong tao duoc moi truong CUDA rieng.' }
}
& $gpuPython -I -c "import pathlib,sys; assert pathlib.Path(sys.prefix).resolve()==pathlib.Path(sys.argv[1]).resolve()" $gpuVenv
if ($LASTEXITCODE -ne 0) { throw 'Python CUDA khong thuoc moi truong rieng cua bo canh.' }
$existingCpuSite = if (Test-Path -LiteralPath $sharedPath -PathType Leaf) { (Get-Content -LiteralPath $sharedPath -Raw -Encoding UTF8).Trim() } else { '' }
if (-not $existingCpuSite.Equals($cpuSite, [StringComparison]::OrdinalIgnoreCase)) {
    [IO.File]::WriteAllText($sharedPath, $cpuSite + [Environment]::NewLine, (New-Object Text.UTF8Encoding($false)))
}

# pip only writes to this new venv. --ignore-installed never uninstalls packages
# supplied by the CPU .pth; the GPU versions take precedence on sys.path.
$requirements = Join-Path $PSScriptRoot 'local-voice-cuda-requirements.txt'
$checkPackages = @'
import importlib.metadata as metadata, pathlib, sys
for line in pathlib.Path(sys.argv[1]).read_text(encoding='utf-8').splitlines():
    line=line.strip()
    if not line or line.startswith('#'):
        continue
    name,version=line.split('==',1)
    try:
        actual=metadata.version(name)
    except metadata.PackageNotFoundError:
        raise SystemExit(1)
    if actual!=version:
        raise SystemExit(1)
'@
& $gpuPython -I -c $checkPackages $requirements
if ($LASTEXITCODE -ne 0) {
    Write-Host 'Dang cai cac thu vien CUDA rieng; thu vien CPU duoc giu nguyen...'
    & $gpuPython -I -m pip install --disable-pip-version-check --no-cache-dir --no-deps --ignore-installed --only-binary=:all: --index-url 'https://pypi.org/simple' -r $requirements
    if ($LASTEXITCODE -ne 0) { throw 'Chua cai xong thu vien CUDA rieng.' }
}
& $gpuPython -I -c "import importlib.metadata as m; assert m.version('torch')=='2.8.0+cu128'"
if ($LASTEXITCODE -ne 0) {
    Write-Host 'Dang tai PyTorch CUDA 2.8.0+cu128 (~3.46 GB) tu nguon PyTorch chinh thuc...'
    & $gpuPython -I -m pip install --disable-pip-version-check --no-cache-dir --no-deps --ignore-installed --only-binary=:all: --index-url 'https://download.pytorch.org/whl/cu128' 'torch==2.8.0+cu128'
    if ($LASTEXITCODE -ne 0) { throw 'Chua tai xong PyTorch CUDA. Co the chay lai setup.' }
}
if (-not $SkipHardwareCheck) {
    & $gpuPython -I -c "import torch; assert torch.cuda.is_available(), 'CUDA unavailable'; assert torch.cuda.get_device_capability(0)>=(7,5), 'Unsupported CUDA GPU'; print('CUDA device:',torch.cuda.get_device_name(0))"
    if ($LASTEXITCODE -ne 0) { throw 'Chua dung duoc CUDA tren may nay. Cau hinh giong dang chay duoc giu nguyen.' }
}

Write-Host 'Dang chuan bi 14 tep model da ghim phien ban (~407 MB), gom ma codec da kiem tra...'
& $gpuPython -I (Join-Path $PSScriptRoot 'download-local-voice-cuda.py') --root $projectRoot --output $models --cpu-cache $cpuCache
if ($LASTEXITCODE -ne 0) { throw 'Chua chuan bi du model CUDA. Chay lai setup de tai tiep cac tep con thieu.' }
Write-Host 'Dang xuat dung giong tham chieu tu runtime CPU...'
& $cpuPython -I (Join-Path $PSScriptRoot 'prepare-local-voice-reference.py') --root $projectRoot --cpu-config $cpuConfigPath --output $reference
if ($LASTEXITCODE -ne 0) { throw 'Chua xuat duoc giong tham chieu CPU.' }
$metadata = @{
    schemaVersion = 1
    preparedAt = [DateTime]::UtcNow.ToString('o')
    cpuPython = $cpuPython
    cpuSite = $cpuSite
    cpuConfig = $cpuConfigPath
    cpuCacheDir = $cpuCache
    python = $gpuPython
    modelDir = $models
    referenceFile = $reference
    requirementsSha256 = (Get-FileHash -LiteralPath $requirements -Algorithm SHA256).Hash.ToLowerInvariant()
    turboRevision = '61b85e3d937fbbacb387714180e8182823512523'
    codecRevision = '6aa02b01e445cc585582cf0ba480bc3ea6c8dd68'
} | ConvertTo-Json
[IO.File]::WriteAllText($metadataTemporary, $metadata + [Environment]::NewLine, (New-Object Text.UTF8Encoding($false)))
Move-Item -LiteralPath $metadataTemporary -Destination $metadataPath -Force

# Preparing packages and models is separate from enabling a runtime. Activation
# follows a successful same-reference benchmark; this script never changes it.
[pscustomobject]@{
    Prepared = $true
    Activated = $false
    Python = $gpuPython
    Models = $models
    Reference = $reference
    CpuConfig = $cpuConfigPath
}
Write-Host 'Da chuan bi CUDA rieng. Chi bat GPU sau khi do so sanh toc do va kiem tra giong tren may nay.'
