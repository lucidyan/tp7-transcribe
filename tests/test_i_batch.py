"""Cluster I: Batch Transcribe (11 tests)."""

import pytest
from tests.helpers import (
    wait_for_log, get_log_text, is_disabled, get_element_text,
    connect_device, send_track_event, set_api_key,
)


@pytest.fixture()
def batch_page(page):
    """Page connected with 3 seen but untranscribed files."""
    connect_device(page)
    set_api_key(page)

    # Register 3 seen files (they appear in seenFiles Map via TRACK_EVENTs)
    for name in [
        "2026-02-05_174950_000.wav",
        "2026-02-04_120000_000.wav",
        "2026-02-03_090000_000.wav",
    ]:
        send_track_event(page, folder="recordings", filename=name)
        page.wait_for_timeout(300)

    return page


def test_batch_no_connection(page):
    page.evaluate("document.getElementById('transcribe-all-btn').disabled = false")
    page.click("#transcribe-all-btn")
    page.wait_for_timeout(500)
    log = get_log_text(page)
    assert "Connect to TP-7 first" in log


def test_batch_no_untranscribed(page):
    connect_device(page)
    # No files have been seen
    page.click("#transcribe-all-btn")
    page.wait_for_timeout(500)
    log = get_log_text(page)
    assert "No untranscribed files" in log


def test_batch_processes_files(batch_page):
    batch_page.click("#transcribe-all-btn")
    wait_for_log(batch_page, "Batch complete", timeout=60000)
    log = get_log_text(batch_page)
    assert "Batch:" in log
    assert "Batch complete" in log


def test_batch_progress_counter(batch_page):
    batch_page.click("#transcribe-all-btn")
    # Wait a moment to observe progress
    batch_page.wait_for_timeout(1000)
    text = get_element_text(batch_page, "#transcribe-all-btn")
    assert "Stop" in text
    # Wait for completion
    wait_for_log(batch_page, "Batch complete", timeout=60000)


def test_batch_stop_button(batch_page):
    batch_page.click("#transcribe-all-btn")
    batch_page.wait_for_timeout(500)
    text = get_element_text(batch_page, "#transcribe-all-btn")
    assert "Stop" in text
    wait_for_log(batch_page, "Batch complete", timeout=60000)


def test_batch_stop_mid(batch_page):
    batch_page.click("#transcribe-all-btn")
    batch_page.wait_for_timeout(500)
    batch_page.click("#transcribe-all-btn")  # Click Stop
    wait_for_log(batch_page, "Batch stopped", timeout=30000)
    log = get_log_text(batch_page)
    assert "Batch stopped" in log


def test_batch_button_restored(batch_page):
    batch_page.click("#transcribe-all-btn")
    wait_for_log(batch_page, "Batch complete", timeout=60000)
    text = get_element_text(batch_page, "#transcribe-all-btn")
    assert "Transcribe All" in text


def test_batch_error_continues(batch_page):
    """If one file fails, batch continues to next (final message is 'Batch finished')."""
    batch_page.evaluate("""() => {
        let callCount = 0;
        const origFetch = window.fetch;
        window.fetch = async (url, opts) => {
            if (typeof url === 'string' && !url.includes('localhost')) {
                callCount++;
                if (callCount === 2) {
                    return new Response('Error', {status: 500});
                }
            }
            return origFetch(url, opts);
        };
    }""")

    batch_page.click("#transcribe-all-btn")
    wait_for_log(batch_page, "Batch finished", timeout=60000)
    log = get_log_text(batch_page)
    assert "Batch finished" in log
    assert "ok" in log and "failed" in log


def test_batch_disconnect_stops(batch_page):
    """Disconnecting during batch stops it — 'Device disconnected' logged, button restored."""
    batch_page.evaluate("window.__fetchMock.setDelay(2000)")
    # Prevent auto-reconnect so the characteristic stays null
    batch_page.evaluate("window.__bleMock.reconnectFailCount = 10")
    batch_page.click("#transcribe-all-btn")
    batch_page.wait_for_timeout(500)

    batch_page.evaluate("window.__bleMock.triggerDisconnect()")
    # Wait for the batch to notice the disconnect and finish
    wait_for_log(batch_page, "Device disconnected", timeout=15000)
    batch_page.wait_for_timeout(2000)
    log = get_log_text(batch_page)
    assert "Device disconnected" in log
    btn_text = get_element_text(batch_page, "#transcribe-all-btn")
    assert "Transcribe All" in btn_text


def test_batch_saves_each(batch_page):
    """Each transcribed file is saved to storage."""
    batch_page.click("#transcribe-all-btn")
    wait_for_log(batch_page, "Batch complete", timeout=60000)

    enc = batch_page.evaluate("localStorage.getItem('tp7_transcriptions_enc')")
    assert enc is not None


def test_batch_refreshes_browser(batch_page):
    """Browser file list updates after batch."""
    batch_page.click("#transcribe-all-btn")
    wait_for_log(batch_page, "Batch complete", timeout=60000)
    batch_page.wait_for_timeout(500)

    count = batch_page.evaluate(
        "document.querySelectorAll('#file-list .file-item').length"
    )
    assert count >= 1
