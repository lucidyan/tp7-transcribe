"""Cluster T: LIVE local-whisper E2E — the app in a real browser against a real
whisper server. No fetch mocking of the endpoint: the request leaves the page,
hits whisper.cpp, and the real verbose_json (segments + nested words) renders.

Opt-in (needs a running server and a speech wav):

    TP7_LIVE_WHISPER=1 TP7_LIVE_WHISPER_WAV=/path/to/speech.wav \
        pytest tests/test_t_live_local_whisper.py

Server: whisper-server -m ggml-large-v3-turbo.bin --host 127.0.0.1 --port 8080 --split-on-word
"""

import base64
import os
import pathlib

import pytest
from tests.helpers import (
    connect_device, send_track_event, wait_for_log, wait_for_transcribe_complete,
)

pytestmark = pytest.mark.skipif(
    not os.environ.get("TP7_LIVE_WHISPER"),
    reason="TP7_LIVE_WHISPER not set (needs live whisper-server on :8080)",
)

WAV = os.environ.get("TP7_LIVE_WHISPER_WAV", "")


def _inject_wav(page, wav_path):
    """Put a real wav into state.lastWavBlob, as if a transfer just finished."""
    b64 = base64.b64encode(pathlib.Path(wav_path).read_bytes()).decode()
    page.evaluate("""(b64) => {
        const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
        return import('./js/state.js').then(({state}) => {
            state.lastWavBlob = new Blob([bytes], {type: 'audio/wav'});
        });
    }""", b64)


def _use_local_provider(page, params):
    page.evaluate("""() => {
        const b = document.getElementById('settingsBlock');
        if (b.classList.contains('collapsed')) document.getElementById('settingsToggle').click();
    }""")
    page.select_option("#provider", "local")
    page.wait_for_function(
        "() => document.getElementById('endpoint').value.includes('localhost:8080')",
        timeout=3000,
    )
    page.fill("#paramsJson", params)
    page.dispatch_event("#paramsJson", "change")


@pytest.fixture()
def live_page(page):
    assert WAV and pathlib.Path(WAV).is_file(), "TP7_LIVE_WHISPER_WAV must point to a speech wav"
    connect_device(page)
    send_track_event(page)
    # Mock transfer enables the buttons; then swap in the real speech wav so the
    # live server transcribes actual audio.
    page.click("#transfer-btn")
    wait_for_log(page, "Transfer complete", timeout=15000)
    _inject_wav(page, WAV)
    _use_local_provider(page, '{"response_format": "verbose_json", "language": "ru", "temperature": 0}')
    return page


def test_live_whisper_russian_words(live_page):
    live_page.click("#transcribe-btn")
    # Real inference: give the server up to 90s
    wait_for_transcribe_complete(live_page, timeout=90000)

    text = live_page.text_content("#transcription")
    assert any("а" <= ch.lower() <= "я" for ch in text), f"expected Russian text, got: {text[:120]!r}"

    # Segment spans are clickable seek targets with real timestamps
    starts = live_page.evaluate(
        "() => [...document.querySelectorAll('#transcription .word')].map(w => parseFloat(w.dataset.start))"
    )
    assert starts and all(s >= 0 for s in starts)
    assert starts == sorted(starts)

    # Nested word timestamps were flattened and reported
    log = live_page.text_content("#log")
    assert "words" in log


def test_live_whisper_saved_to_storage(live_page):
    live_page.click("#transcribe-btn")
    wait_for_transcribe_complete(live_page, timeout=90000)
    enc = live_page.evaluate("localStorage.getItem('tp7_transcriptions_enc')")
    assert enc, "transcription was not persisted"
