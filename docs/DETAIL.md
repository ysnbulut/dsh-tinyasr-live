# TinyASR Live Dictation

Click **TinyASR Live / Canlı Dikte** beside the composer model selector, allow microphone access, and speak. Native TinyASR streaming writes partial and committed text into an empty DSH composer draft.

Click **Stop** to finalize the transcript with the native session finish operation. Nothing is sent automatically. Cancel removes only the plugin-owned span when its revision and caret are still unchanged.

Live writing starts only in an empty plain-text draft without references or attachments. It replaces only the plugin-owned `TokenSpan`, not the whole editor. User edits, caret movement, references, or attachments stop replacement to protect the draft.

On DSH Desktop, microphone capture and TinyASR recognition run locally. On remote `dsh web`, the browser captures microphone PCM and sends it to the DSH Host over authenticated `/api/tinyasr-live`; recognition runs on that Host. Remote use therefore requires HTTPS, client microphone permission, and a reverse proxy that forwards this WebSocket upgrade.

The selected language pack is downloaded and SHA-256 verified on first use, then cached by DSH. Audio is not intentionally written to the session log. No LLM post-correction is performed.

See the [README](../README.md) for GitHub, Discover, remote-server, privacy, and verification details.
