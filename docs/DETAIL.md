# TinyASR Live Dictation

Click **TinyASR Live / Canlı Dikte** beside the composer model selector. Allow microphone access and speak. Recognized text is written directly into the empty DSH composer draft and revised as more audio arrives.

Click **Stop** to finalize the transcript. Nothing is sent automatically. Cancel removes only the plugin-written preview when the draft has not been edited.

Live writing starts only in an empty plain-text draft without references or attachments. If you edit the draft, live replacement stops to protect your changes.

Recognition uses TinyASR's native streaming session: incremental PCM produces `partial`, `commit`, and `replace` events, and Stop calls the native session finish operation. Live writing replaces only the plugin-owned composer span, not the whole draft. The Turkish/Azerbaijani model pack is downloaded and verified on first use, then cached locally. Audio is not written to the session log.
