"""Real CPU inference/streaming without Gecko, using only bundled fixed assets.

The bridge ABI is deliberately tiny. These integration tests exercise both
models, finite audio, incremental delivery, cancellation and session reuse.
They never load user profiles, write speech to disk, or use network services.
"""
import ctypes as c
from pathlib import Path
import time
import unittest

ROOT = Path(__file__).resolve().parents[1]
BUNDLE = ROOT / 'build/resource/offline-tts-native'

class NativeSpeech(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        """Bind the same ABI used by Gecko, without mocking model inference."""
        cls.lib = c.CDLL(str(BUNDLE / 'libepilib-offline-tts.dylib'))
        cls.lib.epilib_tts_create.argtypes = [c.c_int, c.c_char_p, c.c_int, c.c_char_p]
        cls.lib.epilib_tts_create.restype = c.c_void_p
        cls.lib.epilib_tts_start.argtypes = [c.c_void_p, c.c_char_p, c.c_int, c.POINTER(c.c_int32), c.c_int]
        cls.lib.epilib_tts_read.argtypes = [c.c_void_p, c.POINTER(c.POINTER(c.c_float)), c.POINTER(c.c_int)]
        cls.lib.epilib_tts_cancel.argtypes = [c.c_void_p]
        cls.lib.epilib_tts_destroy.argtypes = [c.c_void_p]
        cls.lib.epilib_tts_free.argtypes = [c.c_void_p]
        cls.lib.epilib_tts_error.restype = c.c_char_p

    def collect(self, handle):
        """Drain the bounded native queue with a deadline, freeing every chunk."""
        total, chunks, deadline = 0, 0, time.monotonic() + 90
        while time.monotonic() < deadline:
            audio, count = c.POINTER(c.c_float)(), c.c_int()
            result = self.lib.epilib_tts_read(handle, c.byref(audio), c.byref(count))
            if result == 0: return total, chunks
            self.assertGreaterEqual(result, 0, self.lib.epilib_tts_error())
            if result == 1:
                try:
                    import math
                    self.assertGreater(count.value, 0)
                    self.assertTrue(all(math.isfinite(audio[i]) for i in range(count.value)))
                    total += count.value
                    chunks += 1
                finally: self.lib.epilib_tts_free(audio)
            else: time.sleep(.01)
        self.fail('Offline synthesis exceeded its deadline')

    def test_both_models_stream_cancel_and_reuse(self):
        """An interrupted request must not poison the retained model session."""
        for engine in (0, 1):
            with self.subTest(engine=engine):
                handle = self.lib.epilib_tts_create(engine, str(BUNDLE).encode(), 4, b'cpu')
                self.assertTrue(handle, self.lib.epilib_tts_error())
                # Kitten receives pre-phonemized Unicode from the local JS worker.
                phonemes = 'həlˈoʊ wˈɜːld.'
                points = (c.c_int32 * len(phonemes))(*map(ord, phonemes))
                try:
                    self.assertNotEqual(self.lib.epilib_tts_start(handle, b'Hello world.', 99, points, len(points)), 0)
                    for attempt in range(2):
                        self.assertEqual(self.lib.epilib_tts_start(handle, b'Hello world. EpiLib reads on this computer.', 0, points, len(points)), 0)
                        if not attempt:
                            self.lib.epilib_tts_cancel(handle)
                        else:
                            samples, chunks = self.collect(handle)
                            self.assertGreater(samples, 2400)
                            self.assertGreaterEqual(chunks, 1)
                            if engine == 1: self.assertGreater(chunks, 1, 'Pocket must stream before final completion')
                finally: self.lib.epilib_tts_destroy(handle)

    def test_every_advertised_speaker_produces_audio(self):
        """Catch voice-index or missing-reference errors hidden by default voices.

        Reuse one session per engine to exercise the real conditioning cache.
        Each speaker must produce finite, nonempty PCM; this is an integration
        check of catalog-to-model compatibility, not a subjective quality score.
        """
        phonemes = 'həlˈoʊ wˈɜːld.'
        points = (c.c_int32 * len(phonemes))(*map(ord, phonemes))
        for engine, speakers in [(0, 8), (1, 3)]:
            handle = self.lib.epilib_tts_create(engine, str(BUNDLE).encode(), 4, b'cpu')
            self.assertTrue(handle, self.lib.epilib_tts_error())
            try:
                for speaker in range(speakers):
                    with self.subTest(engine=engine, speaker=speaker):
                        self.assertEqual(self.lib.epilib_tts_start(handle, b'Hello world.', speaker, points, len(points)), 0)
                        samples, _ = self.collect(handle)
                        self.assertGreater(samples, 2400)
            finally:
                self.lib.epilib_tts_destroy(handle)

if __name__ == '__main__': unittest.main()
