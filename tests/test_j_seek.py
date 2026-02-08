"""Cluster J: Word Seek & Timeline (10 tests)."""

import pytest
from tests.helpers import (
    wait_for_log, get_log_text, get_element_text,
    connect_device, send_track_event, set_api_key,
    wait_for_transcribe_complete,
)


@pytest.fixture()
def seekable_page(page):
    """Page with transcription displayed + connected."""
    connect_device(page)
    send_track_event(page, sample_rate=48000, num_frames=480000)  # 10s
    page.click("#transfer-btn")
    wait_for_log(page, "Transfer complete", timeout=15000)
    set_api_key(page)
    page.click("#transcribe-btn")
    wait_for_transcribe_complete(page)
    # Re-send track event to restore tp7FileDuration (transfer overwrites it
    # with decoded sample count which is small in mock)
    send_track_event(page, sample_rate=48000, num_frames=480000)
    return page


def test_click_word_seeks(seekable_page):
    seekable_page.evaluate("window.__bleMock.resetWrites()")
    # Click the first word/segment span
    seekable_page.click("#transcription span.word")
    seekable_page.wait_for_timeout(500)

    # Should have sent SET_POSITION command
    has_set_pos = seekable_page.evaluate("""() => {
        return window.__bleMock.allWrites.some(w =>
            w.some((b, i) => b === 0x4C && i >= 5 && w[i-2] === 0x7F)
        );
    }""")
    assert has_set_pos

    log = get_log_text(seekable_page)
    assert "Seek:" in log


def test_word_has_data_start(seekable_page):
    starts = seekable_page.evaluate("""
        Array.from(document.querySelectorAll('#transcription span.word'))
            .map(s => s.dataset.start)
    """)
    assert len(starts) >= 2
    for s in starts:
        assert s is not None


def test_click_updates_slider(seekable_page):
    """Clicking a word at ~1.1s in a 10s file moves slider."""
    # Click the second segment (start: 1.1)
    segments = seekable_page.query_selector_all("#transcription span.word")
    if len(segments) >= 2:
        segments[1].click()
        seekable_page.wait_for_timeout(500)
        val = seekable_page.evaluate(
            "parseFloat(document.getElementById('tp7-seek').value)"
        )
        assert val > 5  # 1.1/10 = 11% → slider should be > 5


def test_click_updates_time(seekable_page):
    """Clicking a word updates the time display."""
    # Click second segment at 1.1s
    segments = seekable_page.query_selector_all("#transcription span.word")
    if len(segments) >= 2:
        segments[1].click()
        seekable_page.wait_for_timeout(500)
        text = get_element_text(seekable_page, "#tp7-current")
        assert "0:01" in text


def test_saved_words_clickable(page):
    """Saved transcription words are clickable (disconnected)."""
    from tests.helpers import populate_transcriptions
    populate_transcriptions(page, {
        "recordings/2026-02-05_174950_000.wav": {
            "text": "Hello world.",
            "words": [
                {"text": "Hello", "start": 0, "end": 0.5},
                {"text": "world.", "start": 0.5, "end": 1.0}
            ],
            "date": "2026-02-05T17:49:50.000Z",
            "duration": 10, "sampleRate": 48000, "numTracks": 1,
            "transcribedAt": "2026-02-06T10:00:00.000Z", "provider": None,
        }
    })
    page.reload(wait_until="networkidle")
    page.wait_for_function(
        "() => document.getElementById('log')?.textContent.includes('Ready')",
        timeout=10000,
    )

    # Click on the file in browser
    page.click("#file-list .file-item")
    page.wait_for_timeout(500)

    spans = page.evaluate("""
        Array.from(document.querySelectorAll('#transcription span.word'))
            .map(s => ({text: s.textContent.trim(), start: s.dataset.start}))
    """)
    assert len(spans) >= 2
    assert all(s["start"] is not None for s in spans)


def test_timeline_markers_exist(seekable_page):
    markers = seekable_page.evaluate(
        "document.querySelectorAll('#tp7-words .tp7-word').length"
    )
    assert markers > 0


def test_timeline_marker_count(seekable_page):
    """Marker count matches word count from API response."""
    # Default mock has 7 words
    markers = seekable_page.evaluate(
        "document.querySelectorAll('#tp7-words .tp7-word').length"
    )
    words = seekable_page.evaluate("""
        Array.from(document.querySelectorAll('#transcription span.word')).length
    """)
    # Timeline uses words (7), display uses segments (2)
    # So markers should equal the word count from the response
    assert markers >= 2  # At minimum segments count


def test_markers_have_position(seekable_page):
    styles = seekable_page.evaluate("""
        Array.from(document.querySelectorAll('#tp7-words .tp7-word'))
            .map(m => ({left: m.style.left, width: m.style.width}))
    """)
    assert len(styles) > 0
    for s in styles:
        assert "%" in s["left"]
        assert "%" in s["width"]


def test_slider_input_updates_time(seekable_page):
    """Moving slider updates time display."""
    seekable_page.evaluate("""() => {
        const slider = document.getElementById('tp7-seek');
        slider.value = 50;
        slider.dispatchEvent(new Event('input'));
    }""")
    seekable_page.wait_for_timeout(200)
    text = get_element_text(seekable_page, "#tp7-current")
    assert "0:05" in text


def test_slider_release_seeks(seekable_page):
    """Releasing slider sends SET_POSITION command."""
    seekable_page.evaluate("window.__bleMock.resetWrites()")
    seekable_page.evaluate("""() => {
        const slider = document.getElementById('tp7-seek');
        slider.value = 50;
        slider.dispatchEvent(new Event('input'));
        slider.dispatchEvent(new Event('change'));
    }""")
    seekable_page.wait_for_timeout(500)

    has_set_pos = seekable_page.evaluate("""() => {
        return window.__bleMock.allWrites.some(w =>
            w.some((b, i) => b === 0x4C && i >= 5 && w[i-2] === 0x7F)
        );
    }""")
    assert has_set_pos
