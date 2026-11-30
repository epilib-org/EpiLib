#pragma once

/**
 * Model strategies for the shared native streaming session. Each strategy owns
 * model-specific paths and reference recordings. The session owns scheduling,
 * cancellation, PCM queues and the Sherpa model itself. No path is read from
 * document content; root is supplied by the privileged application's bundle.
 */
class NativeSpeechEngine {
public:
    virtual ~NativeSpeechEngine() = default;
    virtual void configure(SherpaOnnxOfflineTtsConfig& cfg) = 0;
    virtual int speakers() const = 0;
    virtual bool needsPhonemes() const { return false; }
    virtual void prepare(SherpaOnnxGenerationConfig& cfg, int voice,
        const std::vector<int32_t>& phonemes, int32_t& length) = 0;

    /** Validate borrowed data before a generation thread copies or dereferences it. */
    void validate(int voice, const int32_t* points, int count) const {
        if (voice < 0 || voice >= speakers() || count < 0 || count > 4096
            || (count && !points) || (needsPhonemes() && !count)) {
            throw std::runtime_error("Invalid offline speech request");
        }
    }
};

/** Kitten uses a fixed speaker bank and Unicode phonemes prepared locally. */
class KittenNativeEngine final : public NativeSpeechEngine {
    std::string model, voices, tokens;
public:
    explicit KittenNativeEngine(const std::string& root)
        : model(root + "/kitten/model.int8.onnx"), voices(root + "/kitten/voices.bin"), tokens(root + "/kitten/tokens.txt") {}
    int speakers() const override { return 8; }
    bool needsPhonemes() const override { return true; }
    /** Member strings remain alive while Sherpa copies the configuration. */
    void configure(SherpaOnnxOfflineTtsConfig& cfg) override {
        cfg.model.kitten.model = model.c_str(); cfg.model.kitten.voices = voices.c_str();
        cfg.model.kitten.tokens = tokens.c_str(); cfg.model.kitten.length_scale = 1;
    }
    /** Generation borrows the enclosing thread's phoneme vector and length. */
    void prepare(SherpaOnnxGenerationConfig& cfg, int, const std::vector<int32_t>& phonemes, int32_t& length) override {
        length = static_cast<int32_t>(phonemes.size());
        cfg.phoneme_codepoints = phonemes.data(); cfg.phoneme_codepoints_lens = &length;
        cfg.phoneme_codepoints_num_sentences = 1;
    }
};

/** Pocket owns its tokenizer, component graphs and three attributed reference voices. */
class PocketNativeEngine final : public NativeSpeechEngine {
    std::string root, flow, main, encoder, decoder, conditioner, vocab, scores;
    std::vector<const SherpaOnnxWave*> references;
public:
    explicit PocketNativeEngine(const std::string& directory) : root(directory + "/pocket/"),
        flow(root + "lm_flow.int8.onnx"), main(root + "lm_main.int8.onnx"), encoder(root + "encoder.onnx"),
        decoder(root + "decoder.int8.onnx"), conditioner(root + "text_conditioner.onnx"),
        vocab(root + "vocab.json"), scores(root + "token_scores.json") {}
    /** RAII also cleans partial reference loading when configure() throws. */
    ~PocketNativeEngine() override { for (auto voice : references) SherpaOnnxFreeWave(voice); }
    int speakers() const override { return 3; }
    void configure(SherpaOnnxOfflineTtsConfig& cfg) override {
        cfg.model.pocket.lm_flow = flow.c_str(); cfg.model.pocket.lm_main = main.c_str();
        cfg.model.pocket.encoder = encoder.c_str(); cfg.model.pocket.decoder = decoder.c_str();
        cfg.model.pocket.text_conditioner = conditioner.c_str(); cfg.model.pocket.vocab_json = vocab.c_str();
        cfg.model.pocket.token_scores_json = scores.c_str(); cfg.model.pocket.voice_embedding_cache_capacity = speakers();
        for (const char* name : {"alba", "bill", "caro"}) {
            auto wave = SherpaOnnxReadWave((root + name + ".wav").c_str());
            if (!wave) throw std::runtime_error("Bundled Pocket voice is missing");
            references.push_back(wave);
        }
    }
    /** Bound conditioning to ten seconds; model caches each fixed reference. */
    void prepare(SherpaOnnxGenerationConfig& cfg, int voice, const std::vector<int32_t>&, int32_t&) override {
        auto reference = references.at(voice);
        cfg.reference_audio = reference->samples;
        cfg.reference_audio_len = std::min(reference->num_samples, reference->sample_rate * 10);
        cfg.reference_sample_rate = reference->sample_rate;
        cfg.extra = "{\"max_reference_audio_len\":10.0,\"seed\":42}";
    }
};

/** The only native engine switch: extending the factory adds a new strategy. */
static std::unique_ptr<NativeSpeechEngine> createEngine(int id, const std::string& root) {
    switch (id) {
        case 0: return std::make_unique<KittenNativeEngine>(root);
        case 1: return std::make_unique<PocketNativeEngine>(root);
        default: throw std::runtime_error("Invalid offline engine");
    }
}
