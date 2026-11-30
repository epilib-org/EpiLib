# Optional offline speech models

EpiLib ships inference code, native libraries, WASM, phonemizers and required
notices. It does **not** ship neural weights or voice tensors in production.
Users install Kokoro, KittenTTS 0.8 or Pocket TTS under **Settings → General →
Read Aloud → Offline voice models**. Kitten/Pocket currently require macOS.
System speech remains available without downloading a model.

## Boundaries and ownership

- `resource/speech/models.json` is the application-controlled, versioned catalog.
  Each download has an HTTPS URL, exact size and SHA-256 digest. Archives also
  enumerate every extracted file and its digest. These are data-only downloads;
  native executable code remains in the signed application.
- `ModelStore` owns states, single-writer operations, staged installation,
  cancellation and reader leases. Its injected platform handles IO/transport;
  production and tests execute the same state machine.
- `GeckoModelPlatform` streams downloads through Gecko, reports progress, applies
  a size limit and timeout, hashes files, and extracts only pinned archive
  members. Hash failures never enable an engine. A Retry starts cleanly.
- `SpeechModelService` owns one store for the application process. Files live in
  `speech-models/` inside the active **EpiLib profile**, outside the executable
  and library database. App updates preserve them. Separate profiles have
  separate installations and cannot race over the same active model directory.
- `SpeechModelsView` renders the installer's state. Closing Settings removes its
  listener but does not cancel an intentional download. Reopening shows progress.
- Readers receive a snapshot of installed models and update their voice catalog
  after installation. They hold leases until explicitly closed, including while
  paused; removal therefore asks the user to close open readers first. It does
  not unexpectedly discard a loaded model or interrupt speech.
- Native hosts resolve model locations from the trusted store. Worker requests
  cannot supply native library paths or model paths. Kokoro's tokenizer/style
  files use logical `resource://epilib-speech-kokoro/` URLs backed by a narrow,
  manifest-validated asset-read interface. Gecko content workers cannot fetch
  profile files directly; the host returns only approved bytes. Its fetch policy
  still rejects external URLs; all synthesis is offline after installation.

## Installation and recovery

Downloads go to `<engine>-<version>.partial/`. Verify the archive before unpacking,
verify every required file, and rename the completed directory once. Interrupted
or corrupt downloads are never published. Cancel removes the partial directory;
Retry replaces it; startup removes abandoned staging for the current version. Installed models are rehashed at application initialization.
A changed/missing file disables the model and allows a clean re-download.

Model versions are pinned by the app, not by a mutable remote catalog. When
updating a model, update its version, URLs, sizes and digests together and run the
full contract/integration suites. Older version directories are left intact;
there is no background weight update. Model installation does not edit saved
voice IDs, libraries, sync settings or account credentials.

## Tests and packaging

`node --test test/node/speech-model-store.test.mjs` exercises failure/retry,
cancellation, integrity, leases and actual temporary files.
`npm test --prefix reader` includes installed-model catalog/session tests and all
existing engine/controller tests.

For the real native tests, first build JS, then explicitly prepare model fixtures:

```sh
npm run build
node tools/speech/prepare-test-assets.cjs
CI=1 test/runtests.sh -f -b optionalSpeechModels kokoroReadAloud offlineSpeech speechEngineRegistry
```

The fixture command uses the existing pinned build caches. The test harness
installs those payloads through the production store into its disposable profile,
replacing only remote transport with local copies. It restores the real downloader
before tests. The new native suite also exercises Gecko's real HTTP downloader,
SHA-256, atomic install and Settings buttons against a loopback fixture server.
Existing offline inference assertions remain unchanged.

`app/build.sh` always strips weights from native/reader runtime locations. It
includes fixture archives only in an explicit test package, outside `omni.ja`.
Normal builds drop them even when built after a test run. Finish with:

```sh
./scripts/rebuild.sh
python3 tools/speech/check-package.py app/staging/EpiLib.app
```

The finished-package check rejects bundled weights/test payloads and verifies
native runtimes, installer modules and the worker/WASM assets. Legacy full-model
package-check functions remain available for their unchanged regression tests.
