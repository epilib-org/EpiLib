# Offline native Kokoro inference

The desktop reader owns a lazy model session for its lifetime. Phonemization
and tokenization still run in the bundled Kokoro JavaScript worker. A narrow
host bridge sends numeric tensors to a dedicated privileged ChromeWorker, which
calls `kokoro.cpp` through js-ctypes. No PDF text or audio is sent to a server.

On Apple Silicon, session creation tries Core ML `CPUAndNeuralEngine`, then
`CPUAndGPU`, then ONNX Runtime CPU with 2–8 inference threads. Intel Macs skip
the Neural Engine attempt. Failed first inference also advances the fallback
chain. Core ML can execute unsupported graph operations on the CPU; the reported
backend describes the requested compute policy, not exclusive accelerator use.

The native binaries require macOS 13.3 or later (the pinned runtime's minimum).
Browser embeddings without the native host try WebGPU, then WASM. Threaded WASM
requires cross-origin isolation/SharedArrayBuffer; a browser without these
capabilities reports its single-thread fallback explicitly. This does not affect
the bundled macOS native CPU fallback.

`node js-build/kokoro-native.js` compiles a universal macOS bridge and copies the
matching runtime and model under `build/resource/kokoro-native`. Packaging moves
that directory beside `omni.ja`, because dyld cannot load a library from a zip.
The build is invoked after the reader installs its locked dependencies. The
runtime is `onnxruntime-node` 1.21.0; changing it requires updating the header and
running the native ABI, fallback-policy, and packaged reader tests.

The vendored C header and MIT license come from Microsoft's ONNX Runtime v1.21.0:

- `include/onnxruntime/core/session/onnxruntime_c_api.h`
- `LICENSE`

Fetched from the jsDelivr mirror of `microsoft/onnxruntime@v1.21.0`:

- Header SHA-256: `7783e9664bdb0b1b36145b5c8587dd1bc9a399aa000edf2e3dd03003cafc6882`
- License SHA-256: `2f07c72751aed99790b8a4869cf2311df85a860b22ded05fa22803587a48922c`

Run `python3 test/kokoro_native_test.py` for real offline CPU inference, and
`node --test test/node/kokoro-*.test.mjs` for host/policy regression tests. Native
reader tests in `test/tests/kokoroReadAloudTest.js` exercise packaged acceleration,
PCM decoding, pause/resume, model reuse, and offline failure reporting.
