"""Release-package regression tests: inference code ships, optional weights don't."""
import importlib.util
from pathlib import Path
import tempfile
import unittest
import zipfile
ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('optional', ROOT / 'tools/speech/check-package.py')
checker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(checker)

class OptionalPackageTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(); self.addCleanup(temp.cleanup)
        self.app = Path(temp.name)
        for name in checker.RUNTIMES:
            path = self.app / name; path.parent.mkdir(exist_ok=True)
            path.write_bytes(bytes.fromhex('cafebabe'))
        with zipfile.ZipFile(self.app/'omni.ja', 'w') as archive:
            for name in checker.MODULES: archive.writestr(name, 'fixture')
    def test_runtime_only_package_is_valid(self):
        checker.check(self.app)
    def test_every_missing_native_runtime_fails(self):
        for name in checker.RUNTIMES:
            path = self.app/name; data=path.read_bytes(); path.unlink()
            with self.assertRaises(AssertionError): checker.check(self.app)
            path.write_bytes(data)
    def test_bundled_weights_and_test_fixtures_are_rejected(self):
        for name in ['kokoro-native/model.onnx','offline-tts-native/kitten/model.int8.onnx','speech-test-downloads/model.onnx']:
            path=self.app/name; path.parent.mkdir(parents=True,exist_ok=True); path.write_bytes(b'weights')
            with self.assertRaises(AssertionError): checker.check(self.app)
            path.unlink()
        with zipfile.ZipFile(self.app/'omni.ja','a') as archive:
            archive.writestr('resource/reader/kokoro/voices/af_heart.bin', b'weights')
        with self.assertRaises(AssertionError): checker.check(self.app)

if __name__ == '__main__': unittest.main()
