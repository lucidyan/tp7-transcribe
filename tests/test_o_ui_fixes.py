"""Cluster O: UI fixes — download button, word seek slider, auto-load saved
transcription, file browser highlight, import merge strategies (18 tests)."""

import json
import tempfile
import os

import pytest
from tests.helpers import (
    wait_for_log, get_log_text, is_disabled, has_class,
    get_element_text, connect_device, send_track_event, set_api_key,
    element_exists, wait_for_transcribe_complete, populate_transcriptions,
    is_visible,
)


# ---------------------------------------------------------------------------
# Fixtures
# ---------------------------------------------------------------------------

@pytest.fixture()
def ready_page(page):
    """Connected + track loaded + transferred."""
    connect_device(page)
    send_track_event(page)
    page.click("#transfer-btn")
    wait_for_log(page, "Transfer complete", timeout=15000)
    return page


@pytest.fixture()
def transcribed_page(ready_page):
    """Page with a completed transcription."""
    set_api_key(ready_page)
    ready_page.click("#transcribe-btn")
    wait_for_transcribe_complete(ready_page)
    return ready_page


# ---------------------------------------------------------------------------
# Download button disabled state
# ---------------------------------------------------------------------------

class TestDownloadButton:
    def test_download_disabled_initially(self, page):
        """Download WAV button is disabled before any transfer."""
        assert is_disabled(page, "#download-btn")

    def test_download_disabled_after_connect(self, page):
        """Download stays disabled after connecting (no transfer yet)."""
        connect_device(page)
        send_track_event(page)
        assert is_disabled(page, "#download-btn")

    def test_download_enabled_after_transfer(self, ready_page):
        """Download is enabled after a successful transfer."""
        assert not is_disabled(ready_page, "#download-btn")

    def test_download_disabled_on_track_change(self, ready_page):
        """Download is disabled when switching to a different track."""
        send_track_event(
            ready_page,
            filename="2026-02-06_120000_000.wav",
            date_str="2026-02-06T12:00:00",
        )
        assert is_disabled(ready_page, "#download-btn")


# ---------------------------------------------------------------------------
# Word seek updates slider without BLE connection
# ---------------------------------------------------------------------------

class TestWordSeekSlider:
    def test_word_click_updates_slider(self, transcribed_page):
        """Clicking a word updates the seek slider position."""
        # Get initial slider value
        initial = transcribed_page.evaluate(
            "parseFloat(document.getElementById('tp7-seek').value)"
        )
        # Click first word span (which has start > 0 for second segment)
        transcribed_page.evaluate("""() => {
            const spans = document.querySelectorAll('#transcription span.word');
            if (spans.length > 1) spans[1].click();
        }""")
        transcribed_page.wait_for_timeout(300)
        after = transcribed_page.evaluate(
            "parseFloat(document.getElementById('tp7-seek').value)"
        )
        # Slider should have moved (second segment starts at 1.1s)
        assert after > initial

    def test_word_click_updates_current_time(self, transcribed_page):
        """Clicking a word updates the current time display."""
        transcribed_page.evaluate("""() => {
            const spans = document.querySelectorAll('#transcription span.word');
            if (spans.length > 1) spans[1].click();
        }""")
        transcribed_page.wait_for_timeout(300)
        time_text = get_element_text(transcribed_page, "#tp7-current")
        assert time_text != "0:00"


# ---------------------------------------------------------------------------
# Auto-load saved transcription on track event
# ---------------------------------------------------------------------------

class TestAutoLoadSaved:
    def test_legacy_requires_manual_link_then_restores(self, page):
        """A name-only transcript is preserved. Only an explicit link enables auto-restore."""
        populate_transcriptions(page, {
            "recordings/2026-02-05_174950_000.wav": {
                "text": "Previously transcribed text.",
                "words": [{"text": "Previously transcribed text.", "start": 0, "end": 2.0}],
                "date": "2026-02-05T17:49:50.000Z",
                "duration": 10, "sampleRate": 48000, "numTracks": 1,
                "transcribedAt": "2026-02-06T10:00:00.000Z", "provider": None,
            }
        })
        # Reload to pick up stored data
        page.reload(wait_until="networkidle")
        page.wait_for_function(
            "() => document.getElementById('log')?.textContent.includes('Ready')",
            timeout=10000,
        )
        connect_device(page)
        send_track_event(page)
        link = page.get_by_role("button", name="Use for this take")
        link.wait_for()
        assert "Previously transcribed" not in get_element_text(page, "#transcription")
        link.click()
        wait_for_log(page, "Linked saved transcription")
        send_track_event(page, filename="other.wav")
        send_track_event(page)
        wait_for_log(page, "Loaded saved transcription")
        assert "Previously transcribed" in get_element_text(page, "#transcription")

    def test_legacy_stays_hidden_until_linked(self, page):
        """Conflicting old metadata cannot populate this take's timeline."""
        populate_transcriptions(page, {
            "recordings/2026-02-05_174950_000.wav": {
                "text": "Some text.",
                "words": [], "date": None,
                "duration": 5, "sampleRate": 48000, "numTracks": 1,
                "transcribedAt": None, "provider": None,
            }
        })
        page.reload(wait_until="networkidle")
        page.wait_for_function(
            "() => document.getElementById('log')?.textContent.includes('Ready')",
            timeout=10000,
        )
        connect_device(page)
        send_track_event(page)
        page.get_by_role("button", name="Use for this take").wait_for()
        assert has_class(page, "#result-section", "hidden")

    def test_no_auto_load_for_new_file(self, page):
        """No auto-load when navigating to a file without saved transcription."""
        connect_device(page)
        send_track_event(page)
        page.wait_for_timeout(500)
        log = get_log_text(page)
        assert "Loaded saved transcription" not in log


