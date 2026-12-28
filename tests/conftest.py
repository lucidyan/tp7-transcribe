"""Core test fixtures for TP-7 Transcriber test suite."""

import os
import subprocess
import time
import pathlib
import json
import ssl

import pytest
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
PORT = int(os.environ.get("PORT", "8443"))
APP_URL = f"https://localhost:{PORT}"
MOCK_DIR = pathlib.Path(__file__).resolve().parent / "mocks"


# ---------------------------------------------------------------------------
# Marker registration + auto-skip for real-device tests
# ---------------------------------------------------------------------------

def pytest_configure(config):
    config.addinivalue_line("markers", "real_device: requires physical TP-7 via BLE")
    config.addinivalue_line("markers", "live_api: requires internet access to provider APIs")


def pytest_collection_modifyitems(config, items):
    if not os.environ.get("TP7_REAL"):
        skip_real = pytest.mark.skip(reason="TP7_REAL not set")
        for item in items:
            if "real_device" in item.keywords:
                item.add_marker(skip_real)


# ---------------------------------------------------------------------------
# Session-scoped: HTTPS dev server
# ---------------------------------------------------------------------------

@pytest.fixture(scope="session")
def server():
    """Start serve.py and wait for the chosen port."""
    # Fail fast if something else already listens on that port — otherwise the
    # readiness loop below would mistake a foreign process for our serve.py
    # and the whole suite would silently run against the wrong server.
    import socket
    probe = socket.socket()
    probe.settimeout(1)
    try:
        if probe.connect_ex(("localhost", PORT)) == 0:
            raise RuntimeError(
                f"Port {PORT} is already in use — stop the process listening on it "
                "(e.g. a manually started serve.py) before running the tests"
            )
    finally:
        probe.close()

    # DEVNULL, not PIPE: serve.py logs every request to stderr, and nothing here
    # drains the pipe. At ~64KB (~43 tests' worth of requests) the pipe buffer
    # fills, the server blocks on write, and the whole suite wedges on page.goto.
    proc = subprocess.Popen(
        ["python", str(ROOT / "serve.py")],
        cwd=str(ROOT),
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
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
def _playwright(server):
    """Shared Playwright instance for all browser fixtures."""
    pw = sync_playwright().start()
    yield pw
    pw.stop()


@pytest.fixture(scope="session")
def browser_instance(_playwright):
    """Launch Chromium with self-signed cert flags."""
    browser = _playwright.chromium.launch(
        executable_path=os.environ.get("TP7_CHROMIUM"),
        headless=not bool(os.environ.get("TP7_HEADED")),
        args=[
            "--ignore-certificate-errors",
            "--allow-insecure-localhost",
            "--autoplay-policy=no-user-gesture-required",
            # Lets a full Chrome build reach the real GPU when headless (live in-browser speech tests).
            "--enable-unsafe-webgpu",
        ],
    )
    yield browser
    browser.close()


# Most tests exercise the cloud path, so they start as a user who already chose ElevenLabs.
# The app's own default (the in-browser model) is checked by test_default_provider_runs_in_the_browser.
CLOUD_USER = ("if (!sessionStorage.getItem('tp7-test-app-default') && localStorage.getItem('provider') === null) "
              "localStorage.setItem('provider', 'elevenlabs');")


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
    """Page with device/network/audio mocks injected, navigated to app."""
    pg = context.new_page()

    problems = []
    pg.on("pageerror", lambda exc: problems.append(str(exc)))
    pg.on("requestfailed", lambda req: problems.append((req.url, req.failure)))
    # Inject mocks before any page JS runs
    pg.add_init_script(path=str(MOCK_DIR / "ble_mock.js"))
    pg.add_init_script(path=str(MOCK_DIR / "midi_mock.js"))
    pg.add_init_script(path=str(MOCK_DIR / "fetch_mock.js"))
    pg.add_init_script(script=CLOUD_USER)
    pg.add_init_script(path=str(MOCK_DIR / "audio_mock.js"))

    pg.goto(APP_URL, wait_until="networkidle")

    # Include failed module URLs and exceptions in setup failures.
    try:
        pg.wait_for_function(
            "() => document.getElementById('log')?.textContent.includes('Ready')",
            timeout=10000,
        )
    except Exception as exc:
        raise AssertionError(f"App did not initialize. Browser errors {problems}") from exc

    yield pg


@pytest.fixture()
def page_no_ble(context):
    """Page WITHOUT Bluetooth but with USB MIDI available."""
    pg = context.new_page()

    # Inject MIDI + fetch + audio mocks, explicitly remove bluetooth
    pg.add_init_script(path=str(MOCK_DIR / "midi_mock.js"))
    pg.add_init_script(path=str(MOCK_DIR / "fetch_mock.js"))
    pg.add_init_script(script=CLOUD_USER)
    pg.add_init_script(path=str(MOCK_DIR / "audio_mock.js"))
    pg.add_init_script(script='Object.defineProperty(navigator, "bluetooth", { value: undefined, writable: true, configurable: true });')

    pg.goto(APP_URL, wait_until="networkidle")
    pg.wait_for_function(
        "() => document.getElementById('log')?.textContent.includes('Ready')",
        timeout=10000,
    )
    yield pg


@pytest.fixture()
def page_no_midi(context):
    """Page WITHOUT Web MIDI but with Bluetooth available."""
    pg = context.new_page()

    pg.add_init_script(path=str(MOCK_DIR / "ble_mock.js"))
    pg.add_init_script(path=str(MOCK_DIR / "fetch_mock.js"))
    pg.add_init_script(script=CLOUD_USER)
    pg.add_init_script(path=str(MOCK_DIR / "audio_mock.js"))
    pg.add_init_script(script='Object.defineProperty(navigator, "requestMIDIAccess", { value: undefined, writable: true, configurable: true });')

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
def clear_storage(request):
    """Clear localStorage after each test to prevent cross-contamination."""
    yield
    # Find whichever page fixture was used in this test
    for name in ("real_page", "page"):
        pg = request.fixturenames and request.node.funcargs.get(name)
        if pg:
            try:
                pg.evaluate("localStorage.clear()")
            except Exception:
                pass
            break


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


# ===========================================================================
# Real-device fixtures (only instantiated when TP7_REAL=1)
# ===========================================================================

@pytest.fixture(scope="session")
def is_real_mode():
    """True when TP7_REAL env var is set."""
    return bool(os.environ.get("TP7_REAL"))


REAL_PROFILE_DIR = str(ROOT / ".private" / ".chromium-profile-real")


@pytest.fixture(scope="session")
def real_browser_context(_playwright, is_real_mode):
    """Persistent-profile Chromium with WebBluetooth enabled.

    Uses launch_persistent_context so BLE pairing bonds are cached across runs.
    Session-scoped, only created when TP7_REAL=1.
    """
    if not is_real_mode:
        pytest.skip("TP7_REAL not set")

    headless = bool(os.environ.get("TP7_HEADLESS"))

    ctx = _playwright.chromium.launch_persistent_context(
        REAL_PROFILE_DIR,
        headless=headless,
        args=[
            "--ignore-certificate-errors",
            "--allow-insecure-localhost",
            "--disable-web-security",
            "--autoplay-policy=no-user-gesture-required",
            "--enable-features=WebBluetooth",
        ],
        permissions=["clipboard-read", "clipboard-write"],
        ignore_https_errors=True,
    )
    yield ctx
    ctx.close()


@pytest.fixture(scope="session")
def real_page(real_browser_context):
    """Session-scoped page with fetch+audio mocks, navigated to app."""
    pg = real_browser_context.new_page()

    # Inject fetch + audio mocks only (real BLE)
    pg.add_init_script(path=str(MOCK_DIR / "fetch_mock.js"))
    pg.add_init_script(script=CLOUD_USER)
    pg.add_init_script(path=str(MOCK_DIR / "audio_mock.js"))

    pg.goto(APP_URL, wait_until="networkidle")
    pg.wait_for_function(
        "() => document.getElementById('log')?.textContent.includes('Ready')",
        timeout=15000,
    )

    yield pg


@pytest.fixture(scope="session")
def real_connected_page(real_browser_context, real_page):
    """Session-scoped page connected to TP-7 via CDP auto-select.

    Creates a fresh CDP session per connection attempt to avoid stale sessions.
    One BLE connection shared across all tests.
    """
    import sys
    from tests.helpers import connect_device_real, wait_for_track_event

    wait_secs = int(os.environ.get("TP7_WAIT", "10"))
    print("\n" + "=" * 60, file=sys.stderr, flush=True)
    print(f"  Enable Bluetooth on your TP-7 ({wait_secs}s countdown)...", file=sys.stderr, flush=True)
    print("=" * 60, file=sys.stderr, flush=True)
    for remaining in range(wait_secs, 0, -1):
        print(f"  {remaining}s...", file=sys.stderr, end="\r", flush=True)
        time.sleep(1)
    print("  Connecting now!                ", file=sys.stderr, flush=True)

    cdp = connect_device_real(real_browser_context, real_page)
    wait_for_track_event(real_page)

    yield real_page

    try:
        cdp.detach()
    except Exception:
        pass
