"""Verify the actual macOS bundle's unpacked native inference assets."""
import argparse
import hashlib
import json
from pathlib import Path
import zipfile


def check_native_assets(app, model_digest):
    """Validate loader placement, both CPU architectures, model integrity, and IPC.

    The model digest comes from the pinned reader asset manifest. Native ABI and
    actual synthesis are exercised separately by the CPU and Gecko tests; this
    guard catches packaging omissions or accidentally zipping native libraries.
    """
    native = app / 'kokoro-native'
    for name in ['libepilib-kokoro.dylib', 'libonnxruntime.1.21.0.dylib']:
        library = native / name
        assert library.is_file(), f'Missing native runtime: {name}'
        with library.open('rb') as source:
            assert source.read(4) in (bytes.fromhex('cafebabe'), bytes.fromhex('cafebabf')), f'Non-universal library: {name}'
    assert (native / 'ONNX-LICENSE.txt').is_file(), 'Missing ONNX license'
    assert (native / 'model.onnx').is_file(), 'Missing native model'
    assert hashlib.sha256((native / 'model.onnx').read_bytes()).hexdigest() == model_digest, 'Incorrect native model'
    with zipfile.ZipFile(app / 'omni.ja') as archive:
        names = archive.namelist()
        assert not any(name.startswith('resource/kokoro-native/') for name in names), 'Native runtime must remain unpacked'
        for name in ['host.mjs', 'native-worker.js']:
            assert f'resource/kokoro/{name}' in names, f'Missing native speech bridge: {name}'


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('bundle', type=Path)
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[2]
    manifest = json.loads((root / 'reader/scripts/kokoro-assets.json').read_text())
    digest = next(file['sha256'] for file in manifest['files'] if file['path'].endswith('model_quantized.onnx'))
    check_native_assets(args.bundle / 'Contents/Resources/app', digest)
    print('Packaged native Kokoro runtime, model and bridge verified')
