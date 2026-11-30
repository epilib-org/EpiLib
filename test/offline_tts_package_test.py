"""Regression tests for missing/corrupt offline speech release assets.

Use tiny synthetic packages so omissions are reproducible without downloading
models. The same checker then validates the actual staged application.
"""
import hashlib
import importlib.util
from pathlib import Path
import tempfile
import unittest
import zipfile

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('offline_package', ROOT / 'tools/offline-tts/check-package.py')
checker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(checker)


class PackageTests(unittest.TestCase):
    """Every required runtime, model, voice, bridge and notice ships together."""

    def setUp(self):
        """Create an isolated, complete fixture for each destructive variation."""
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.app = Path(temporary.name)
        self.native = self.app / 'offline-tts-native'
        self.native.mkdir()
        for name in checker.LIBRARIES:
            (self.native / name).write_bytes(bytes.fromhex('cafebabe') + b'fixture')
        self.manifest = {}
        for name in ['kitten/model.int8.onnx', 'pocket/lm_main.int8.onnx', 'pocket/alba.wav', 'NOTICES.md']:
            target = self.native / name
            target.parent.mkdir(exist_ok=True)
            target.write_bytes(b'fixture')
            self.manifest[name] = hashlib.sha256(b'fixture').hexdigest()
        with zipfile.ZipFile(self.app / 'omni.ja', 'w') as archive:
            for name in checker.BRIDGES:
                archive.writestr(name, 'fixture')

    def check(self):
        """Use production validation with the fixture's independent digests."""
        checker.check_native_assets(self.app, self.manifest)

    def test_complete_package(self):
        self.check()

    def test_each_missing_asset_is_rejected(self):
        for name in self.manifest:
            with self.subTest(name=name):
                target = self.native / name
                content = target.read_bytes()
                target.unlink()
                with self.assertRaisesRegex(AssertionError, 'Missing'):
                    self.check()
                target.write_bytes(content)

    def test_corrupted_model_is_rejected(self):
        (self.native / 'pocket/lm_main.int8.onnx').write_bytes(b'corrupt')
        with self.assertRaisesRegex(AssertionError, 'checksum'):
            self.check()

    def test_single_architecture_is_rejected(self):
        (self.native / checker.LIBRARIES[0]).write_bytes(bytes.fromhex('cffaedfe'))
        with self.assertRaisesRegex(AssertionError, 'universal'):
            self.check()

    def test_zipped_native_runtime_is_rejected(self):
        with zipfile.ZipFile(self.app / 'omni.ja', 'a') as archive:
            archive.writestr('resource/offline-tts-native/model.onnx', b'fixture')
        with self.assertRaisesRegex(AssertionError, 'unpacked'):
            self.check()

    def test_missing_worker_is_rejected(self):
        with zipfile.ZipFile(self.app / 'omni.ja', 'w') as archive:
            archive.writestr(checker.BRIDGES[0], 'fixture')
        with self.assertRaisesRegex(AssertionError, 'bridge'):
            self.check()


if __name__ == '__main__':
    unittest.main()
