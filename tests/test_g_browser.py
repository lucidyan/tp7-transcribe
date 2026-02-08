"""Cluster G: File Browser (14 tests)."""

import pytest
from tests.helpers import (
    wait_for_log, get_log_text, has_class, get_element_text,
    is_visible, element_exists, connect_device, send_track_event,
    populate_transcriptions,
)


@pytest.fixture()
def browser_page(page):
    """Page with pre-populated transcription data, reloaded to show browser."""
    populate_transcriptions(page, {
        "recordings/2026-02-05_174950_000.wav": {
            "text": "Hello world.",
            "words": [{"text": "Hello world.", "start": 0, "end": 1.0}],
            "date": "2026-02-05T17:49:50.000Z",
            "duration": 10, "sampleRate": 48000, "numTracks": 1,
            "transcribedAt": "2026-02-06T10:00:00.000Z", "provider": None,
        },
        "recordings/2026-02-04_120000_000.wav": {
            "text": "Earlier recording.",
            "words": [{"text": "Earlier recording.", "start": 0, "end": 2.0}],
            "date": "2026-02-04T12:00:00.000Z",
            "duration": 5, "sampleRate": 48000, "numTracks": 1,
            "transcribedAt": "2026-02-06T11:00:00.000Z", "provider": None,
        },
        "library/2026-02-03_090000_000.wav": {
            "text": "Library file.",
            "words": [{"text": "Library file.", "start": 0, "end": 1.5}],
            "date": "2026-02-03T09:00:00.000Z",
            "duration": 3, "sampleRate": 48000, "numTracks": 1,
            "transcribedAt": "2026-02-06T12:00:00.000Z", "provider": None,
        },
        "recordings/2026-02-03_080000_000.wav": {
            "text": None,  # no transcription
            "words": [],
            "date": "2026-02-03T08:00:00.000Z",
            "duration": 2, "sampleRate": 48000, "numTracks": 1,
            "transcribedAt": None, "provider": None,
        },
    })
    page.reload(wait_until="networkidle")
    page.wait_for_function(
        "() => document.getElementById('log')?.textContent.includes('Ready')",
        timeout=10000,
    )
    return page


def test_browser_hidden_no_data(page):
    assert has_class(page, "#browser-section", "hidden")


def test_browser_visible_with_data(browser_page):
    assert not has_class(browser_page, "#browser-section", "hidden")


def test_recordings_tab_default(browser_page):
    active = browser_page.evaluate("""
        document.querySelector('.browser-tab.active')?.dataset.folder
    """)
    assert active == "recordings"


def test_recordings_shows_files(browser_page):
    count = browser_page.evaluate(
        "document.querySelectorAll('#file-list .file-item').length"
    )
    assert count == 2  # 2 recordings with text (3rd has text:null)


def test_sorted_newest_first(browser_page):
    items = browser_page.evaluate("""
        Array.from(document.querySelectorAll('#file-list .file-item'))
            .map(el => el.textContent.trim())
    """)
    assert len(items) >= 2
    # First item should be 2026-02-05 (newer)
    assert "2026-02-05" in items[0]
    assert "2026-02-04" in items[1]


def test_switch_to_library(browser_page):
    browser_page.click('.browser-tab[data-folder="library"]')
    browser_page.wait_for_timeout(300)
    count = browser_page.evaluate(
        "document.querySelectorAll('#file-list .file-item').length"
    )
    assert count == 1  # 1 library file


def test_switch_back(browser_page):
    browser_page.click('.browser-tab[data-folder="library"]')
    browser_page.wait_for_timeout(200)
    browser_page.click('.browser-tab[data-folder="recordings"]')
    browser_page.wait_for_timeout(200)

    active = browser_page.evaluate(
        "document.querySelector('.browser-tab.active')?.dataset.folder"
    )
    assert active == "recordings"


def test_only_transcribed_shown(browser_page):
    """Entries with text:null are not shown."""
    items = browser_page.evaluate("""
        Array.from(document.querySelectorAll('#file-list .file-item'))
            .map(el => el.textContent.trim())
    """)
    # The null-text entry (2026-02-03_080000) should NOT appear
    for item in items:
        assert "2026-02-03 08:00:00" not in item


def test_click_disconnected_shows_saved(browser_page):
    """Clicking a file when disconnected shows saved transcription."""
    browser_page.click("#file-list .file-item")
    browser_page.wait_for_timeout(500)
    text = get_element_text(browser_page, "#transcription")
    assert "Hello world" in text


def test_saved_words_clickable(browser_page):
    browser_page.click("#file-list .file-item")
    browser_page.wait_for_timeout(500)
    spans = browser_page.evaluate("""
        Array.from(document.querySelectorAll('#transcription span.word'))
            .map(s => s.dataset.start)
    """)
    assert len(spans) > 0
    assert spans[0] is not None


def test_click_connected_loads_device(browser_page):
    connect_device(browser_page)
    browser_page.evaluate("window.__bleMock.resetWrites()")
    browser_page.click("#file-list .file-item")
    browser_page.wait_for_timeout(500)

    # Should have sent LOAD_FILE command
    has_load = browser_page.evaluate("""() => {
        return window.__bleMock.allWrites.some(w =>
            w.some((b, i) => b === 0x4A && i >= 5 && w[i-2] === 0x7F)
        );
    }""")
    assert has_load


def test_active_highlight(browser_page):
    browser_page.click("#file-list .file-item")
    browser_page.wait_for_timeout(200)
    has_active = browser_page.evaluate(
        "document.querySelectorAll('#file-list .file-item.active').length"
    )
    assert has_active == 1


def test_empty_tab_placeholder(browser_page):
    """Library tab with no data shows placeholder."""
    # Clear library data, keep only recordings
    populate_transcriptions(browser_page, {
        "recordings/2026-02-05_174950_000.wav": {
            "text": "Test.",
            "words": [{"text": "Test.", "start": 0, "end": 1.0}],
            "date": "2026-02-05T17:49:50.000Z",
            "duration": 10, "sampleRate": 48000, "numTracks": 1,
            "transcribedAt": "2026-02-06T10:00:00.000Z", "provider": None,
        },
    })
    browser_page.reload(wait_until="networkidle")
    browser_page.wait_for_function(
        "() => document.getElementById('log')?.textContent.includes('Ready')",
        timeout=10000,
    )
    browser_page.click('.browser-tab[data-folder="library"]')
    browser_page.wait_for_timeout(300)
    text = get_element_text(browser_page, "#file-list")
    assert "No files" in text or "yet" in text.lower()


def test_date_formatted(browser_page):
    """Dates follow YYYY-MM-DD HH:MM:SS pattern."""
    items = browser_page.evaluate("""
        Array.from(document.querySelectorAll('#file-list .file-item .file-date'))
            .map(el => el.textContent)
    """)
    assert len(items) >= 1
    # Pattern: YYYY-MM-DD HH:MM:SS
    import re
    assert re.match(r"\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}", items[0])
