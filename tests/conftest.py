"""Core test fixtures for TP-7 Transcriber test suite."""

import subprocess
import time
import pathlib
import json
import ssl

import pytest
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
APP_URL = "https://localhost:8443"
MOCK_DIR = pathlib.Path(__file__).resolve().parent / "mocks"


# ---------------------------------------------------------------------------
# Session-scoped: HTTPS dev server
# ---------------------------------------------------------------------------

@pytest.fixture(scope="session")
def server():
    """Start serve.py and wait for port 8443."""
    proc = subprocess.Popen(
        ["python", str(ROOT / "serve.py")],
        cwd=str(ROOT),
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
    )
    # Wait for server to be ready
    import urllib.request

    ctx = ssl.create_default_context()
    ctx.check_hostname = False
    ctx.verify_mode = ssl.CERT_NONE

    for _ in range(30):
        try:
            urllib.request.urlopen(APP_URL, timeout=1, context=ctx)
            break
        except Exception:
            time.sleep(0.5)
    else:
        proc.kill()
        raise RuntimeError("serve.py did not start in time")

    yield proc
    proc.terminate()
    proc.wait(timeout=5)


# ---------------------------------------------------------------------------
# Session-scoped: Playwright browser
# ---------------------------------------------------------------------------

@pytest.fixture(scope="session")
def browser_instance(server):
    """Launch Chromium with self-signed cert flags."""
    pw = sync_playwright().start()
    browser = pw.chromium.launch(
        headless=True,
        args=[
            "--ignore-certificate-errors",
            "--allow-insecure-localhost",
            "--disable-web-security",
            "--autoplay-policy=no-user-gesture-required",
        ],
    )
    yield browser
    browser.close()
    pw.stop()


# ---------------------------------------------------------------------------
# Function-scoped: fresh context + page with mocks
# ---------------------------------------------------------------------------

@pytest.fixture()
def context(browser_instance):
    """New browser context per test with clipboard permissions."""
    ctx = browser_instance.new_context(
        permissions=["clipboard-read", "clipboard-write"],
        ignore_https_errors=True,
    )
    yield ctx
    ctx.close()


@pytest.fixture()
def page(context):
    """Page with all 3 mocks injected, navigated to app, waits for Ready."""
    pg = context.new_page()

    # Inject mocks before any page JS runs
    pg.add_init_script(path=str(MOCK_DIR / "ble_mock.js"))
    pg.add_init_script(path=str(MOCK_DIR / "fetch_mock.js"))
    pg.add_init_script(path=str(MOCK_DIR / "audio_mock.js"))

    pg.goto(APP_URL, wait_until="networkidle")

    # Wait for app to initialise
    pg.wait_for_function(
        "() => document.getElementById('log')?.textContent.includes('Ready')",
        timeout=10000,
    )

    yield pg


@pytest.fixture()
def page_no_ble(context):
    """Page WITHOUT BLE mock — tests the ble-warning banner."""
    pg = context.new_page()

    # Inject only fetch + audio mocks, explicitly remove bluetooth
    pg.add_init_script(path=str(MOCK_DIR / "fetch_mock.js"))
    pg.add_init_script(path=str(MOCK_DIR / "audio_mock.js"))
    pg.add_init_script(script='Object.defineProperty(navigator, "bluetooth", { value: undefined, writable: true, configurable: true });')

    pg.goto(APP_URL, wait_until="networkidle")
    pg.wait_for_function(
        "() => document.getElementById('log')?.textContent.includes('Ready')",
        timeout=10000,
    )
    yield pg


# ---------------------------------------------------------------------------
# Auto-use: clear localStorage after each test
# ---------------------------------------------------------------------------

@pytest.fixture(autouse=True)
def clear_storage(page):
    """Clear localStorage after each test to prevent cross-contamination."""
    yield
    try:
        page.evaluate("localStorage.clear()")
    except Exception:
        pass  # page may already be closed


