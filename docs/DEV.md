# TP-7 Transcriber

Web app for transferring audio from Teenage Engineering TP-7 via BLE and transcribing with OpenAI Whisper.

## Development Server

BLE Web API requires HTTPS.

### Setup (one time)

```bash
# Generate SSL certs
openssl req -x509 -newkey rsa:4096 -keyout key.pem -out cert.pem -days 365 -nodes -subj '/CN=localhost'

# Create venv
python3 -m venv .venv
```

### Run Server

```bash
source .venv/bin/activate
python3 serve.py
```

### Access

https://localhost:8443 (accept self-signed cert warning)

## Protocol

See [TP7_MIDI_PROTOCOL.md](TP7_MIDI_PROTOCOL.md) for BLE MIDI protocol specification.
