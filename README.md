# TinyASR Live Dictation for DeepSeek Harness

A standalone dictation plugin for **DeepSeek Harness 0.4.0-rc.2**. It adds a **TinyASR Live / Canlı Dikte** microphone button to the composer and writes recognized speech into an empty composer draft while you speak.

- Native TinyASR v10 streaming: incremental PCM and `partial` / `commit` / `replace` events.
- Stop finalizes the transcript with `tinyasr_session_finish`; it does not retranscribe the whole recording and **does not send the message**.
- Live writing changes only the plugin-owned composer span. User edits, caret movement, references, or attachments stop replacement to protect the draft.
- Turkish (`tr`) and Azerbaijani (`az`) are supported by the default `tr-az` language pack. The plugin catalog also contains other packs.
- Maximum recording duration: 600 seconds.

## Requirements

- DSH `0.4.0-rc.2`.
- Git and network access for installation.
- A browser with WebAssembly and microphone support.
- **For remote `dsh web`: HTTPS (or a browser-trusted localhost address), microphone permission, and a reverse proxy that forwards WebSocket upgrades.**

## Install from GitHub

Open **Plugins → Add plugin** and enter the pinned v1.0.0 source:

```text
git+https://github.com/ysnbulut/dsh-tinyasr-live.git#609fcf90a01d0e316b6a139b69acfc97b4e33d1b
```

### Install through Discover

1. In **Plugins**, enable **Custom plugin indexes** under **Experimental plugins** if it is not already enabled.
2. Open **Discover → Add index source** and enter:

   ```text
   git+https://github.com/ysnbulut/dsh-tinyasr-live.git
   ```

3. Select **TinyASR Live Dictation**, review the source in the confirmation dialog, and install **v1.0.0**.

The index is [index.json](index.json) and selects the same pinned commit. A prebuilt package is also available in the [v1.0.0 release](https://github.com/ysnbulut/dsh-tinyasr-live/releases/tag/v1.0.0). Download and extract `dsh-tinyasr-live-1.0.0.tgz`, then select the extracted package directory through **Plugins → Add plugin**.

**Install only one dictation plugin.** Do not enable another TinyASR or voice-input bundle at the same time: composer microphone slots and speech services are shared.

## Use on DSH Desktop

1. Open **Plugins → TinyASR Live Dictation**.
2. Set **Recognition service** to **TinyASR Live (local)** and **Language** to **Turkish** (or another installed pack language).
3. On first use, DSH downloads the selected language pack (approximately 31 MB for `tr-az`), verifies its size and SHA-256, and stores it in the DSH cache. Later recognition can run without downloading the pack again.
4. Return to an empty composer, click **TinyASR Live**, allow microphone access, and speak.
5. Click **Stop**. The transcript remains in the draft; nothing is sent automatically.

## Use on a remote `dsh web` server

The browser and the DSH Host have different roles:

- The **browser captures the microphone** on your computer.
- PCM audio is sent over the authenticated WebSocket `/api/tinyasr-live` to the **DSH Host**.
- TinyASR recognition runs on the **server/Host**, and recognized text returns to the browser composer.

Therefore, remote dictation requires all of the following:

1. Open DSH through **HTTPS**. Browser microphone capture normally requires a secure context; plain HTTP on a remote address is not sufficient. localhost is treated differently by browsers.
2. Allow microphone access in both the browser and the client operating system. The microphone must exist on the **client**, not only on the server.
3. Configure the reverse proxy to forward **all DSH WebSocket upgrades**, including `/api/tinyasr-live`, with the `Upgrade` and `Connection` headers intact.
4. Preserve the browser-facing `Host`, apply DSH's required mount-prefix/cookie rules, and start DSH with the appropriate `--public-url` and `--trusted-host` values.
5. Ensure the DSH Host can download the selected language pack and has enough CPU/RAM for TinyASR.

See DSH's [public deployment guide](https://deepseek-harness.github.io/deepseek-harness/en/guide/public-deployments) for proxy, TLS, Host/Origin, and cookie requirements. If installation succeeds but dictation does not start, check the browser console/network panel for microphone permission errors or a failed `wss://.../api/tinyasr-live` connection.

## Network and privacy

- Microphone audio does not go to TinyASR's authors or to a third-party speech service.
- On DSH Desktop, audio is captured and recognized locally.
- On remote `dsh web`, **microphone PCM travels from your browser to your DSH server** for recognition. Use HTTPS and only connect to a DSH deployment you trust.
- The plugin does not intentionally write microphone audio to the DSH session log.
- Initial language-pack downloads use Hugging Face or HF-Mirror. No LLM post-correction is performed by this version.

## Build and test

Requirements: Node.js 22 or newer.

```sh
npm install
npm run build
npm test
```

The integration test uses the real `tr-az` pack when it is present in the default DSH cache. Set `TINYASR_PACK_CACHE_DIR` to use another cache; without the pack, that test reports `SKIP`.

## Verification status

Version 1.0.0 passed its automated tests and a clean-clone build/test of the published tag. Desktop microphone dictation and the service selector were exercised locally. **Installation and microphone/WebSocket behavior on a separate remote `dsh web` deployment have not been verified by the publisher.**

## Sources and licenses

- TinyASR: https://github.com/dkaraush/tinyasr
- Language models: https://huggingface.co/TelegramMessenger/TinyASR
- Derived provider/pack integration: https://github.com/rumoz/dsh-tinyasr-voice
- DSH: https://github.com/deepseek-ai/deepseek-harness

See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) and the bundled license files. This package is distributed under **GPL-3.0-or-later**.
