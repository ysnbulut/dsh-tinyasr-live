# dsh-tinyasr-live

Standalone local live dictation plugin for DeepSeek Harness 0.4.0-rc.2.

- One dedicated **TinyASR Live / Canlı Dikte** microphone button in the composer.
- Live recognized text is written directly into the empty DSH composer draft.
- Stop finalizes the text; it never sends the message automatically.
- Local TinyASR WebAssembly recognition; audio is not uploaded or written to the session log.
- Turkish/Azerbaijani pack (`tr-az`) is downloaded, SHA-256 verified and cached on first use.
- Native TinyASR v10 streaming: one session per recording, incremental PCM, `partial`/`commit`/`replace` events.

## Install in DSH

Local directory (exact path on this machine):

```text
D:\instabox.sh\dsh-tinyasr-live
```

Open **Plugins → Add plugin** and select that directory. Install the published v1.0.0 commit from Git:

```text
git+https://github.com/ysnbulut/dsh-tinyasr-live.git#609fcf90a01d0e316b6a139b69acfc97b4e33d1b
```

Or add this plugin-market index in **Plugins → Discover**:

```text
git+https://github.com/ysnbulut/dsh-tinyasr-live.git
```

The index selects the same pinned v1.0.0 commit. A release archive is also attached to **v1.0.0** on GitHub.

**Install only this one plugin.** Do not enable another TinyASR/voice-input bundle at the same time: composer microphone slots and the speech Remote are shared.

## Behavior and privacy

- Default language: Turkish (`tr`); default pack: Turkish/Azerbaijani (`tr-az`).
- Native `tinyasr_session_push` produces partial and committed events; Stop uses `tinyasr_session_finish` instead of retranscribing the whole file.
- Live replacement starts only in an empty plain-text draft and changes only the plugin-owned `TokenSpan`. It uses `insertText`, never whole-draft replacement. User edits, caret movement, references, or attachments stop replacement to protect the draft.
- Recording stops after at most 600 seconds. Stop finalizes the text; nothing is sent automatically.
- The first use downloads the roughly 31 MB `tr-az` pack from Hugging Face or HF-Mirror, verifies its exact size and SHA-256, and caches it under `$DSH_HOME/cache/tinyasr-voice/packs`, shared with other TinyASR editions. Later recognition works offline.
- Microphone PCM is processed on the DSH host through its authenticated local WebSocket. Recognition makes no audio uploads and does not write audio to the session log. Only the initial model-pack download uses the network.

## Build and test

```sh
npm install
npm run build
npm test
```

## Source and licenses

TinyASR runtime/models: https://github.com/dkaraush/tinyasr and https://huggingface.co/TelegramMessenger/TinyASR

Provider/pack implementation derives from https://github.com/rumoz/dsh-tinyasr-voice (GPL-3.0-or-later). DSH client protocol artifacts derive from DeepSeek Harness (MIT); see `THIRD_PARTY_NOTICES.md` and bundled license files.
