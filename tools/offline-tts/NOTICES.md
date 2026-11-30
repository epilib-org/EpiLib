# Bundled offline speech attribution

- KittenTTS Nano 0.8 INT8: KittenML, Apache-2.0. ONNX preparation and voice
  conversion by sherpa-onnx contributors. https://github.com/KittenML/KittenTTS
- Pocket TTS: Kyutai, CC BY 4.0. Quantized ONNX export by KevinAHM and
  sherpa-onnx contributors. https://huggingface.co/kyutai/pocket-tts and
  https://github.com/KevinAHM/pocket-tts-onnx-export . Models are redistributed
  in quantized ONNX form; originals are not trained or modified by EpiLib.
- Alba voice: Alba MacKenna, casual reference recording, CC BY 4.0.
  https://huggingface.co/kyutai/tts-voices/tree/main/alba-mackenna
- Bill Boerst and Caro Davy voice references: Voice-Zero / LibriVox, CC0,
  distributed by Kyutai at https://huggingface.co/kyutai/tts-voices/tree/main/voice-zero .
  Inference uses at most the first ten seconds for voice conditioning.
- sherpa-onnx v2.0.3: Xiaomi Corporation and contributors, Apache-2.0.
  https://github.com/k2-fsa/sherpa-onnx/tree/v2.0.3
- ONNX Runtime: Microsoft Corporation, MIT.
  https://github.com/microsoft/onnxruntime

Full model licenses accompany each model directory; runtime licenses accompany
this file. Kitten phonemization reuses EpiLib's existing bundled phonemizer.js /
eSpeak implementation and its notices in reader/kokoro/licenses. No external
service receives document text or speech audio.
