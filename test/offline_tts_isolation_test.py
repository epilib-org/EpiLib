"""Cross-engine integration: independent native sessions share the same ABI."""
import ctypes as c
import unittest
import offline_tts_native_test as native


class EngineIsolation(unittest.TestCase):
    """Reuse the existing real-ABI fixture without altering its regression tests."""
    setUpClass = classmethod(native.NativeSpeech.setUpClass.__func__)
    collect = native.NativeSpeech.collect

    def test_cancelling_and_closing_one_engine_does_not_interrupt_another(self):
        handles = [self.lib.epilib_tts_create(engine, str(native.BUNDLE).encode(), 4, b'cpu') for engine in (0, 1)]
        self.assertTrue(all(handles), self.lib.epilib_tts_error())
        points = (c.c_int32 * 13)(*map(ord, 'həlˈoʊ wɜːld.'))
        try:
            for handle in handles:
                self.assertEqual(self.lib.epilib_tts_start(handle, b'Hello world.', 0, points, len(points)), 0)
            self.lib.epilib_tts_cancel(handles[0])
            self.assertGreater(self.collect(handles[1])[0], 2400)
            self.lib.epilib_tts_destroy(handles[0]); handles[0] = None
            self.assertEqual(self.lib.epilib_tts_start(handles[1], b'The second model remains usable.', 1, None, 0), 0)
            self.assertGreater(self.collect(handles[1])[0], 2400)
        finally:
            for handle in handles:
                if handle: self.lib.epilib_tts_destroy(handle)


if __name__ == '__main__':
    unittest.main()