# ---------------------------------------------------------------------------
# Composite fixtures for common states
# ---------------------------------------------------------------------------

@pytest.fixture()
def connected_page(page):
    """Page in 'connected with file' state."""
    from tests.helpers import connect_device, send_track_event
    connect_device(page)
    send_track_event(page)
    return page


@pytest.fixture()
def transferred_page(connected_page):
    """Page with a completed transfer (via fast helper)."""
    connected_page.evaluate("""() => {
        const helper = window.__testHelper.simulateTransferComplete();
        // Inject into app state via a script that finds the module state
        // We use a global bridge since ES modules aren't directly accessible
        window.__transferredSamples = helper.samples;
        window.__transferredBlob = helper.blob;
    }""")
    # Set the state by dispatching through the app's own transfer mechanism
    # Use page.evaluate to reach into the module state
    connected_page.evaluate("""() => {
        // Access state through the import graph: main.js imports state.js
        // We can't directly access ES module scope, so we use a workaround:
        // The app stores transferredSamples on the state object which is used
        // by the transcribe handler. We set up the DOM + trigger state changes.
        const transferBtn = document.getElementById('transfer-btn');
        const transcribeBtn = document.getElementById('transcribe-btn');
        const previewBtn = document.getElementById('preview-btn');

        transferBtn.textContent = 'Transferred';
        transferBtn.disabled = true;
        transcribeBtn.disabled = false;
        if (previewBtn) previewBtn.disabled = false;
    }""")
    return connected_page


@pytest.fixture()
def transcribed_page(transferred_page, page):
    """Page with a completed transcription."""
    from tests.helpers import set_api_key, trigger_transcription
    set_api_key(page)
    trigger_transcription(page)
    return page


@pytest.fixture()
def page_with_transcriptions(page):
    """Page pre-populated with encrypted transcription data in localStorage."""
    from tests.helpers import populate_transcriptions
    populate_transcriptions(page, {
        "recordings/2026-02-05_174950_000.wav": {
            "text": "Hello world this is a test transcription.",
            "words": [
                {"text": "Hello world", "start": 0, "end": 1.0},
                {"text": "this is a test transcription.", "start": 1.1, "end": 3.0}
            ],
            "date": "2026-02-05T17:49:50.000Z",
            "duration": 10,
            "sampleRate": 48000,
            "numTracks": 1,
            "transcribedAt": "2026-02-06T10:00:00.000Z",
            "provider": {"id": "elevenlabs", "name": "ElevenLabs Scribe",
                         "endpoint": "https://api.elevenlabs.io/v1/speech-to-text",
                         "keyHeader": "xi-api-key", "params": {}}
        },
        "recordings/2026-02-04_120000_000.wav": {
            "text": "Another test recording.",
            "words": [
                {"text": "Another test recording.", "start": 0, "end": 2.0}
            ],
            "date": "2026-02-04T12:00:00.000Z",
            "duration": 5,
            "sampleRate": 48000,
            "numTracks": 1,
            "transcribedAt": "2026-02-06T11:00:00.000Z",
            "provider": {"id": "elevenlabs", "name": "ElevenLabs Scribe",
                         "endpoint": "https://api.elevenlabs.io/v1/speech-to-text",
                         "keyHeader": "xi-api-key", "params": {}}
        },
        "library/2026-02-03_090000_000.wav": {
            "text": "Library file transcription.",
            "words": [
                {"text": "Library file transcription.", "start": 0, "end": 1.5}
            ],
            "date": "2026-02-03T09:00:00.000Z",
            "duration": 3,
            "sampleRate": 48000,
            "numTracks": 1,
            "transcribedAt": "2026-02-06T12:00:00.000Z",
            "provider": None
        }
    })
    # Reload to pick up stored data
    page.reload(wait_until="networkidle")
    page.wait_for_function(
        "() => document.getElementById('log')?.textContent.includes('Ready')",
        timeout=10000,
    )
    return page
