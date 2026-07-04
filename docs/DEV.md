# TP-7 Transcriber

Web app for transferring audio from Teenage Engineering TP-7 via Bluetooth or USB MIDI and transcribing with ASR providers.

## Development Server

Web Bluetooth and Web MIDI SysEx require HTTPS.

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

## Testing

### Unit Tests (Node.js)

Pure library layer tests, no browser needed. Requires Node 18+.

```bash
bash tests/unit/run.sh
```

### Integration Tests (Playwright)

Browser-based tests using pytest + Playwright against the dev server.

```bash
pip install -r tests/requirements.txt
playwright install chromium
pytest tests/
```

Real-device tests (require a physical TP-7 connected via BLE) are skipped by default. Enable with:

```bash
TP7_REAL=1 pytest tests/ -m real_device
```

## Protocol

See [MIDI_SYSEX.md](MIDI_SYSEX.md) for the TP-7 SysEx protocol used over Bluetooth and USB MIDI.
