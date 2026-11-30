"""Reject incomplete native speech packages before a release reaches readers."""
import hashlib
import importlib.util
from pathlib import Path
import tempfile
import unittest
import zipfile

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('kokoro_package', ROOT / 'tools/kokoro-native/check-package.py')
checker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(checker)


class PackageTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.app = Path(self.temporary.name)
        self.native = self.app / 'kokoro-native'
        self.native.mkdir()
        for name in ['libepilib-kokoro.dylib', 'libonnxruntime.1.21.0.dylib']:
            (self.native / name).write_bytes(bytes.fromhex('cafebabe') + b'fixture')
        (self.native / 'ONNX-LICENSE.txt').write_text('MIT license fixture')
        (self.native / 'model.onnx').write_bytes(b'fixture-model')
        self.digest = hashlib.sha256(b'fixture-model').hexdigest()
        with zipfile.ZipFile(self.app / 'omni.ja', 'w') as archive:
            archive.writestr('resource/kokoro/host.mjs', 'fixture')
            archive.writestr('resource/kokoro/native-worker.js', 'fixture')

    def check(self):
        checker.check_native_assets(self.app, self.digest)

    def test_complete_unpacked_package(self):
        self.check()

    def test_missing_runtime_is_rejected(self):
        (self.native / 'libonnxruntime.1.21.0.dylib').unlink()
        with self.assertRaises(AssertionError):
            self.check()

    def test_wrong_model_is_rejected(self):
        (self.native / 'model.onnx').write_bytes(b'wrong-model')
        with self.assertRaisesRegex(AssertionError, 'model'):
            self.check()

    def test_runtime_inside_zip_is_rejected(self):
        with zipfile.ZipFile(self.app / 'omni.ja', 'a') as archive:
            archive.writestr('resource/kokoro-native/libepilib-kokoro.dylib', b'fixture')
        with self.assertRaisesRegex(AssertionError, 'unpacked'):
            self.check()

    def test_single_architecture_library_is_rejected(self):
        (self.native / 'libepilib-kokoro.dylib').write_bytes(bytes.fromhex('cffaedfe'))
        with self.assertRaisesRegex(AssertionError, 'universal'):
            self.check()


if __name__ == '__main__':
    unittest.main()
