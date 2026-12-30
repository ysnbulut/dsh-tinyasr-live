# Third-party notices

## Derived TinyASR DSH integration

Provider, language-pack, worker, and client integration code derives from **dsh-tinyasr-voice** by Viktor (rumoz):

- Source: https://github.com/rumoz/dsh-tinyasr-voice
- License: GPL-3.0-or-later; see `LICENSE`.
- TinyASR Live changes: independent package/provider identity `tinyasr-live-local`, Turkish/Azerbaijani defaults, live-draft behavior, packaging, and documentation. Modifications copyright (c) 2026 Yasin Bulut, distributed under GPL-3.0-or-later.

## TinyASR

- Project: https://github.com/dkaraush/tinyasr
- Model: https://huggingface.co/TelegramMessenger/TinyASR
- Runtime source revision: `39021c5372df3d311c9968583c60331e03ab097b`.
- Model revision: `7a22af6ecb5b28aab96afb92be6b528b079a4d7d`.
- License: GPL-3.0-or-later; see `LICENSE` and `LICENSE.tinyasr`.
- `runtime/tinyasr.wasm` and `runtime/tinyasr-relaxed.wasm` are unmodified upstream WebAssembly builds. `models/` contains the upstream auxiliary models; language packs are downloaded on demand using the pins in `packs.json`.
- The model card states that training used primarily YODAS v3 (ESPnet, CC BY 3.0), a corpus of Creative Commons-licensed YouTube audio. See the model card for per-source attribution.

## Silero VAD

- Project: https://github.com/snakers4/silero-vad
- Asset: `models/silero_vad.onnx.gz`.
- License: MIT, copyright (c) 2020-present Silero Team; see `LICENSE.silero-vad`.

## DeepSeek Harness client and speech packages

The browser integration derives from `@deepseek-ai/dsh-experimental-client-ui-voice-input` and uses generated Remote descriptors from `@deepseek-ai/dsh-experimental-api-speech-to-text`:

- Copyright (c) 2026 DeepSeek.
- License: MIT; see `LICENSE.dsh-client-ui-voice-input`.
- DSH packages are Host-provided dependencies and are not relicensed or copied as standalone package source into this distribution. The generated speech descriptor is included in the browser artifact under the upstream MIT license.
- TinyASR Live modifications include its own module identity, provider-catalog selection, live draft ownership, and Turkish/English interface text.

The microphone icon is derived from the tiny microphone artwork distributed with dsh-tinyasr-voice under GPL-3.0-or-later.