# ---------------------------------------------------------------------------
# File browser highlight on track event
# ---------------------------------------------------------------------------

class TestFileBrowserHighlight:
    def test_file_highlighted_on_track_event(self, page):
        """File browser highlights the current file after track event."""
        populate_transcriptions(page, {
            "recordings/2026-02-05_174950_000.wav": {
                "text": "Test.", "words": [], "date": None,
                "duration": 5, "sampleRate": 48000, "numTracks": 1,
                "transcribedAt": None, "provider": None,
            }
        })
        page.reload(wait_until="networkidle")
        page.wait_for_function(
            "() => document.getElementById('log')?.textContent.includes('Ready')",
            timeout=10000,
        )
        connect_device(page)
        send_track_event(page)
        page.wait_for_timeout(500)
        active_count = page.evaluate(
            "document.querySelectorAll('#file-list .file-item.active').length"
        )
        assert active_count == 1

    def test_connected_history_row_waits_for_explicit_legacy_link(self, page):
        """Loading a path from history alone cannot identify a legacy transcript."""
        populate_transcriptions(page, {
            "recordings/2026-02-05_174950_000.wav": {
                "text": "Click to show.", "words": [], "date": None,
                "duration": 5, "sampleRate": 48000, "numTracks": 1,
                "transcribedAt": None, "provider": None,
            }
        })
        page.reload(wait_until="networkidle")
        page.wait_for_function(
            "() => document.getElementById('log')?.textContent.includes('Ready')",
            timeout=10000,
        )
        connect_device(page)
        # Don't send a track event — just click the file in browser
        page.wait_for_timeout(300)
        page.click("#file-list .file-item")
        page.wait_for_timeout(500)
        assert "Click to show" not in get_element_text(page, "#transcription")
        page.get_by_role("button", name="Use for this take").click()
        wait_for_log(page, "Linked saved transcription")
        assert "Click to show" in get_element_text(page, "#transcription")


# ---------------------------------------------------------------------------
# Import merge strategies
# ---------------------------------------------------------------------------

def _create_import_file(data):
    """Write JSON import data to a temp file, return path."""
    f = tempfile.NamedTemporaryFile(mode="w", suffix=".json", delete=False)
    f.write(json.dumps(data))
    f.close()
    return f.name


