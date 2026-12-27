# TP-7 Transcriber

Web app for transferring audio from [Teenage Engineering TP-7](https://teenage.engineering/products/tp-7) and transcribing with any ASR provider.

## Transfer

- Connect over Bluetooth or USB MIDI and wait for the active session. Disconnect before changing transport. The file list includes both saved transcripts and recordings seen in this session.
- Transfer downloads the first track of the selected take as a 16 kHz mono speech preview. Download it as WAV or transcribe it. A cancelled transfer resumes from the last complete second within the same file and session.
- See [protocol notes](docs/MIDI_SYSEX.md) for the stock 1.1.11 commands. Hardware validation is pending.

## The Problem

Official TP-7 app uses on-device Whisper (base/small models). Results are poor:
- Slow CPU inference
- High error rates
- No punctuation
- Limited languages

## The Solution

**Extensible transcription** - use any cloud ASR provider or self-hosted solution.

### Model Comparison

| Model | Parameters | Quant | WER* | Languages |
|-------|-----------|-------|------|-----------|
| [TP-7: ggml-base.en](https://huggingface.co/ggerganov/whisper.cpp) (Whisper) | 74M | full | ~10% | English |
| [TP-7: ggml-small](https://huggingface.co/ggerganov/whisper.cpp) (Whisper) | 244M | full | ~6% | 57 |
| OpenAI Whisper API | 1550M | — | ~3% | 57 |
| ElevenLabs Scribe v2 | — | — | <3% | 90+ |
| Groq Whisper large-v3-turbo | 809M | — | ~3% | 57 |

*WER = Word Error Rate on LibriSpeech test-clean (lower is better)

### Built-in Providers

- **ElevenLabs Scribe** - Best quality, audio event detection ([docs](https://elevenlabs.io/docs/api-reference/speech-to-text/convert))
- **OpenAI Whisper** - Reliable, widely used ([docs](https://platform.openai.com/docs/api-reference/audio/createTranscription))
- **Groq** - Fastest, free tier available ([docs](https://console.groq.com/docs/speech-text))
- **Local Whisper (whisper.cpp)** - Offline, no API key needed (localhost)

### Add Your Own

Any OpenAI-compatible API works:
- Custom endpoint URL
- Custom auth headers
- Custom request parameters

## Features

- **Bluetooth Transfer** - Connect via Web Bluetooth, transfer recordings
- **USB MIDI Transfer** - Connect a wired TP-7 via the Web MIDI API — same control, status, and audio transfer as Bluetooth
- **Mobile Playback** - Optional simultaneous playback on phone and TP-7 (low quality)
- **Playback Control** - Play/pause/seek synced with TP-7
- **Word Timestamps** - Click to seek, visual density on timeline
- **Transcription History** - Save, import, and export transcriptions

### Transcript history

New transcripts are saved in encrypted browser storage with the full recording path, recorder time, frame count, rate and track count. The app uses the recorder serial when available, otherwise the browser’s device or port ID when available. Two recordings with the same name can have separate transcripts. A result that arrives after you select another take is saved with the take that supplied the audio. Files with identical reported metadata on the same recorder cannot be distinguished by that metadata alone.

Older path-only transcripts remain available in the file browser when disconnected and in JSON exports. To link one, select its recording on the TP-7 and choose **Use for this take** on the earlier history row. That copies the transcript to the selected take and keeps the older entry. Exports and imports preserve both.

## Browser Support

| Browser | Support |
|---------|---------|
| Chrome/Edge/Brave (Desktop) | Bluetooth + USB MIDI |
| Chrome (Android) | Bluetooth |
| [Bluefy](https://apps.apple.com/us/app/bluefy-web-ble-browser/id1492822055) (iOS) | Bluetooth |
| Safari (iOS) + [beacio](https://apps.apple.com/tt/app/beacio/id6761301368) | Web Bluetooth via extension, untested with a TP-7 |
| Firefox | No Web Bluetooth; USB MIDI with SysEx supported (FF 108+, untested) |
| Safari without extensions, Chrome/Edge/Firefox on iOS | No Web Bluetooth or Web MIDI |

### Bluetooth on iPhone and iPad

- **[Bluefy](https://apps.apple.com/us/app/bluefy-web-ble-browser/id1492822055)** — open the transcriber in the Bluefy browser.
- **[beacio](https://apps.apple.com/tt/app/beacio/id6761301368)** — install the app, enable its Safari extension and allow access to the transcriber site. Open the HTTPS page in a regular Safari tab and reload it. [Setup guide](https://beacio.com/setup). This option still needs testing with a TP-7.

Choose **Bluetooth** and tap **Connect**. Both options use Bluetooth LE. USB requires [Web MIDI](https://caniuse.com/midi), which these options do not add.

## Quick Start

### Run Locally

Web Bluetooth and Web MIDI SysEx require HTTPS. See [docs/DEV.md](docs/DEV.md) for full details.

```bash
# Generate self-signed certs (one time)
openssl req -x509 -newkey rsa:4096 -keyout key.pem -out cert.pem -days 365 -nodes -subj '/CN=localhost'

# Start dev server
python3 serve.py
```

Open https://localhost:8443 (accept the certificate warning).

### Usage

1. Pick transport (Bluetooth / USB MIDI) → **Connect** → select TP-7
2. **Transfer** → download audio
3. **Settings** → add API key
4. **Transcribe**

## Technical

**Communication**: TP-7 MIDI SysEx protocol over Web Bluetooth or Web MIDI (wired USB). Audio streams as raw 0x02/0x03 data packets over BLE, and as AUDIO_DATA (0x47) SysEx over USB MIDI.
Service UUID: `CC12911C-CE96-4100-9DB2-35B1B534D5CF`
Characteristic UUID: `36A339C2-991A-486A-ACFE-C840B39AE499`

**Audio**: TP-7 streams IMA/DVI ADPCM, decoded to 16-bit PCM WAV in browser

**Security**: API keys and transcriptions are stored locally in this browser. Use scoped API keys and avoid shared machines; browser storage is accessible to anyone with access to this browser profile.

## Related

[TP7-MIDI](https://github.com/lucidyan/tp7-midi) is a companion web app for controlling the TP-7 over MIDI and Bluetooth: playback, recording, cue points and loops. [Open the live app](https://lucidyan.github.io/tp7-midi).

## License

MIT
