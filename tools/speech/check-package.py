"""Validate optional speech distribution in a finished macOS EpiLib package."""
import argparse
from pathlib import Path
import zipfile
RUNTIMES = ['kokoro-native/libepilib-kokoro.dylib', 'kokoro-native/libonnxruntime.1.21.0.dylib',
            'offline-tts-native/libepilib-offline-tts.dylib', 'offline-tts-native/libsherpa-onnx-c-api.dylib',
            'offline-tts-native/libonnxruntime.dylib']
MODULES = ['resource/speech/models.json','resource/speech/model-store.mjs','resource/speech/model-service.mjs',
           'chrome/content/zotero/preferences/speechModels.mjs','resource/reader/kokoro-worker.js',
           'resource/reader/offline-tts-worker.js', 'resource/reader/kokoro/licenses/Kokoro.txt',
           'resource/reader/kokoro/wasm/ort-wasm-simd-threaded.wasm']

def check(app):
    """Inspect unpacked native code and the actual omni.ja; don't trust source layout."""
    for name in RUNTIMES:
        path=app/name
        assert path.is_file(), f'Missing bundled runtime: {name}'
        with path.open('rb') as source:
            assert source.read(4) in (bytes.fromhex('cafebabe'), bytes.fromhex('cafebabf')), f'Non-universal runtime: {name}'
    forbidden = ['kokoro-native/model.onnx','offline-tts-native/kitten','offline-tts-native/pocket','speech-test-downloads']
    for name in forbidden:
        path=app/name
        assert not path.is_file() and not (path.is_dir() and any(path.rglob('*'))), f'Bundled model/test payload: {name}'
    with zipfile.ZipFile(app/'omni.ja') as archive:
        names=set(archive.namelist())
        for name in MODULES: assert name in names, f'Missing optional speech component: {name}'
        assert not any(name.startswith(('resource/reader/kokoro/model/', 'resource/reader/kokoro/voices/',
                                       'resource/speech-test-downloads/')) for name in names), 'Model weights in omni.ja'

if __name__ == '__main__':
    parser=argparse.ArgumentParser(description=__doc__); parser.add_argument('bundle',type=Path)
    check(parser.parse_args().bundle/'Contents/Resources/app')
    print('Optional speech package verified: native runtimes bundled; model weights excluded')