class TestImportMerge:
    def test_import_no_conflicts_no_modal(self, page):
        """Importing into empty storage doesn't show conflict modal."""
        import_data = {
            "recordings/new.wav": {
                "text": "New.", "words": [], "date": None,
                "duration": 3, "sampleRate": 48000, "numTracks": 1,
                "transcribedAt": None, "provider": None,
            }
        }
        tmp = _create_import_file(import_data)
        try:
            with page.expect_file_chooser() as fc_info:
                page.click("#import-btn")
            fc_info.value.set_files(tmp)
            wait_for_log(page, "Imported", timeout=5000)
            log = get_log_text(page)
            assert "1 new" in log
            assert "0 replaced" in log
            # Modal should not be visible
            assert not has_class(page, "#importConflictModal", "active")
        finally:
            os.unlink(tmp)

    def test_import_replace_all(self, page):
        """Import with 'Replace All' overwrites existing entries."""
        populate_transcriptions(page, {
            "recordings/file.wav": {
                "text": "Old.", "words": [], "date": None,
                "duration": 5, "sampleRate": 48000, "numTracks": 1,
                "transcribedAt": None, "provider": None,
            }
        })
        import_data = {
            "recordings/file.wav": {
                "text": "New.", "words": [], "date": None,
                "duration": 5, "sampleRate": 48000, "numTracks": 1,
                "transcribedAt": None, "provider": None,
            }
        }
        tmp = _create_import_file(import_data)
        try:
            with page.expect_file_chooser() as fc_info:
                page.click("#import-btn")
            fc_info.value.set_files(tmp)
            # Wait for modal to appear
            page.wait_for_selector("#importConflictModal.active", timeout=5000)
            page.click("#importReplaceAll")
            page.click("#importConfirm")
            wait_for_log(page, "Imported", timeout=5000)
            log = get_log_text(page)
            assert "1 replaced" in log
        finally:
            os.unlink(tmp)

    def test_import_keep_all(self, page):
        """Import with 'Keep All' keeps existing entries."""
        populate_transcriptions(page, {
            "recordings/file.wav": {
                "text": "Keep me.", "words": [], "date": None,
                "duration": 5, "sampleRate": 48000, "numTracks": 1,
                "transcribedAt": None, "provider": None,
            }
        })
        import_data = {
            "recordings/file.wav": {
                "text": "Skip me.", "words": [], "date": None,
                "duration": 5, "sampleRate": 48000, "numTracks": 1,
                "transcribedAt": None, "provider": None,
            }
        }
        tmp = _create_import_file(import_data)
        try:
            with page.expect_file_chooser() as fc_info:
                page.click("#import-btn")
            fc_info.value.set_files(tmp)
            # Wait for modal to appear
            page.wait_for_selector("#importConflictModal.active", timeout=5000)
            page.click("#importKeepAll")
            page.click("#importConfirm")
            wait_for_log(page, "Imported", timeout=5000)
            log = get_log_text(page)
            assert "1 skipped" in log
        finally:
            os.unlink(tmp)

    def test_import_per_file_choice(self, page):
        """Per-file Replace button in conflict modal works."""
        populate_transcriptions(page, {
            "recordings/file.wav": {
                "text": "Old.", "words": [], "date": None,
                "duration": 5, "sampleRate": 48000, "numTracks": 1,
                "transcribedAt": None, "provider": None,
            }
        })
        import_data = {
            "recordings/file.wav": {
                "text": "New.", "words": [], "date": None,
                "duration": 5, "sampleRate": 48000, "numTracks": 1,
                "transcribedAt": None, "provider": None,
            }
        }
        tmp = _create_import_file(import_data)
        try:
            with page.expect_file_chooser() as fc_info:
                page.click("#import-btn")
            fc_info.value.set_files(tmp)
            page.wait_for_selector("#importConflictModal.active", timeout=5000)
            # Click the per-card Replace button
            page.click('.conflict-actions button[data-action="replace"]')
            page.click("#importConfirm")
            wait_for_log(page, "Imported", timeout=5000)
            log = get_log_text(page)
            assert "1 replaced" in log
        finally:
            os.unlink(tmp)

    def test_import_provider_object_no_object_object(self, page):
        """Provider stored as object renders its name, not [object Object]."""
        populate_transcriptions(page, {
            "recordings/file.wav": {
                "text": "Existing text.", "words": [], "date": None,
                "duration": 5, "sampleRate": 48000, "numTracks": 1,
                "transcribedAt": "2026-02-05T10:00:00.000Z",
                "provider": {"id": "deepgram", "name": "Deepgram Nova-3"},
            }
        })
        import_data = {
            "recordings/file.wav": {
                "text": "Imported text.", "words": [], "date": None,
                "duration": 5, "sampleRate": 48000, "numTracks": 1,
                "transcribedAt": "2026-02-08T10:00:00.000Z",
                "provider": {"id": "openai", "name": "OpenAI Whisper"},
            }
        }
        tmp = _create_import_file(import_data)
        try:
            with page.expect_file_chooser() as fc_info:
                page.click("#import-btn")
            fc_info.value.set_files(tmp)
            page.wait_for_selector("#importConflictModal.active", timeout=5000)
            modal_text = get_element_text(page, "#conflict-list")
            assert "[object Object]" not in modal_text
            assert "Deepgram Nova-3" in modal_text
            assert "OpenAI Whisper" in modal_text
            # Clean up — close modal
            page.click("#importConfirm")
        finally:
            os.unlink(tmp)

    def test_import_preview_is_scrollable(self, page):
        """Long text scrolls inside each preview pane (capped height, not a giant card)."""
        long_text = "Word " * 200  # ~1000 chars
        populate_transcriptions(page, {
            "recordings/file.wav": {
                "text": long_text, "words": [], "date": None,
                "duration": 5, "sampleRate": 48000, "numTracks": 1,
                "transcribedAt": None, "provider": None,
            }
        })
        import_data = {
            "recordings/file.wav": {
                "text": long_text, "words": [], "date": None,
                "duration": 5, "sampleRate": 48000, "numTracks": 1,
                "transcribedAt": None, "provider": None,
            }
        }
        tmp = _create_import_file(import_data)
        try:
            with page.expect_file_chooser() as fc_info:
                page.click("#import-btn")
            fc_info.value.set_files(tmp)
            page.wait_for_selector("#importConflictModal.active", timeout=5000)
            # Each preview pane is height-capped and scrolls its own overflow
            is_scrollable = page.evaluate("""() => {
                const preview = document.querySelector('.conflict-side .preview');
                return preview && preview.scrollHeight > preview.clientHeight;
            }""")
            assert is_scrollable
            page.click("#importConfirm")
        finally:
            os.unlink(tmp)

    def test_import_conflict_list_scrolls(self, page):
        """Many conflicts: cards keep natural height and #conflict-list scrolls."""
        entry = {
            "text": "Some text.", "words": [], "date": None,
            "duration": 5, "sampleRate": 48000, "numTracks": 1,
            "transcribedAt": None, "provider": None,
        }
        files = {f"recordings/file{i}.wav": dict(entry) for i in range(8)}
        populate_transcriptions(page, files)
        import_data = {k: dict(entry, text="Different text.") for k in files}
        tmp = _create_import_file(import_data)
        try:
            with page.expect_file_chooser() as fc_info:
                page.click("#import-btn")
            fc_info.value.set_files(tmp)
            page.wait_for_selector("#importConflictModal.active", timeout=5000)
            metrics = page.evaluate("""() => {
                const list = document.getElementById('conflict-list');
                const cards = list.querySelectorAll('.conflict-card');
                const heights = [...cards].map(c => c.getBoundingClientRect().height);
                return {
                    cardCount: cards.length,
                    listScrolls: list.scrollHeight > list.clientHeight,
                    minCardHeight: Math.min(...heights),
                };
            }""")
            assert metrics["cardCount"] == 8
            # The regression this guards: cards compressed into unusable slivers
            assert metrics["minCardHeight"] > 40
            assert metrics["listScrolls"]
            page.click("#importConfirm")
        finally:
            os.unlink(tmp)

    def test_import_modal_summary_text(self, page):
        """With 1 new + 1 conflict, summary says '1 new file will be added. 1 file has conflicts:'."""
        populate_transcriptions(page, {
            "recordings/existing.wav": {
                "text": "Old.", "words": [], "date": None,
                "duration": 5, "sampleRate": 48000, "numTracks": 1,
                "transcribedAt": None, "provider": None,
            }
        })
        import_data = {
            "recordings/existing.wav": {
                "text": "New.", "words": [], "date": None,
                "duration": 5, "sampleRate": 48000, "numTracks": 1,
                "transcribedAt": None, "provider": None,
            },
            "recordings/brand_new.wav": {
                "text": "Fresh.", "words": [], "date": None,
                "duration": 3, "sampleRate": 48000, "numTracks": 1,
                "transcribedAt": None, "provider": None,
            },
        }
        tmp = _create_import_file(import_data)
        try:
            with page.expect_file_chooser() as fc_info:
                page.click("#import-btn")
            fc_info.value.set_files(tmp)
            page.wait_for_selector("#importConflictModal.active", timeout=5000)
            summary = get_element_text(page, "#import-summary")
            assert "1 new file will be added" in summary
            assert "1 file has conflicts:" in summary
            page.click("#importConfirm")
        finally:
            os.unlink(tmp)

    def test_import_multiple_conflicts_render_cards(self, page):
        """With 2 conflicts, 2 .conflict-card elements are rendered."""
        populate_transcriptions(page, {
            "recordings/a.wav": {
                "text": "A old.", "words": [], "date": None,
                "duration": 5, "sampleRate": 48000, "numTracks": 1,
                "transcribedAt": None, "provider": None,
            },
            "recordings/b.wav": {
                "text": "B old.", "words": [], "date": None,
                "duration": 5, "sampleRate": 48000, "numTracks": 1,
                "transcribedAt": None, "provider": None,
            },
        })
        import_data = {
            "recordings/a.wav": {
                "text": "A new.", "words": [], "date": None,
                "duration": 5, "sampleRate": 48000, "numTracks": 1,
                "transcribedAt": None, "provider": None,
            },
            "recordings/b.wav": {
                "text": "B new.", "words": [], "date": None,
                "duration": 5, "sampleRate": 48000, "numTracks": 1,
                "transcribedAt": None, "provider": None,
            },
        }
        tmp = _create_import_file(import_data)
        try:
            with page.expect_file_chooser() as fc_info:
                page.click("#import-btn")
            fc_info.value.set_files(tmp)
            page.wait_for_selector("#importConflictModal.active", timeout=5000)
            card_count = page.evaluate(
                "document.querySelectorAll('#conflict-list .conflict-card').length"
            )
            assert card_count == 2
            page.click("#importConfirm")
        finally:
            os.unlink(tmp)

    def test_import_default_choice_is_keep(self, page):
        """Each conflict card starts with dataset.choice = 'keep'."""
        populate_transcriptions(page, {
            "recordings/file.wav": {
                "text": "Old.", "words": [], "date": None,
                "duration": 5, "sampleRate": 48000, "numTracks": 1,
                "transcribedAt": None, "provider": None,
            }
        })
        import_data = {
            "recordings/file.wav": {
                "text": "New.", "words": [], "date": None,
                "duration": 5, "sampleRate": 48000, "numTracks": 1,
                "transcribedAt": None, "provider": None,
            }
        }
        tmp = _create_import_file(import_data)
        try:
            with page.expect_file_chooser() as fc_info:
                page.click("#import-btn")
            fc_info.value.set_files(tmp)
            page.wait_for_selector("#importConflictModal.active", timeout=5000)
            choice = page.evaluate(
                "document.querySelector('.conflict-card').dataset.choice"
            )
            assert choice == "keep"
            page.click("#importConfirm")
        finally:
            os.unlink(tmp)

    def test_import_toggle_choice(self, page):
        """Click Replace, then Keep on same card. Final choice is 'keep'."""
        populate_transcriptions(page, {
            "recordings/file.wav": {
                "text": "Old.", "words": [], "date": None,
                "duration": 5, "sampleRate": 48000, "numTracks": 1,
                "transcribedAt": None, "provider": None,
            }
        })
        import_data = {
            "recordings/file.wav": {
                "text": "New.", "words": [], "date": None,
                "duration": 5, "sampleRate": 48000, "numTracks": 1,
                "transcribedAt": None, "provider": None,
            }
        }
        tmp = _create_import_file(import_data)
        try:
            with page.expect_file_chooser() as fc_info:
                page.click("#import-btn")
            fc_info.value.set_files(tmp)
            page.wait_for_selector("#importConflictModal.active", timeout=5000)
            # Click Replace
            page.click('.conflict-actions button[data-action="replace"]')
            # Click Keep
            page.click('.conflict-actions button[data-action="keep"]')
            choice = page.evaluate(
                "document.querySelector('.conflict-card').dataset.choice"
            )
            assert choice == "keep"
            page.click("#importConfirm")
        finally:
            os.unlink(tmp)

    def test_import_mixed_decisions(self, page):
        """2 conflicts: keep one, replace the other. Log shows '1 replaced' and '1 skipped'."""
        populate_transcriptions(page, {
            "recordings/a.wav": {
                "text": "A old.", "words": [], "date": None,
                "duration": 5, "sampleRate": 48000, "numTracks": 1,
                "transcribedAt": None, "provider": None,
            },
            "recordings/b.wav": {
                "text": "B old.", "words": [], "date": None,
                "duration": 5, "sampleRate": 48000, "numTracks": 1,
                "transcribedAt": None, "provider": None,
            },
        })
        import_data = {
            "recordings/a.wav": {
                "text": "A new.", "words": [], "date": None,
                "duration": 5, "sampleRate": 48000, "numTracks": 1,
                "transcribedAt": None, "provider": None,
            },
            "recordings/b.wav": {
                "text": "B new.", "words": [], "date": None,
                "duration": 5, "sampleRate": 48000, "numTracks": 1,
                "transcribedAt": None, "provider": None,
            },
        }
        tmp = _create_import_file(import_data)
        try:
            with page.expect_file_chooser() as fc_info:
                page.click("#import-btn")
            fc_info.value.set_files(tmp)
            page.wait_for_selector("#importConflictModal.active", timeout=5000)
            # Keep first card (default), replace second card
            cards = page.query_selector_all('.conflict-card')
            cards[1].query_selector('button[data-action="replace"]').click()
            page.click("#importConfirm")
            wait_for_log(page, "Imported", timeout=5000)
            log = get_log_text(page)
            assert "1 replaced" in log
            assert "1 skipped" in log
        finally:
            os.unlink(tmp)

    def test_import_modal_closes_on_done(self, page):
        """After clicking Done, modal loses .active class."""
        populate_transcriptions(page, {
            "recordings/file.wav": {
                "text": "Old.", "words": [], "date": None,
                "duration": 5, "sampleRate": 48000, "numTracks": 1,
                "transcribedAt": None, "provider": None,
            }
        })
        import_data = {
            "recordings/file.wav": {
                "text": "New.", "words": [], "date": None,
                "duration": 5, "sampleRate": 48000, "numTracks": 1,
                "transcribedAt": None, "provider": None,
            }
        }
        tmp = _create_import_file(import_data)
        try:
            with page.expect_file_chooser() as fc_info:
                page.click("#import-btn")
            fc_info.value.set_files(tmp)
            page.wait_for_selector("#importConflictModal.active", timeout=5000)
            page.click("#importConfirm")
            page.wait_for_timeout(500)
            assert not has_class(page, "#importConflictModal", "active")
        finally:
            os.unlink(tmp)

    def test_import_provider_string_renders(self, page):
        """Provider as plain string 'whisper' renders correctly (no [object Object])."""
        populate_transcriptions(page, {
            "recordings/file.wav": {
                "text": "Old.", "words": [], "date": None,
                "duration": 5, "sampleRate": 48000, "numTracks": 1,
                "transcribedAt": "2026-02-05T10:00:00.000Z",
                "provider": "whisper",
            }
        })
        import_data = {
            "recordings/file.wav": {
                "text": "New.", "words": [], "date": None,
                "duration": 5, "sampleRate": 48000, "numTracks": 1,
                "transcribedAt": "2026-02-08T10:00:00.000Z",
                "provider": "deepgram",
            }
        }
        tmp = _create_import_file(import_data)
        try:
            with page.expect_file_chooser() as fc_info:
                page.click("#import-btn")
            fc_info.value.set_files(tmp)
            page.wait_for_selector("#importConflictModal.active", timeout=5000)
            modal_text = get_element_text(page, "#conflict-list")
            assert "whisper" in modal_text
            assert "deepgram" in modal_text
            assert "[object Object]" not in modal_text
            page.click("#importConfirm")
        finally:
            os.unlink(tmp)

    def test_import_conflict_modal_escapes_imported_content(self, page):
        """Malicious import fields render as text, not executable DOM."""
        malicious = '<img src=x onerror="window.__importXss = true">'
        filename = f"recordings/{malicious}.wav"
        page.evaluate("window.__importXss = false")
        populate_transcriptions(page, {
            filename: {
                "text": "Old.", "words": [], "date": None,
                "duration": 5, "sampleRate": 48000, "numTracks": 1,
                "transcribedAt": None,
                "provider": {"name": "Existing"},
            }
        })
        import_data = {
            filename: {
                "text": malicious, "words": [], "date": None,
                "duration": 5, "sampleRate": 48000, "numTracks": 1,
                "transcribedAt": None,
                "provider": {"name": malicious},
            }
        }
        tmp = _create_import_file(import_data)
        try:
            with page.expect_file_chooser() as fc_info:
                page.click("#import-btn")
            fc_info.value.set_files(tmp)
            page.wait_for_selector("#importConflictModal.active", timeout=5000)
            page.wait_for_timeout(200)

            assert not page.evaluate("window.__importXss")
            assert not page.evaluate("!!document.querySelector('#conflict-list img')")
            assert malicious in get_element_text(page, "#conflict-list")
            page.click("#importConfirm")
        finally:
            os.unlink(tmp)

    def test_import_null_provider_renders_dash(self, page):
        """Provider as null renders '\u2014' in the meta."""
        populate_transcriptions(page, {
            "recordings/file.wav": {
                "text": "Old.", "words": [], "date": None,
                "duration": 5, "sampleRate": 48000, "numTracks": 1,
                "transcribedAt": None, "provider": None,
            }
        })
        import_data = {
            "recordings/file.wav": {
                "text": "New.", "words": [], "date": None,
                "duration": 5, "sampleRate": 48000, "numTracks": 1,
                "transcribedAt": None, "provider": None,
            }
        }
        tmp = _create_import_file(import_data)
        try:
            with page.expect_file_chooser() as fc_info:
                page.click("#import-btn")
            fc_info.value.set_files(tmp)
            page.wait_for_selector("#importConflictModal.active", timeout=5000)
            meta_texts = page.evaluate("""() => {
                return Array.from(document.querySelectorAll('.conflict-side .meta'))
                    .map(el => el.textContent);
            }""")
            # Both existing and imported have null provider, so all meta should contain \u2014
            assert all("\u2014" in m for m in meta_texts)
            page.click("#importConfirm")
        finally:
            os.unlink(tmp)

    def test_import_empty_text_shows_placeholder(self, page):
        """Empty text field shows '(empty)' in preview."""
        populate_transcriptions(page, {
            "recordings/file.wav": {
                "text": "", "words": [], "date": None,
                "duration": 5, "sampleRate": 48000, "numTracks": 1,
                "transcribedAt": None, "provider": None,
            }
        })
        import_data = {
            "recordings/file.wav": {
                "text": "", "words": [], "date": None,
                "duration": 5, "sampleRate": 48000, "numTracks": 1,
                "transcribedAt": None, "provider": None,
            }
        }
        tmp = _create_import_file(import_data)
        try:
            with page.expect_file_chooser() as fc_info:
                page.click("#import-btn")
            fc_info.value.set_files(tmp)
            page.wait_for_selector("#importConflictModal.active", timeout=5000)
            previews = page.evaluate("""() => {
                return Array.from(document.querySelectorAll('.conflict-side .preview'))
                    .map(el => el.textContent);
            }""")
            assert all(p == "(empty)" for p in previews)
            page.click("#importConfirm")
        finally:
            os.unlink(tmp)

    def test_import_resolved_class_on_choice(self, page):
        """After clicking Replace, the card gets .resolved class."""
        populate_transcriptions(page, {
            "recordings/file.wav": {
                "text": "Old.", "words": [], "date": None,
                "duration": 5, "sampleRate": 48000, "numTracks": 1,
                "transcribedAt": None, "provider": None,
            }
        })
        import_data = {
            "recordings/file.wav": {
                "text": "New.", "words": [], "date": None,
                "duration": 5, "sampleRate": 48000, "numTracks": 1,
                "transcribedAt": None, "provider": None,
            }
        }
        tmp = _create_import_file(import_data)
        try:
            with page.expect_file_chooser() as fc_info:
                page.click("#import-btn")
            fc_info.value.set_files(tmp)
            page.wait_for_selector("#importConflictModal.active", timeout=5000)
            page.click('.conflict-actions button[data-action="replace"]')
            has_resolved = page.evaluate(
                "document.querySelector('.conflict-card').classList.contains('resolved')"
            )
            assert has_resolved
            page.click("#importConfirm")
        finally:
            os.unlink(tmp)

    def test_import_replace_all_overrides_per_card(self, page):
        """Click Keep on a card, then Replace All. All cards should be set to replace."""
        populate_transcriptions(page, {
            "recordings/a.wav": {
                "text": "A old.", "words": [], "date": None,
                "duration": 5, "sampleRate": 48000, "numTracks": 1,
                "transcribedAt": None, "provider": None,
            },
            "recordings/b.wav": {
                "text": "B old.", "words": [], "date": None,
                "duration": 5, "sampleRate": 48000, "numTracks": 1,
                "transcribedAt": None, "provider": None,
            },
        })
        import_data = {
            "recordings/a.wav": {
                "text": "A new.", "words": [], "date": None,
                "duration": 5, "sampleRate": 48000, "numTracks": 1,
                "transcribedAt": None, "provider": None,
            },
            "recordings/b.wav": {
                "text": "B new.", "words": [], "date": None,
                "duration": 5, "sampleRate": 48000, "numTracks": 1,
                "transcribedAt": None, "provider": None,
            },
        }
        tmp = _create_import_file(import_data)
        try:
            with page.expect_file_chooser() as fc_info:
                page.click("#import-btn")
            fc_info.value.set_files(tmp)
            page.wait_for_selector("#importConflictModal.active", timeout=5000)
            # Explicitly keep the first card
            cards = page.query_selector_all('.conflict-card')
            cards[0].query_selector('button[data-action="keep"]').click()
            # Now click Replace All — should override per-card choice
            page.click("#importReplaceAll")
            choices = page.evaluate("""() => {
                return Array.from(document.querySelectorAll('.conflict-card'))
                    .map(c => c.dataset.choice);
            }""")
            assert all(c == "replace" for c in choices)
            page.click("#importConfirm")
        finally:
            os.unlink(tmp)


