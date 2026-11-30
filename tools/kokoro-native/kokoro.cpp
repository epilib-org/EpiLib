/**
 * Small, synchronous C ABI for EpiLib's privileged inference worker.
 *
 * Only tensors cross this boundary: PDF text, credentials and network access
 * never enter the native runtime. The ChromeWorker owns each session and calls
 * it serially. Catches at every ABI boundary keep C++ exceptions out of js-ctypes.
 * ONNX Runtime and the model are bundled; no download or global installation is
 * required. Core ML may run unsupported operators on CPU, even in ANE mode.
 */
#include "vendor/onnxruntime_c_api.h"
#include <algorithm>
#include <cmath>
#include <cstdlib>
#include <cstring>
#include <memory>
#include <stdexcept>
#include <string>

static const OrtApi* api = OrtGetApiBase()->GetApi(ORT_API_VERSION);
static thread_local std::string lastError;

/** Convert owned ORT errors into exceptions, releasing their native storage. */
static void check(OrtStatus* status) {
    if (!status) return;
    std::string message = api->GetErrorMessage(status);
    api->ReleaseStatus(status);
    throw std::runtime_error(message);
}

/** Session lifetime also owns the environment and CPU allocator descriptor. */
struct Session {
    OrtEnv* env = nullptr;
    OrtSession* model = nullptr;
    OrtMemoryInfo* memory = nullptr;
    int threads = 0;
    ~Session() {
        if (model) api->ReleaseSession(model);
        if (memory) api->ReleaseMemoryInfo(memory);
        if (env) api->ReleaseEnv(env);
    }
};

extern "C" {
/** Error text is thread-local, valid until the next ABI operation on that thread. */
const char* epilib_kokoro_error() { return lastError.c_str(); }

/**
 * Create a model with an explicit execution policy: 0=CPU, 1=Neural Engine,
 * 2=GPU. Core ML uses its modern provider-options API; the legacy ANE flag only
 * checks device availability and does not select Neural Engine compute units.
 * Session-creation errors are returned to the caller, which tries the next
 * backend. The CPU pool is bounded so multiple readers cannot occupy all cores.
 */
void* epilib_kokoro_create(const char* path, int mode, int threads) {
    lastError.clear();
    OrtSessionOptions* options = nullptr;
    try {
        if (!path || mode < 0 || mode > 2) throw std::runtime_error("Invalid inference backend");
        auto session = std::make_unique<Session>();
        session->threads = std::max(2, std::min(threads, 8));
        check(api->CreateEnv(ORT_LOGGING_LEVEL_ERROR, "EpiLib Kokoro", &session->env));
        check(api->CreateSessionOptions(&options));
        check(api->SetIntraOpNumThreads(options, session->threads));
        check(api->SetInterOpNumThreads(options, 1));
        check(api->AddSessionConfigEntry(options, "session.intra_op.allow_spinning", "0"));
        check(api->SetSessionGraphOptimizationLevel(options, ORT_ENABLE_ALL));
        if (mode) {
            const char* keys[] = {"ModelFormat", "MLComputeUnits"};
            const char* values[] = {"MLProgram", mode == 1 ? "CPUAndNeuralEngine" : "CPUAndGPU"};
            check(api->SessionOptionsAppendExecutionProvider(options, "CoreML", keys, values, 2));
        }
        check(api->CreateSession(session->env, path, options, &session->model));
        api->ReleaseSessionOptions(options); options = nullptr;
        check(api->CreateCpuMemoryInfo(OrtArenaAllocator, OrtMemTypeDefault, &session->memory));
        return session.release();
    }
    catch (const std::exception& error) {
        if (options) api->ReleaseSessionOptions(options);
        lastError = error.what(); return nullptr;
    }
}

/** Expose the configured CPU fallback pool for diagnostics and integration tests. */
int epilib_kokoro_threads(void* handle) { return handle ? static_cast<Session*>(handle)->threads : 0; }

/**
 * Run one bounded phoneme chunk. Input/style arrays remain owned by js-ctypes
 * throughout this synchronous call. Copy output into malloc storage because ORT
 * owns and releases its output tensor before we return. Caller must free it.
 * Playback rate, not inference speed, handles user speed changes without having
 * to throw away prefetched audio.
 */
int epilib_kokoro_run(void* handle, const int64_t* ids, int count,
    const float* style, float** audio, int* samples) {
    lastError.clear();
    OrtValue* inputs[3] = {nullptr, nullptr, nullptr};
    OrtValue* output = nullptr;
    OrtTensorTypeAndShapeInfo* shape = nullptr;
    auto cleanup = [&]() {
        for (auto input : inputs) if (input) api->ReleaseValue(input);
        if (output) api->ReleaseValue(output);
        if (shape) api->ReleaseTensorTypeAndShapeInfo(shape);
    };
    try {
        if (!handle || !ids || !style || !audio || !samples || count < 2 || count > 512)
            throw std::runtime_error("Invalid Kokoro input tensor");
        *audio = nullptr; *samples = 0;
        for (int i = 0; i < count; ++i) if (ids[i] < 0 || ids[i] > 177)
            throw std::runtime_error("Invalid phoneme token");
        for (int i = 0; i < 256; ++i) if (!std::isfinite(style[i]))
            throw std::runtime_error("Invalid voice style");
        auto session = static_cast<Session*>(handle);
        int64_t idShape[] = {1, count}, styleShape[] = {1, 256}, speedShape[] = {1};
        float speed = 1;
        check(api->CreateTensorWithDataAsOrtValue(session->memory, const_cast<int64_t*>(ids), count * sizeof(int64_t),
            idShape, 2, ONNX_TENSOR_ELEMENT_DATA_TYPE_INT64, &inputs[0]));
        check(api->CreateTensorWithDataAsOrtValue(session->memory, const_cast<float*>(style), 256 * sizeof(float),
            styleShape, 2, ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT, &inputs[1]));
        check(api->CreateTensorWithDataAsOrtValue(session->memory, &speed, sizeof(speed),
            speedShape, 1, ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT, &inputs[2]));
        const char* names[] = {"input_ids", "style", "speed"};
        const char* outputs[] = {"waveform"};
        check(api->Run(session->model, nullptr, names, const_cast<const OrtValue* const*>(inputs), 3, outputs, 1, &output));
        check(api->GetTensorTypeAndShape(output, &shape));
        size_t length = 0;
        check(api->GetTensorShapeElementCount(shape, &length));
        if (!length || length > 24000 * 600) throw std::runtime_error("Invalid audio length");
        float* data = nullptr;
        check(api->GetTensorMutableData(output, reinterpret_cast<void**>(&data)));
        for (size_t i = 0; i < length; ++i) if (!std::isfinite(data[i])) throw std::runtime_error("Invalid audio sample");
        auto copy = static_cast<float*>(std::malloc(length * sizeof(float)));
        if (!copy) throw std::bad_alloc();
        std::memcpy(copy, data, length * sizeof(float));
        *audio = copy; *samples = static_cast<int>(length);
        cleanup(); return 0;
    }
    catch (const std::exception& error) { cleanup(); lastError = error.what(); return 1; }
}

/** Matching deallocators prevent allocator mismatches across the JS boundary. */
void epilib_kokoro_free(void* audio) { std::free(audio); }
void epilib_kokoro_destroy(void* handle) { delete static_cast<Session*>(handle); }
}
