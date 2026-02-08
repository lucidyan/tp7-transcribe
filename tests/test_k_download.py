"""Cluster K: WAV Download (5 tests)."""

import pytest
from tests.helpers import (
    wait_for_log, get_log_text, connect_device, send_track_event, set_api_key,
    wait_for_transcribe_complete,
)


@pytest.fixture()
def download_page(page):
    """Page with transfer complete and transcription done."""
    connect_device(page)
    send_track_event(page, filename="2026-02-05_174950_000.wav")
    page.click("#transfer-btn")
    wait_for_log(page, "Transfer complete", timeout=15000)
    set_api_key(page)
    page.click("#transcribe-btn")
    wait_for_transcribe_complete(page)
    return page


def test_download_after_transfer(download_page):
    """Download triggers, filename has no double .wav."""
    with download_page.expect_download() as download_info:
        download_page.click("#download-btn")
    download = download_info.value
    name = download.suggested_filename
    assert name.endswith(".wav")
    assert not name.endswith(".wav.wav")


def test_download_filename(download_page):
    """Filename strips folder prefix."""
    with download_page.expect_download() as download_info:
        download_page.click("#download-btn")
    download = download_info.value
    name = download.suggested_filename
    assert "2026-02-05_174950_000" in name
    assert "recordings/" not in name


def test_download_without_transfer(page):
    """Download does nothing without transfer (button in hidden section)."""
    connect_device(page)
    send_track_event(page)
    # The download button is inside the hidden result-section
    # Clicking via JS to bypass visibility check
    downloads = []
    page.on("download", lambda d: downloads.append(d))
    page.evaluate("document.getElementById('download-btn').click()")
    page.wait_for_timeout(500)
    assert len(downloads) == 0


def test_fallback_filename(download_page):
    """Download works with a normal filename."""
    with download_page.expect_download() as download_info:
        download_page.click("#download-btn")
    download = download_info.value
    assert download.suggested_filename.endswith(".wav")


def test_wav_has_content(download_page):
    """Downloaded WAV has RIFF header and meaningful size."""
    with download_page.expect_download() as download_info:
        download_page.click("#download-btn")
    download = download_info.value
    path = download.path()

    with open(path, "rb") as f:
        header = f.read(4)
        f.seek(0, 2)
        size = f.tell()

    assert header == b"RIFF"
    assert size > 44  # WAV header is 44 bytes, need audio data too
