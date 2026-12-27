"""Cluster D: Transfer & Audio Preview (12 tests)."""

import pytest
from tests.helpers import (
    wait_for_log, get_log_text, is_disabled, has_class,
    get_element_text, connect_device, send_track_event,
)


@pytest.fixture()
def ready_page(page):
    """Page connected with a track loaded."""
    connect_device(page)
    send_track_event(page)
    return page


def test_transfer_starts(ready_page):
    ready_page.evaluate("__bleMock.customTransferData = []")
    ready_page.click("#transfer-btn")
    ready_page.wait_for_function("() => __bleMock.allWrites.some(w => w[3 + 10] === 0x46)")
    text = get_element_text(ready_page, "#transfer-btn")
    assert "Transfer" in text or "KB" in text or "%" in text
    assert is_disabled(ready_page, "#transfer-btn")


def test_transfer_freezes_controls(ready_page):
    ready_page.evaluate("__bleMock.customTransferData = []")
    ready_page.click("#transfer-btn")
    ready_page.wait_for_function("() => __bleMock.allWrites.some(w => w[3 + 10] === 0x46)")

    assert is_disabled(ready_page, "#tp7-play-btn")
    assert is_disabled(ready_page, "#tp7-stop-btn")
    assert is_disabled(ready_page, "#tp7-seek")
    assert is_disabled(ready_page, "#transcribe-btn")


def test_transfer_complete_enables_transcribe(ready_page):
    ready_page.click("#transfer-btn")
    wait_for_log(ready_page, "Transfer complete", timeout=15000)
    assert not is_disabled(ready_page, "#transcribe-btn")


def test_transfer_shows_transferred(ready_page):
    ready_page.click("#transfer-btn")
    wait_for_log(ready_page, "Transfer complete", timeout=15000)
    text = get_element_text(ready_page, "#transfer-btn")
    assert "Transferred" in text


def test_transfer_enables_preview(ready_page):
    ready_page.click("#transfer-btn")
    wait_for_log(ready_page, "Transfer complete", timeout=15000)
    assert not is_disabled(ready_page, "#preview-btn")


def test_transfer_unfreezes_controls(ready_page):
    ready_page.click("#transfer-btn")
    wait_for_log(ready_page, "Transfer complete", timeout=15000)

    assert not is_disabled(ready_page, "#tp7-play-btn")
    assert not is_disabled(ready_page, "#tp7-stop-btn")
    assert not is_disabled(ready_page, "#tp7-seek")


def test_transfer_progress_display(ready_page):
    """Transfer button shows KB progress at some point."""
    ready_page.click("#transfer-btn")
    wait_for_log(ready_page, "Transfer complete", timeout=15000)
    log = get_log_text(ready_page)
    assert "KB" in log


def test_transfer_without_connection(page):
    """Transfer disabled when not connected."""
    assert is_disabled(page, "#transfer-btn")


def test_transfer_log_messages(ready_page):
    ready_page.click("#transfer-btn")
    wait_for_log(ready_page, "Transfer complete", timeout=15000)
    log = get_log_text(ready_page)
    assert "Transfer complete" in log
    assert "Decoded:" in log


def test_preview_toggle_on(ready_page):
    ready_page.click("#transfer-btn")
    wait_for_log(ready_page, "Transfer complete", timeout=15000)

    ready_page.click("#preview-btn")
    ready_page.wait_for_timeout(200)
    text = get_element_text(ready_page, "#preview-btn")
    assert "🔊" in text
    assert has_class(ready_page, "#preview-btn", "on")


def test_preview_toggle_off(ready_page):
    ready_page.click("#transfer-btn")
    wait_for_log(ready_page, "Transfer complete", timeout=15000)

    ready_page.click("#preview-btn")
    ready_page.wait_for_timeout(200)
    ready_page.click("#preview-btn")
    ready_page.wait_for_timeout(200)

    text = get_element_text(ready_page, "#preview-btn")
    assert "🔇" in text
    assert not has_class(ready_page, "#preview-btn", "on")


def test_preview_without_transfer(page):
    connect_device(page)
    send_track_event(page)

    # Enable preview button manually to test the handler
    page.evaluate("document.getElementById('preview-btn').disabled = false")
    page.click("#preview-btn")
    page.wait_for_timeout(300)
    log = get_log_text(page)
    assert "No audio to preview" in log
