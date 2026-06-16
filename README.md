# TP-7 Transcriber

Web app for transferring audio from [Teenage Engineering TP-7](https://teenage.engineering/products/tp-7) and transcribing with any ASR provider.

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

### Add Your Own

Any OpenAI-compatible API works:
- Custom endpoint URL
- Custom auth headers
- Custom request parameters
- Local whisper servers (faster-whisper, whisper.cpp)

## Features

- **Bluetooth Transfer** - Connect via Web Bluetooth, transfer recordings
- **USB MIDI Transfer** - Connect a wired TP-7 via the Web MIDI API — same control, status, and audio transfer as Bluetooth
- **Mobile Playback** - Optional simultaneous playback on phone and TP-7 (low quality)
- **Playback Control** - Play/pause/seek synced with TP-7
- **Word Timestamps** - Click to seek, visual density on timeline
- **Transcription History** - Save, import, and export transcriptions

## Browser Support

| Browser | Support |
|---------|---------|
| Chrome/Edge/Brave (Desktop) | Bluetooth + USB MIDI |
| Chrome (Android) | Bluetooth |
| [Bluefy](https://apps.apple.com/us/app/bluefy-web-ble-browser/id1492822055) (iOS) | Bluetooth |
| Safari, Firefox | No Web Bluetooth/Web MIDI SysEx |

## Quick Start

1. Open app in supported browser
2. Pick transport (Bluetooth / USB MIDI) → **Connect** → select TP-7
3. **Transfer** → download audio
4. **Settings** → add API key
5. **Transcribe**

## Technical

**Communication**: TP-7 MIDI SysEx protocol over Web Bluetooth or Web MIDI (wired USB). Audio streams as raw 0x02/0x03 data packets over BLE, and as AUDIO_DATA (0x47) SysEx over USB MIDI.
Service UUID: `CC12911C-CE96-4100-9DB2-35B1B534D5CF`
Characteristic UUID: `36A339C2-991A-486A-ACFE-C840B39AE499`

**Audio**: TP-7 streams IMA/DVI ADPCM, decoded to 16-bit PCM WAV in browser

**Security**: API keys and transcriptions are stored locally in this browser. Use scoped API keys and avoid shared machines; browser storage is accessible to anyone with access to this browser profile.

## License

MIT
