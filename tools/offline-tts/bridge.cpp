/**
 * EpiLib's narrow ABI for KittenTTS and Pocket TTS. A reader owns one session
 * per used engine. Inference runs on a C++ thread; Gecko polls a bounded PCM
 * queue, so callbacks never enter JavaScript from a foreign thread. Cancellation
 * joins only that generation and keeps model/voice caches alive until close.
 */
#include "vendor/sherpa-c-api.h"
#include "../kokoro-native/vendor/onnxruntime_c_api.h"
#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <condition_variable>
#include <cstdlib>
#include <cstring>
#include <deque>
#include <memory>
#include <mutex>
#include <stdexcept>
#include <string>
#include <thread>
#include <vector>
#include "engines.hpp"

static thread_local std::string errorText;

/** Queue memory is capped independently of the reader's sentence buffer. */
struct Session {
    const SherpaOnnxOfflineTts* model = nullptr;
    std::unique_ptr<NativeSpeechEngine> engine;
    std::mutex mutex;
    std::condition_variable changed;
    std::deque<std::vector<float>> chunks;
    std::thread generation;
    std::atomic<bool> cancelled{false};
    bool done = true;
    size_t emitted = 0;
    std::string error;
    /** Stop generation before releasing model state or reference waveforms. */
    void cancel() {
        cancelled = true; changed.notify_all();
        if (generation.joinable()) generation.join();
        std::lock_guard<std::mutex> lock(mutex);
        chunks.clear(); done = true;
    }
    ~Session() {
        cancel();
        if (model) SherpaOnnxDestroyOfflineTts(model);
    }
};

/** Copy native PCM into a bounded queue; returning zero cancels upstream work. */
static int32_t receive(const float* samples, int32_t count, float, void* context) {
    auto s = static_cast<Session*>(context);
    if (!samples || count <= 0 || count > 24000 * 120) return 0;
    for (int i = 0; i < count; i++) if (!std::isfinite(samples[i])) {
        std::lock_guard<std::mutex> lock(s->mutex);
        s->error = "Invalid offline speech samples"; return 0;
    }
    std::unique_lock<std::mutex> lock(s->mutex);
    s->changed.wait(lock, [&] { return s->cancelled || s->chunks.size() < 4; });
    if (s->cancelled) return 0;
    s->chunks.emplace_back(samples, samples + count);
    s->emitted += count;
    return 1;
}

