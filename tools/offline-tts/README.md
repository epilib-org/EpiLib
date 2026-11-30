> Model weights are now optional downloads. See [optional speech packaging](../speech/README.md) for installation and test-fixture preparation. Native runtimes remain bundled.

# Additional offline read-aloud engines

EpiLib bundles **KittenTTS Nano 0.8 INT8** and **Pocket TTS INT8** on macOS,
alongside Kokoro and system speech. Choose **Read Aloud → Options → Local →
Voice engine**. Both new catalogs currently use the English (United States)
language selection. Kitten offers Jasper, Bella, Bruno, Luna, Hugo, Rosie, Leo
and Kiki; Pocket offers Alba, Bill Boerst and Caro Davy.

No Python environment, separate service, account, or model download is needed
when reading. The native bridge targets macOS 13.3 or newer and supports Apple Silicon and Intel;
real inference and Gecko integration were tested on Apple Silicon. Windows and
Linux do not currently advertise these additional voices. Their existing speech
options are unchanged.

## Architecture and ownership

The shared engine registry, session contracts, playback controller and worker
transport are documented in [Offline speech architecture](../../reader/src/common/read-aloud/engines/README.md).
Kitten and Pocket inference adapters supply their model-specific preprocessing;
`tools/offline-tts/engines.hpp` supplies native configuration strategies. Both
models use the same bounded queue, cancellation and reader-owned lifetime.

Pausing, skipping, changing voices or closing the Read Aloud popup releases only
playback work. Models and Pocket voice conditioning remain owned by the reader.
Explicit reader closure joins inference and frees native resources.

## Hardware execution and failure handling

The runtime is pinned to sherpa-onnx **v2.0.3**, including its ONNX Runtime.
Core ML is attempted when that runtime advertises it. Its `coreml-automatic`
label means Core ML controls supported ANE/GPU/CPU partitions; it does not promise
exclusive Neural Engine execution. CPU uses 2–8 threads according to the host's
reported logical core count.

**Observed limitation on the development Mac:** the pinned Kitten graph rejects
Core ML during initialization; Pocket loads but rejects its first inference.
Both work with multithreaded CPU. Initialization failure automatically retries
CPU. A first-inference failure also retries CPU, but only if no audio has been
delivered. Once any PCM has been sent, a failure is reported instead of replaying
a spoken prefix. Subsequent sentences reuse the successful CPU session.

This is not a claim that these models have working ANE acceleration. Improving
their Core ML graph compatibility is a separate model-conversion task. Kokoro's
existing acceleration strategy is unchanged.

## Reproducible assets and packaging

`assets.json` pins download URLs and archive/reference SHA-256 checksums.
`js-build/offline-tts.js` verifies them, extracts a build-only cache, copies only
the required model/reference files, uses the shared `UniversalSpeechRuntime` builder for arm64 and x86_64,
combines and signs the libraries. `app/build.sh` keeps these assets outside
`omni.ja` at `Contents/Resources/app/offline-tts-native`.

`payload-sha256.json` independently pins every packaged model, voice and notice.
The final package checker verifies these digests, universal library headers and
the JS bridge/worker files. Update the pins deliberately when upgrading models
or attribution. Do not regenerate them merely to hide a mismatched download.

Read `NOTICES.md` and the bundled full licenses before redistributing. In
particular, Pocket weights and the Alba reference require CC BY attribution;
they must not be described as MIT-licensed weights. The other Pocket reference
recordings are the credited CC0 Voice-Zero examples. Arbitrary voice cloning is
not part of this UI.

## Tests and rebuild

From the desktop checkout with its supported Node toolchain available:

```sh
npm run build
npm test --prefix reader
node --test test/node/offline-speech-*.test.mjs test/node/speech-*.test.mjs
node --test js-build/test/speech-runtime.test.js
python3 test/offline_tts_native_test.py
python3 test/offline_tts_isolation_test.py
python3 test/offline_tts_package_test.py
# Close EpiLib before the native runner replaces the staged application.
CI=1 test/runtests.sh -f -b speechEngineRegistry offlineSpeech readerReadAloudReopen readerReadAloudOptions readerReadAloud kokoroReadAloud
# Restore the normal application after running the test build.
./scripts/rebuild.sh
./scripts/rebuild.sh
python3 tools/speech/check-package.py app/staging/EpiLib.app
```

Pure tests cover engine selection, privileged request validation, model lifetime,
Core ML fallback and corrupt/incomplete packages. The C ABI test performs real
CPU inference, cancellation and reuse for both models. Gecko tests use a
disposable PDF/profile, disable networking and exercise the actual Options
picker, persisted selection, PCM decoding/playback, pause, voice switching and
reader closure. The macOS branding workflow runs all these checks.
