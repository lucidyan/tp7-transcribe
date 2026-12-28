# TP-7 Transcriber

A web app that pulls recordings off a [Teenage Engineering TP-7](https://teenage.engineering/products/tp-7) over Bluetooth or USB and turns them into text, in the browser. Nothing to install.

**Live app:** https://lucidyan.github.io/tp7-transcribe

**Companion app:** [TP7-MIDI](https://github.com/lucidyan/tp7-midi) controls the recorder (playback, recording, cue points, loops): https://lucidyan.github.io/tp7-midi

The TP-7's own app transcribes with small on-device Whisper models: slow, error-prone, few languages. This app sends the same recording to the engine you choose: Whisper running in your browser, a server of your own, or a cloud API.

It is a beta. The transfer protocol follows stock OS 1.1.11 and is covered by tests against a simulated recorder; testing on real hardware is still limited. See [known issues](docs/BUGS.md).

## What it does

- **Transfer over Bluetooth or USB MIDI.** One button downloads the first track of the selected take as a 16 kHz mono speech preview. A cancelled transfer resumes where it stopped. The preview can be saved as WAV.
- **Transcribe with the engine you choose.** The default runs Whisper inside the page: no key, no upload. Cloud APIs and local servers are one menu away.
- **Speakers, word times, 99 languages.** The in-browser engine skips silence, times every word and labels who is speaking; its Whisper models cover 99 languages (turbo adds Cantonese). Cloud providers return what their API offers.
- **Click a word to move the tape there.** Play, pause and seek stay in step with the recorder; audio can play on the TP-7, in the browser, or both.
- **Transcribe All** works through every recording the app has seen in this session.
- **Copy as text, SRT or JSON.** Transcripts are kept in the browser, per take, and can be exported and imported.

## Usage

1. Pick **Bluetooth** or **USB MIDI**, press **Connect** and choose the TP-7.
2. Select a recording and press **Transfer**.
3. Press **Transcribe**. The first run of the in-browser engine downloads its model once (see the table below for sizes).
4. For another engine, open **Settings**, pick a provider and paste its API key.

Disconnect before switching between Bluetooth and USB.

## Transcription engines

| Engine | Needs | Notes |
|---|---|---|
| **In browser · Whisper** (default) | a browser with WebGPU for good speed | Picks the model for the device, or choose turbo, small or base yourself. Word times and speakers. |
| **Local Whisper (whisper.cpp)** | `whisper-server` on localhost | Offline, no key. |
| **Local Speaches** | a [Speaches](https://speaches.ai) server on localhost | Offline, no key. OpenAI-compatible, so vLLM works at the same URL. |
| **ElevenLabs Scribe** | API key | Punctuation, audio events, 90+ languages. |
| **OpenAI Whisper**, **Groq Whisper**, **Mistral Voxtral** | API key | One upload, text with segment times. |
| **Deepgram Nova**, **AssemblyAI**, **Gladia**, **Speechmatics** | API key | Word times. The last three run as a job the app waits for. |
| **OpenRouter** | API key | One key for many speech models; requests time out after 60 s. |
| **Add Your Own** | endpoint URL | Any OpenAI-compatible transcription API: custom URL, auth header and request parameters. |

With `"language": "auto"` the in-browser engine detects one language per recording; set the language for recordings that mix two.

### Where to run the in-browser model

Measured with three minutes of speech, speakers included.

| Device | Verdict | What to expect |
|---|---|---|
| Mac with Apple silicon, Chrome/Edge/Brave | **Yes** | Whisper turbo on the GPU. An M-series Mac in Brave: 30 s of audio in about 4 s once the model is loaded. About 740 MB download. |
| iPhone and iPad, Safari with WebGPU and JSPI | **With reservations** | Whisper turbo on the GPU, about as fast as the recording plays (iPhone 17 Pro Max: 3 min in about 2.5 min). About 570 MB download; the phone gets warm. Older iPhones and iPads are untested and may run out of the 2 GB of memory Safari gives a tab. |
| Android phone | **Not recommended** | Whisper small, more mistakes, and slow (Pixel 7 Pro: 3 min in about 5 min; Whisper turbo three times the length of the recording). Use a cloud provider or a computer instead. |
| Computer without WebGPU | Slow | Whisper small on the processor. |

The page keeps the screen on while it works; a phone that goes to sleep freezes it.

## Browser Support

| Browser | Support |
|---------|---------|
| Chrome/Edge/Brave (Desktop) | Bluetooth + USB MIDI |
| Chrome (Android) | Bluetooth |
| [Bluefy](https://apps.apple.com/us/app/bluefy-web-ble-browser/id1492822055) (iOS) | Bluetooth |
| Safari (iOS) + [beacio](https://apps.apple.com/tt/app/beacio/id6761301368) | Bluetooth via the Safari extension |
| Firefox | No Web Bluetooth; USB MIDI with SysEx supported (FF 108+, untested) |
| Safari without extensions, Chrome/Edge/Firefox on iOS | No Web Bluetooth or Web MIDI |

### Bluetooth on iPhone and iPad

- **[Bluefy](https://apps.apple.com/us/app/bluefy-web-ble-browser/id1492822055)** — open the transcriber in the Bluefy browser.
- **[beacio](https://apps.apple.com/tt/app/beacio/id6761301368)** — install the app, enable its Safari extension and allow access to the transcriber site. Open the HTTPS page in a regular Safari tab and reload it. [Setup guide](https://beacio.com/setup).

Choose **Bluetooth** and tap **Connect**. Both options use Bluetooth LE. USB requires [Web MIDI](https://caniuse.com/midi), which these options do not add.

## Transcript history

Transcripts are saved in encrypted browser storage together with the recording's path, recorder time, length, rate and track count, and the recorder's serial when it is available. Two recordings with the same name keep separate transcripts. A result that arrives after you select another take is saved with the take that supplied the audio.

Transcripts saved by older versions, by path only, stay available in the file list and in exports. To attach one to a take, select the recording on the TP-7 and choose **Use for this take** on the older row.

## Run locally

Web Bluetooth and Web MIDI need HTTPS. Details are in [docs/DEV.md](docs/DEV.md).

```bash
openssl req -x509 -newkey rsa:4096 -keyout key.pem -out cert.pem -days 365 -nodes -subj '/CN=localhost'
```

```bash
python3 serve.py
```

Open https://localhost:8443 and accept the certificate warning.

The dev server sends the two cross-origin isolation headers that let the in-browser engine use several processor threads. A static host that cannot send them, such as GitHub Pages, still works: the GPU path is unaffected and the processor path is slower.

Tests: `bash tests/unit/run.sh` for the unit tests, `pytest tests` for the browser tests (Playwright). Tests that need a real TP-7, a live API key or a downloaded model are opt-in.

## Technical

**Protocol.** TP-7 MIDI SysEx over Web Bluetooth or Web MIDI, stock OS 1.1.11 commands only. See [docs/MIDI_SYSEX.md](docs/MIDI_SYSEX.md) if you want to build your own client.
Service UUID: `CC12911C-CE96-4100-9DB2-35B1B534D5CF`
Characteristic UUID: `36A339C2-991A-486A-ACFE-C840B39AE499`

**Audio.** The recorder streams IMA/DVI ADPCM at 16 kHz mono, decoded to 16-bit PCM WAV in the browser.

**Privacy.** API keys and transcripts stay in this browser's storage. With the in-browser engine the audio never leaves the device; with a cloud provider it goes to that provider only. Use scoped API keys and avoid shared machines.

## Related

[TP7-MIDI](https://github.com/lucidyan/tp7-midi) is the companion web app for controlling the TP-7 over MIDI and Bluetooth: playback, recording, cue points and loops. [Open the live app](https://lucidyan.github.io/tp7-midi).

Not affiliated with Teenage Engineering.

## License

MIT

## Third-party models and libraries

The in-browser provider downloads these models from Hugging Face on first use, each pinned to a fixed revision, and runs them with the libraries below. They keep their own licenses:

| What | Used for | License |
|---|---|---|
| [Whisper](https://github.com/openai/whisper) by OpenAI, as ONNX files from [onnx-community](https://huggingface.co/onnx-community) (`whisper-large-v3-turbo_timestamped`, `whisper-small_timestamped`, `whisper-base_timestamped`) | speech to text with word times | MIT |
| The same Whisper large-v3-turbo repacked for Safari on iPhone and iPad, [Ilba/whisper-large-v3-turbo_timestamped-webgpu-ios](https://huggingface.co/Ilba/whisper-large-v3-turbo_timestamped-webgpu-ios) | speech to text on iPhone and iPad | MIT |
| [Silero VAD](https://github.com/snakers4/silero-vad) by the Silero Team, as [onnx-community/silero-vad](https://huggingface.co/onnx-community/silero-vad) | finding where speech is | MIT |
| [pyannote segmentation 3.0](https://huggingface.co/pyannote/segmentation-3.0) by Hervé Bredin, as [onnx-community/pyannote-segmentation-3.0](https://huggingface.co/onnx-community/pyannote-segmentation-3.0) | speaker turns | MIT |
| [WeSpeaker ResNet34-LM](https://huggingface.co/pyannote/wespeaker-voxceleb-resnet34-LM) by the WeSpeaker authors, as [onnx-community/wespeaker-voxceleb-resnet34-LM](https://huggingface.co/onnx-community/wespeaker-voxceleb-resnet34-LM) | telling speakers apart | CC BY 4.0 |
| [Transformers.js](https://github.com/huggingface/transformers.js) by Hugging Face (in `vendor/transformers/`) | running the models | Apache 2.0 |
| [ONNX Runtime Web](https://github.com/microsoft/onnxruntime) by Microsoft (in `vendor/transformers/`) | running the models | MIT |
