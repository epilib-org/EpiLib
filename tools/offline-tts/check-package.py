"""Check the finished EpiLib bundle before distributing offline speech assets."""
import argparse
import hashlib
import json
from pathlib import Path
import zipfile

LIBRARIES = ['libepilib-offline-tts.dylib', 'libsherpa-onnx-c-api.dylib', 'libonnxruntime.dylib']
BRIDGES = ['resource/offline-tts/host.mjs', 'resource/offline-tts/native-worker.js',
           'resource/reader/offline-tts-worker.js', 'resource/speech/worker-transport.mjs',
           'resource/speech/native-adapters.mjs']


def check_native_assets(app, manifest):
    """Validate universal libraries, pinned payloads and the JS bridge placement.

    Native libraries are ad-hoc signed during the build, so their binary hashes
    vary. Validate their universal Mach-O header instead; real inference tests
    check the ABI. Model, voice and notice hashes are independently pinned in
    source control, catching accidental cache changes as well as missing files.
    Shared libraries and model paths must remain outside omni.ja because the
    operating system and inference runtime require actual filesystem paths.
    """
    native = app / 'offline-tts-native'
    for name in LIBRARIES:
        target = native / name
        assert target.is_file(), f'Missing native runtime: {name}'
        with target.open('rb') as source:
            assert source.read(4) in (bytes.fromhex('cafebabe'), bytes.fromhex('cafebabf')), f'Non-universal runtime: {name}'
    for name, expected in manifest.items():
        target = native / name
        assert target.is_file(), f'Missing speech asset: {name}'
        with target.open('rb') as source:
            assert hashlib.file_digest(source, 'sha256').hexdigest() == expected, f'Incorrect checksum: {name}'
    with zipfile.ZipFile(app / 'omni.ja') as archive:
        names = set(archive.namelist())
        assert not any(name.startswith('resource/offline-tts-native/') for name in names), 'Native assets must remain unpacked'
        for name in BRIDGES:
            assert name in names, f'Missing speech bridge: {name}'


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('bundle', type=Path)
    args = parser.parse_args()
    manifest = json.loads(Path(__file__).with_name('payload-sha256.json').read_text())
    check_native_assets(args.bundle / 'Contents/Resources/app', manifest)
    print('Packaged Kitten/Pocket runtimes, models, voices, notices and bridges verified')