extern "C" {
/** Borrowed error text survives until the next call on the same worker thread. */
const char* epilib_tts_error() { return errorText.c_str(); }

/** Report actual runtime support; never label a CPU-only build as accelerated. */
int epilib_tts_has_coreml() {
    const auto api = OrtGetApiBase()->GetApi(ORT_API_VERSION);
    char** providers = nullptr; int count = 0; int found = 0;
    auto status = api->GetAvailableProviders(&providers, &count);
    if (status) { api->ReleaseStatus(status); return 0; }
    for (int i = 0; i < count; i++) if (std::string(providers[i]) == "CoreMLExecutionProvider") found = 1;
    status = api->ReleaseAvailableProviders(providers, count);
    if (status) api->ReleaseStatus(status);
    return found;
}

/**
 * Create only a fixed, bundled engine. No filesystem paths originate in reader
 * content. Provider names are selected by the privileged host, with CPU fallback
 * if the runtime cannot initialize accelerated inference for these graphs.
 */
void* epilib_tts_create(int engine, const char* root, int threads, const char* provider) {
    errorText.clear();
    try {
        if (!root) throw std::runtime_error("Invalid offline engine");
        auto s = std::make_unique<Session>(); s->engine = createEngine(engine, root);
        SherpaOnnxOfflineTtsConfig cfg{};
        cfg.model.num_threads = std::max(2, std::min(threads, 8));
        cfg.model.provider = provider; cfg.max_num_sentences = 1; cfg.silence_scale = 0.2f;
        s->engine->configure(cfg);
        s->model = SherpaOnnxCreateOfflineTts(&cfg);
        if (!s->model) throw std::runtime_error("Offline model initialization failed");
        if (SherpaOnnxOfflineTtsSampleRate(s->model) != 24000) throw std::runtime_error("Unsupported speech sample rate");
        return s.release();
    } catch (const std::exception& e) { errorText = e.what(); return nullptr; }
}

/**
 * Start a bounded sentence/chunk, copying all borrowed inputs before returning.
 * Kitten takes local eSpeak codepoints; Pocket uses its own text tokenizer and
 * only our bundled reference voices. A second request is rejected until the
 * previous one has been drained or cancelled, preventing overlapping inference.
 */
int epilib_tts_start(void* handle, const char* text, int voice, const int32_t* points, int count) {
    errorText.clear();
    try {
        auto s = static_cast<Session*>(handle);
        if (!s || !text || !*text || std::strlen(text) > 50000) throw std::runtime_error("Invalid offline speech request");
        s->engine->validate(voice, points, count);
        { std::lock_guard<std::mutex> lock(s->mutex);
          if (!s->done || !s->chunks.empty()) throw std::runtime_error("Offline model is busy"); }
        if (s->generation.joinable()) s->generation.join();
        std::string input(text);
        std::vector<int32_t> phonemes;
        if (count) phonemes.assign(points, points + count);
        s->cancelled = false; s->done = false; s->emitted = 0; s->error.clear();
        s->generation = std::thread([s, input, phonemes, voice] {
            try {
                SherpaOnnxGenerationConfig cfg{};
                cfg.speed = 1; cfg.sid = voice; cfg.num_steps = 5; cfg.silence_scale = 0.2f;
                int32_t length = 0;
                s->engine->prepare(cfg, voice, phonemes, length);
                const auto audio = SherpaOnnxOfflineTtsGenerateWithConfig(s->model, input.c_str(), &cfg, receive, s);
                if (audio) {
                    // Kitten's pre-phonemized path may return PCM without a
                    // callback. Emit that bounded chunk once; Pocket already
                    // delivered incremental frames and must not be duplicated.
                    if (!s->emitted && !s->cancelled && audio->n > 0) receive(audio->samples, audio->n, 1, s);
                    SherpaOnnxDestroyOfflineTtsGeneratedAudio(audio);
                }
                else if (!s->cancelled) throw std::runtime_error("Offline speech generation failed");
            } catch (const std::exception& e) {
                std::lock_guard<std::mutex> lock(s->mutex); s->error = e.what();
            }
            { std::lock_guard<std::mutex> lock(s->mutex); s->done = true; }
            s->changed.notify_all();
        });
        return 0;
    } catch (const std::exception& e) { errorText = e.what(); return -1; }
}

/** Nonblocking polling: 1=owned PCM chunk, 2=waiting, 0=finished, -1=error. */
int epilib_tts_read(void* handle, float** audio, int* count) {
    auto s = static_cast<Session*>(handle);
    if (!s || !audio || !count) { errorText = "Invalid stream handle"; return -1; }
    *audio = nullptr; *count = 0;
    std::lock_guard<std::mutex> lock(s->mutex);
    if (!s->error.empty()) { errorText = s->error; return -1; }
    if (s->chunks.empty()) return s->done ? 0 : 2;
    auto& chunk = s->chunks.front();
    auto output = static_cast<float*>(std::malloc(chunk.size() * sizeof(float)));
    if (!output) { errorText = "Unable to allocate speech audio"; return -1; }
    std::memcpy(output, chunk.data(), chunk.size() * sizeof(float));
    *audio = output; *count = static_cast<int>(chunk.size()); s->chunks.pop_front(); s->changed.notify_all();
    return 1;
}
/** Matching ownership operations are safe for null handles and repeated cancellation. */
void epilib_tts_free(void* audio) { std::free(audio); }
void epilib_tts_cancel(void* handle) { if (handle) static_cast<Session*>(handle)->cancel(); }
void epilib_tts_destroy(void* handle) { delete static_cast<Session*>(handle); }
}