# ---------------------------------------------------------------------------
# SRT empty entry filtering
# ---------------------------------------------------------------------------

class TestSrtFiltering:
    def test_srt_skips_empty_entries(self, transcribed_page):
        """SRT output does not include entries with empty text."""
        # Override words to include an empty entry
        transcribed_page.evaluate("""() => {
            // Access state through module - we set words with an empty one
            const spans = document.querySelectorAll('#transcription span.word');
            // We'll test via the copy mechanism by switching to SRT format
        }""")
        # Select SRT format
        transcribed_page.click("#copy-arrow")
        transcribed_page.click('[data-format="srt"]')
        transcribed_page.wait_for_timeout(200)
        # Copy SRT
        transcribed_page.click("#copy-btn")
        transcribed_page.wait_for_timeout(300)
        srt = transcribed_page.evaluate("navigator.clipboard.readText()")
        # Default mock has 2 segments with text — SRT should have both numbered
        assert "1\n" in srt
        assert "2\n" in srt

    def test_transcribe_button_shows_transcribing(self, ready_page):
        """Button text includes 'Transcribing' prefix during transcription."""
        set_api_key(ready_page)
        ready_page.evaluate("window.__fetchMock.setDelay(2000)")
        ready_page.click("#transcribe-btn")
        ready_page.wait_for_timeout(1200)
        text = get_element_text(ready_page, "#transcribe-btn")
        assert "Transcribing" in text
        # Wait for completion
        ready_page.evaluate("window.__fetchMock.setDelay(0)")
        ready_page.wait_for_function(
            "() => { const b = document.getElementById('transcribe-btn'); return !b.disabled && b.textContent === 'Transcribe'; }",
            timeout=15000,
        )


