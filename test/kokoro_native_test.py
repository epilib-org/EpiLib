"""Exercise the actual native inference ABI, model, and CPU fallback offline.

Run after `node js-build/kokoro-native.js`. These tests use public bundled voice
vectors and fixed phoneme IDs; they never open a user's documents or profile.
"""
import ctypes as C
import math
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[1]
ASSETS = ROOT / 'build/resource/kokoro-native'


class NativeKokoroTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.lib = C.CDLL(str(ASSETS / 'libepilib-kokoro.dylib'))
        cls.lib.epilib_kokoro_create.argtypes = [C.c_char_p, C.c_int, C.c_int]
        cls.lib.epilib_kokoro_create.restype = C.c_void_p
        cls.lib.epilib_kokoro_error.restype = C.c_char_p
        cls.lib.epilib_kokoro_run.argtypes = [C.c_void_p, C.POINTER(C.c_int64), C.c_int,
            C.POINTER(C.c_float), C.POINTER(C.POINTER(C.c_float)), C.POINTER(C.c_int)]
        cls.lib.epilib_kokoro_destroy.argtypes = [C.c_void_p]
        cls.lib.epilib_kokoro_free.argtypes = [C.c_void_p]
        cls.lib.epilib_kokoro_threads.argtypes = [C.c_void_p]

    def setUp(self):
        self.session = self.lib.epilib_kokoro_create(str(ASSETS / 'model.onnx').encode(), 0, 4)
        self.assertTrue(self.session, self.lib.epilib_kokoro_error())

    def tearDown(self):
        self.lib.epilib_kokoro_destroy(self.session)

    def test_cpu_fallback_uses_multiple_threads_and_reuses_session(self):
        self.assertEqual(self.lib.epilib_kokoro_threads(self.session), 4)
        ids = (C.c_int64 * 7)(0, 50, 157, 43, 135, 16, 0)
        voice = (ROOT / 'reader/.kokoro-assets/voices/af_heart.bin').read_bytes()
        style = (C.c_float * 256).from_buffer_copy(voice[5 * 256 * 4:6 * 256 * 4])
        for _ in range(2):
            output, count = C.POINTER(C.c_float)(), C.c_int()
            result = self.lib.epilib_kokoro_run(self.session, ids, len(ids), style, C.byref(output), C.byref(count))
            self.assertEqual(result, 0, self.lib.epilib_kokoro_error())
            try:
                self.assertGreater(count.value, 2400)
                self.assertTrue(all(math.isfinite(v) for v in output[:count.value]))
            finally:
                self.lib.epilib_kokoro_free(output)

    def test_invalid_input_is_rejected_without_destroying_model(self):
        output, count = C.POINTER(C.c_float)(), C.c_int()
        self.assertNotEqual(self.lib.epilib_kokoro_run(self.session, None, 0, None, C.byref(output), C.byref(count)), 0)
        self.assertEqual(self.lib.epilib_kokoro_threads(self.session), 4)

    def test_unknown_backend_is_rejected_instead_of_silently_claiming_acceleration(self):
        session = self.lib.epilib_kokoro_create(str(ASSETS / 'model.onnx').encode(), 99, 4)
        self.assertFalse(session)


if __name__ == '__main__':
    unittest.main()
