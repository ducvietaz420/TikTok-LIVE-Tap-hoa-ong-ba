"""Prepare the exact approved CUDA model artifacts; serving remains offline.

Only this explicit setup helper accesses Hugging Face. No account token is used.
Every artifact, including the two remote-code modules, has a pinned SHA-256.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import sys
import tempfile
import time
from urllib.request import Request, urlopen

REPOSITORIES = {
    'turbo': ('pnnbao-ump/VieNeu-TTS-v3-Turbo', '61b85e3d937fbbacb387714180e8182823512523'),
    'moss': ('OpenMOSS-Team/MOSS-Audio-Tokenizer-Nano', '6aa02b01e445cc585582cf0ba480bc3ea6c8dd68'),
}
EXPECTED_BYTES = 407_097_929


def owned(path, runtime):
    path = Path(path).absolute()
    resolved = path.resolve()
    if not resolved.is_relative_to(runtime) or resolved == runtime or path != resolved:
        raise ValueError('Setup paths must stay inside this kit runtime without links')
    return resolved


def sha256(path):
    digest = hashlib.sha256()
    with path.open('rb') as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b''):
            digest.update(block)
    return digest.hexdigest()


def matches(path, entry):
    return path.is_file() and path.stat().st_size == entry['bytes'] and sha256(path) == entry['sha256']


def manifest():
    rows = json.loads(Path(__file__).with_name('local-voice-cuda-models.json').read_text(encoding='utf-8-sig'))
    if len(rows) != 14 or sum(row['bytes'] for row in rows) != EXPECTED_BYTES:
        raise ValueError('Unexpected CUDA artifact manifest')
    seen = set()
    for row in rows:
        name = Path(row['name'])
        key = (row['folder'], row['name'])
        if key in seen or name.is_absolute() or '..' in name.parts or '\\' in row['name']:
            raise ValueError('Invalid CUDA artifact name')
        seen.add(key)
        if REPOSITORIES.get(row['folder']) != (row['repo'], row['revision']):
            raise ValueError('Unexpected CUDA artifact revision')
        if not re.fullmatch(r'[a-f0-9]{64}', row['sha256']):
            raise ValueError('CUDA artifact is missing its pinned hash')
    return rows


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', default=str(Path(__file__).resolve().parents[1]))
    parser.add_argument('--output')
    parser.add_argument('--cpu-cache')
    parser.add_argument('--verify-only', action='store_true')
    args = parser.parse_args()
    owner = Path(__file__).resolve().parents[1]
    root = Path(args.root).resolve(strict=True)
    if root != owner or not (root / 'server.mjs').is_file():
        raise ValueError('Unexpected kit root')
    runtime = root / '.runtime'
    if runtime.resolve() != runtime:
        raise ValueError('Runtime directory must not be a link')
    output = owned(args.output or runtime / 'voice-cuda-qa' / 'models', runtime)
    cpu_cache = owned(args.cpu_cache, runtime) if args.cpu_cache else None
    rows = manifest()
    if not args.verify_only:
        output.mkdir(parents=True, exist_ok=True)
    for entry in rows:
        target = owned(output / entry['folder'] / entry['name'], runtime)
        if matches(target, entry):
            print(json.dumps({'artifact': entry['folder'] + '/' + entry['name'], 'state': 'verified'}), flush=True)
            continue
        if args.verify_only:
            raise ValueError('A CUDA artifact is missing or has changed')
        target.parent.mkdir(parents=True, exist_ok=True)
        cached = None
        if cpu_cache:
            candidate = cpu_cache / 'hub' / ('models--' + entry['repo'].replace('/', '--')) / 'snapshots' / entry['revision'] / entry['name']
            # HF cache files may be links to their own blob store; reads still stay in runtime.
            if candidate.resolve().is_relative_to(runtime) and matches(candidate, entry):
                cached = candidate
        for attempt in range(2):
            temporary = None
            try:
                fd, filename = tempfile.mkstemp(prefix='.' + target.name + '-', suffix='.part', dir=target.parent)
                temporary = Path(filename)
                with os.fdopen(fd, 'wb') as destination:
                    if cached:
                        with cached.open('rb') as source:
                            shutil.copyfileobj(source, destination, 1024 * 1024)
                    else:
                        url = f"https://huggingface.co/{entry['repo']}/resolve/{entry['revision']}/{entry['name']}"
                        request = Request(url, headers={'User-Agent': 'OngBa-pinned-CUDA-setup'})
                        with urlopen(request, timeout=45) as source:
                            if not source.url.startswith('https://'):
                                raise ValueError('Expected an HTTPS artifact')
                            shutil.copyfileobj(source, destination, 1024 * 1024)
                if not matches(temporary, entry):
                    raise ValueError('CUDA artifact checksum mismatch')
                os.replace(temporary, target)
                temporary = None
                break
            except Exception:
                if attempt:
                    raise
                time.sleep(.5)
            finally:
                if temporary:
                    temporary.unlink(missing_ok=True)
        print(json.dumps({'artifact': entry['folder'] + '/' + entry['name'], 'state': 'prepared', 'bytes': entry['bytes']}), flush=True)
    if not args.verify_only:
        temporary = owned(output / 'manifest.json.part', runtime)
        temporary.write_text(json.dumps(rows, indent=2) + '\n', encoding='utf-8')
        os.replace(temporary, owned(output / 'manifest.json', runtime))
        owned(output / 'MODEL-NOTICES.txt', runtime).write_text(
            'VieNeu-TTS v3 Turbo: Apache-2.0; https://huggingface.co/pnnbao-ump/VieNeu-TTS-v3-Turbo\n'
            'MOSS-Audio-Tokenizer-Nano: Apache-2.0; https://huggingface.co/OpenMOSS-Team/MOSS-Audio-Tokenizer-Nano\n'
            'The local voice approximates the approved reference. The 38 original recordings are unchanged.\n',
            encoding='utf-8')
    print(json.dumps({'ready': True, 'artifacts': len(rows), 'bytes': EXPECTED_BYTES}), flush=True)


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        print(json.dumps({'ready': False, 'code': 'CUDA_MODEL_SETUP_FAILED', 'errorType': type(error).__name__}), file=sys.stderr)
        sys.exit(1)