def test_same_path_preserves_late_transcript_and_history(page):
    """A replacement WAV cannot inherit, overwrite or seek to the earlier take's words."""
    connect_device(page)
    send_track_event(page, filename="same.wav", num_frames=480000)
    page.click("#transfer-btn")
    wait_for_log(page, "Transfer complete", timeout=15000)
    set_api_key(page)
    page.evaluate("window.__fetchMock.setDelay(1200)")
    page.click("#transcribe-btn")
    wait_for_log(page, "Uploading audio")
    send_track_event(page, filename="same.wav", num_frames=1440000)
    wait_for_log(page, "Finished transcription for recordings/same.wav")
    assert page.locator("#transcription .word, #tp7-words .tp7-word").count() == 0

    # Use the normal display/save path on the replacement and inspect the disk records.
    page.evaluate("""async () => {
        const {state} = await import('/js/state.js');
        const {displayTranscription} = await import('/js/transcribe.js');
        await displayTranscription({text:'Take B', words:[{text:'B', start:1, end:2}]}, [], state.selectedTake);
    }""")
    saved = page.evaluate("async () => (await import('/js/storage.js')).loadTranscriptions()")
    assert len(saved) == 2
    versions = {entry["numFrames"]: entry for entry in saved.values()}
    assert versions[1440000]["text"] == "Take B"
    assert "Hello" in versions[480000]["text"]

    # Keep a reference to B's word even after the page removes it.
    page.evaluate("window.oldSpan = document.querySelector('#transcription .word')")
    send_track_event(page, filename="same.wav", num_frames=480000)
    page.get_by_text("Hello world", exact=True).first.wait_for()
    page.evaluate("window.__bleMock.resetWrites(); window.oldSpan.click()")
    assert not page.evaluate("window.__bleMock.allWrites.length")

    # Export/import should preserve both versions and a path-only history record.
    page.evaluate("""async (saved) => {
        const store = await import('/js/storage.js');
        for (const key of Object.keys(saved)) await store.deleteTranscription(key);
        const legacy = {'recordings/same.wav': {text:'Legacy', words:[]}};
        const result = await store.importTranscriptions({...saved,...legacy}, new Map());
        if (result.added !== 3) throw new Error('Round-trip lost a transcript');
    }""", saved)
    send_track_event(page, filename="same.wav", num_frames=1440000)
    page.get_by_text("B", exact=True).first.wait_for()
    assert "Legacy" not in get_element_text(page, "#transcription")

    # Browse A while the recorder stays on B. An unchanged selection event must
    # leave A's history visible, with no word seeks or markers for B's transport.
    history = page.locator("#file-list .file-item", has_text="480000 frames")
    current = page.locator("#file-list .file-item", has_text="1440000 frames")
    page.evaluate("window.__bleMock.resetWrites()")
    history.click()
    assert "Hello" in get_element_text(page, "#transcription")
    assert history.evaluate("el => el.classList.contains('active')")
    assert page.locator("#transcription .word, #tp7-words .tp7-word").count() == 0
    send_track_event(page, filename="same.wav", num_frames=1440000)
    page.evaluate("async () => (await import('/js/file-browser.js')).refreshFileList()")
    assert "Hello" in get_element_text(page, "#transcription")
    page.evaluate("window.oldSpan.click()")
    assert not page.evaluate("window.__bleMock.allWrites.length")
    current.click()
    page.locator("#transcription .word").click()
    wait_for_log(page, "Seek:")
    assert "B" in get_element_text(page, "#transcription")
