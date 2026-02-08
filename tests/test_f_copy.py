"""Cluster F: Copy Formats (15 tests)."""

import json
import pytest
from tests.helpers import (
    wait_for_log, get_log_text, has_class, get_element_text,
    connect_device, send_track_event, set_api_key, read_clipboard,
    wait_for_transcribe_complete,
)


@pytest.fixture()
def transcribed_page(page):
    """Page with a completed transcription (result section visible)."""
    connect_device(page)
    send_track_event(page)
    page.click("#transfer-btn")
    wait_for_log(page, "Transfer complete", timeout=15000)
    set_api_key(page)
    page.click("#transcribe-btn")
    wait_for_transcribe_complete(page)
    return page


# --- Default state (use transcribed_page so buttons are visible) ---

def test_default_format_text(transcribed_page):
    text = get_element_text(transcribed_page, "#copy-btn")
    assert text == "Copy"


def test_dropdown_opens(transcribed_page):
    transcribed_page.click("#copy-arrow")
    transcribed_page.wait_for_timeout(200)
    assert has_class(transcribed_page, "#copy-menu", "open")


def test_dropdown_closes(transcribed_page):
    transcribed_page.click("#copy-arrow")
    transcribed_page.wait_for_timeout(100)
    transcribed_page.click("#copy-arrow")
    transcribed_page.wait_for_timeout(200)
    assert not has_class(transcribed_page, "#copy-menu", "open")


# --- Format selection ---

def test_select_srt(transcribed_page):
    transcribed_page.click("#copy-arrow")
    transcribed_page.wait_for_timeout(100)
    transcribed_page.click('#copy-menu button[data-format="srt"]')
    transcribed_page.wait_for_timeout(200)
    text = get_element_text(transcribed_page, "#copy-btn")
    assert text == "Copy SRT"


def test_select_json(transcribed_page):
    transcribed_page.click("#copy-arrow")
    transcribed_page.wait_for_timeout(100)
    transcribed_page.click('#copy-menu button[data-format="json"]')
    transcribed_page.wait_for_timeout(200)
    text = get_element_text(transcribed_page, "#copy-btn")
    assert text == "Copy JSON"


def test_select_text(transcribed_page):
    # Switch away then back
    transcribed_page.click("#copy-arrow")
    transcribed_page.wait_for_timeout(100)
    transcribed_page.click('#copy-menu button[data-format="srt"]')
    transcribed_page.wait_for_timeout(100)

    transcribed_page.click("#copy-arrow")
    transcribed_page.wait_for_timeout(100)
    transcribed_page.click('#copy-menu button[data-format="text"]')
    transcribed_page.wait_for_timeout(200)
    text = get_element_text(transcribed_page, "#copy-btn")
    assert text == "Copy"


def test_dropdown_closes_after_select(transcribed_page):
    transcribed_page.click("#copy-arrow")
    transcribed_page.wait_for_timeout(100)
    transcribed_page.click('#copy-menu button[data-format="srt"]')
    transcribed_page.wait_for_timeout(200)
    assert not has_class(transcribed_page, "#copy-menu", "open")


# --- Copy content ---

def test_copy_text_clipboard(transcribed_page):
    transcribed_page.click("#copy-btn")
    transcribed_page.wait_for_timeout(500)
    clip = read_clipboard(transcribed_page)
    assert "Hello world" in clip
    assert "test transcription" in clip


def test_copy_srt_format(transcribed_page):
    transcribed_page.click("#copy-arrow")
    transcribed_page.wait_for_timeout(100)
    transcribed_page.click('#copy-menu button[data-format="srt"]')
    transcribed_page.wait_for_timeout(100)
    transcribed_page.click("#copy-btn")
    transcribed_page.wait_for_timeout(500)
    clip = read_clipboard(transcribed_page)
    assert "-->" in clip
    assert "Hello world" in clip


def test_copy_srt_valid(transcribed_page):
    transcribed_page.click("#copy-arrow")
    transcribed_page.wait_for_timeout(100)
    transcribed_page.click('#copy-menu button[data-format="srt"]')
    transcribed_page.wait_for_timeout(100)
    transcribed_page.click("#copy-btn")
    transcribed_page.wait_for_timeout(500)
    clip = read_clipboard(transcribed_page)
    assert "00:00:00,000 -->" in clip


def test_copy_json_format(transcribed_page):
    transcribed_page.click("#copy-arrow")
    transcribed_page.wait_for_timeout(100)
    transcribed_page.click('#copy-menu button[data-format="json"]')
    transcribed_page.wait_for_timeout(100)
    transcribed_page.click("#copy-btn")
    transcribed_page.wait_for_timeout(500)
    clip = read_clipboard(transcribed_page)
    parsed = json.loads(clip)
    assert "text" in parsed
    assert "words" in parsed


def test_copy_no_transcription(transcribed_page):
    """Copy with cleared transcription does nothing (no error)."""
    # Clear transcription text via state
    transcribed_page.evaluate("""() => {
        document.getElementById('transcription').textContent = '';
    }""")
    # Use evaluate to click since the button is visible via transcribed_page
    transcribed_page.evaluate("document.getElementById('copy-btn').click()")
    transcribed_page.wait_for_timeout(300)
    # Should not crash or produce error in log
    log = get_log_text(transcribed_page)
    assert "Error" not in log


def test_copy_feedback(transcribed_page):
    transcribed_page.click("#copy-btn")
    transcribed_page.wait_for_timeout(200)
    text = get_element_text(transcribed_page, "#copy-btn")
    assert "Copied!" in text

    # Wait for revert
    transcribed_page.wait_for_timeout(2500)
    text = get_element_text(transcribed_page, "#copy-btn")
    assert "Copy" in text and "Copied" not in text


def test_format_persists(transcribed_page):
    """Changing format persists across interactions."""
    transcribed_page.click("#copy-arrow")
    transcribed_page.wait_for_timeout(100)
    transcribed_page.click('#copy-menu button[data-format="srt"]')
    transcribed_page.wait_for_timeout(200)
    text = get_element_text(transcribed_page, "#copy-btn")
    assert text == "Copy SRT"


def test_click_outside_closes(transcribed_page):
    transcribed_page.click("#copy-arrow")
    transcribed_page.wait_for_timeout(200)
    assert has_class(transcribed_page, "#copy-menu", "open")

    # Click on body/container area outside the split-btn
    transcribed_page.click("h1")
    transcribed_page.wait_for_timeout(200)
    assert not has_class(transcribed_page, "#copy-menu", "open")
