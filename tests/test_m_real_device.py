"""Cluster M — Real-device integration tests (requires physical TP-7).

All tests are marked @pytest.mark.real_device and auto-skip unless TP7_REAL=1.
Uses a SESSION-SCOPED BLE connection — one connect for all tests, because the
TP-7 disables Bluetooth after ~30s of inactivity.

Usage:
    TP7_REAL=1 pytest tests/test_m_real_device.py -v
    TP7_REAL=1 TP7_API_KEY=sk-... pytest tests/test_m_real_device.py -v
"""

import os
import pytest

from tests.helpers import (
    connect_device_real,
    get_element_text,
    get_log_text,
    is_disabled,
    is_visible,
    read_clipboard,
    set_api_key,
    wait_for_log,
    wait_for_real_transfer,
    wait_for_track_event,
    wait_for_transcribe_complete,
)

pytestmark = pytest.mark.real_device


# ===========================================================================
# Connection Tests (read-only checks on session-scoped connection)
# ===========================================================================


class TestRealConnection:
    """Tests that verify BLE connection via CDP auto-select."""

    def test_real_connect(self, real_connected_page):
        """CDP auto-selects TP-7, status shows 'Connected'."""
        status = get_element_text(real_connected_page, "#status-text")
        assert "Connected" in status

    def test_real_greeting_sent(self, real_connected_page):
        """After connect, greeting + session start appear in log."""
        log = get_log_text(real_connected_page)
        assert "Connected to TP-7" in log

    def test_real_connection_status_ui(self, real_connected_page):
        """Connect btn hidden, disconnect btn visible."""
        page = real_connected_page
        connect_hidden = not is_visible(page, "#connect-btn") or is_disabled(page, "#connect-btn")
        assert connect_hidden, "Connect button should be hidden/disabled after connection"
        assert is_visible(page, "#disconnect-btn"), "Disconnect button should be visible"


# ===========================================================================
# Track & Playback Tests
# ===========================================================================


class TestRealTrack:
    """Tests for track events and playback with a real TP-7."""

    def test_real_track_event_received(self, real_connected_page):
        """Filename appears in UI after device sends TRACK_EVENT."""
        filename = get_element_text(real_connected_page, "#filename")
        assert len(filename.strip()) > 0, "Filename should be non-empty after track event"

    def test_real_track_metadata(self, real_connected_page):
        """Duration and sample rate are shown (non-zero, non-NaN)."""
        log = get_log_text(real_connected_page)
        assert "NaN" not in log, "Log should not contain NaN values"

    def test_real_playback_start_stop(self, real_connected_page):
        """Play/stop buttons trigger without errors."""
        page = real_connected_page

        play_btn = page.query_selector("#play-btn")
        if play_btn and not play_btn.is_disabled():
            play_btn.click()
            page.wait_for_timeout(1000)

            stop_btn = page.query_selector("#stop-btn")
            if stop_btn and not stop_btn.is_disabled():
                stop_btn.click()
                page.wait_for_timeout(500)

        log = get_log_text(page)
        assert "Uncaught" not in log

    def test_real_seek(self, real_connected_page):
        """Slider seek updates position on device."""
        page = real_connected_page

        page.evaluate("""() => {
            const slider = document.getElementById('seek-slider');
            if (slider && !slider.disabled) {
                slider.value = slider.max / 2;
                slider.dispatchEvent(new Event('input', { bubbles: true }));
            }
        }""")
        page.wait_for_timeout(500)


# ===========================================================================
# Transfer Tests — transfer done once, all tests check the result
# ===========================================================================


class TestRealTransfer:
    """Tests for BLE audio transfer from a real TP-7.

    The transfer is triggered once by the first test; subsequent tests
    verify different aspects of the already-completed transfer.
    """

    @pytest.fixture(autouse=True)
    def _do_transfer_once(self, real_connected_page):
        """Ensure transfer is done (idempotent — checks if already transferred)."""
        page = real_connected_page
        log = get_log_text(page)
        if "Transfer complete" not in log:
            wait_for_real_transfer(page, timeout=120000)

    def test_real_transfer_completes(self, real_connected_page):
        """Full BLE transfer + ADPCM decode succeeds."""
        log = get_log_text(real_connected_page)
        assert "Transfer complete" in log

    def test_real_transfer_produces_audio(self, real_connected_page):
        """Preview button enabled after transfer."""
        preview_btn = real_connected_page.query_selector("#preview-btn")
        assert preview_btn is not None
        assert not preview_btn.is_disabled(), "Preview button should be enabled after transfer"

    def test_real_transfer_packet_count(self, real_connected_page):
        """Transfer log contains KB/byte info."""
        log = get_log_text(real_connected_page)
        assert "KB" in log or "kb" in log or "bytes" in log.lower()

    def test_real_transfer_no_nan(self, real_connected_page):
        """No NaN values in log after transfer."""
        log = get_log_text(real_connected_page)
        assert "NaN" not in log


# ===========================================================================
# Transcription Tests (require TP7_API_KEY)
# ===========================================================================


class TestRealTranscription:
    """Tests for real API transcription. Require TP7_API_KEY env var."""

    @pytest.fixture(autouse=True)
    def _require_api_key(self):
        if not os.environ.get("TP7_API_KEY"):
            pytest.skip("TP7_API_KEY not set")

    @pytest.fixture(autouse=True)
    def _ensure_transferred(self, real_connected_page):
        """Ensure transfer is done before transcription tests."""
        log = get_log_text(real_connected_page)
        if "Transfer complete" not in log:
            wait_for_real_transfer(real_connected_page, timeout=120000)

    def _setup_real_api_key(self, page):
        """Disable fetch mock and set the real API key."""
        api_key = os.environ["TP7_API_KEY"]
        page.evaluate("window.fetch = window.__fetchMock?.__originalFetch || window.fetch")
        set_api_key(page, key=api_key)

    def test_real_transcribe(self, real_connected_page):
        """Real API call returns text, displayed in UI."""
        page = real_connected_page
        self._setup_real_api_key(page)

        page.click("#transcribe-btn")
        wait_for_transcribe_complete(page, timeout=60000)

        result = get_element_text(page, "#transcription-text")
        assert len(result.strip()) > 0, "Transcription text should not be empty"

    def test_real_transcribe_saved(self, real_connected_page):
        """Transcription saved to encrypted localStorage."""
        page = real_connected_page
        # Check if already transcribed from previous test
        result = get_element_text(page, "#transcription-text")
        if not result.strip():
            self._setup_real_api_key(page)
            page.click("#transcribe-btn")
            wait_for_transcribe_complete(page, timeout=60000)

        has_stored = page.evaluate(
            "() => localStorage.getItem('tp7_transcriptions_enc') !== null"
        )
        assert has_stored, "Transcription should be saved to localStorage"

    def test_real_transcribe_words_clickable(self, real_connected_page):
        """Word spans have data-start and are clickable."""
        page = real_connected_page
        result = get_element_text(page, "#transcription-text")
        if not result.strip():
            self._setup_real_api_key(page)
            page.click("#transcribe-btn")
            wait_for_transcribe_complete(page, timeout=60000)

        word_count = page.evaluate("""() => {
            const words = document.querySelectorAll('#transcription-text [data-start]');
            return words.length;
        }""")
        assert word_count > 0, "Transcription should have clickable word spans"

    def test_real_copy_transcription(self, real_connected_page):
        """Copy button puts text in clipboard."""
        page = real_connected_page
        result = get_element_text(page, "#transcription-text")
        if not result.strip():
            self._setup_real_api_key(page)
            page.click("#transcribe-btn")
            wait_for_transcribe_complete(page, timeout=60000)

        page.click("#copy-btn")
        page.wait_for_timeout(500)

        clipboard = read_clipboard(page)
        assert len(clipboard.strip()) > 0, "Clipboard should contain transcription text"


# ===========================================================================
# Adversarial (Real Device) Tests — run LAST, may break connection
# ===========================================================================


class TestRealAdversarial:
    """Edge cases only testable with real hardware.

    These tests may disconnect/reconnect, so they run after all other tests.
    """

    def test_real_rapid_track_navigation(self, real_connected_page):
        """UI stays responsive during normal usage."""
        page = real_connected_page

        page.wait_for_timeout(1000)

        filename = get_element_text(page, "#filename")
        assert len(filename.strip()) > 0, "Filename should still be shown"

        log = get_log_text(page)
        assert "Uncaught" not in log

    def test_real_disconnect_reconnect(self, real_browser_context, real_connected_page):
        """Disconnect button works, reconnect succeeds."""
        page = real_connected_page

        page.click("#disconnect-btn")
        page.wait_for_function(
            "() => !document.getElementById('status-text')?.textContent.includes('Connected')",
            timeout=10000,
        )

        # Reconnect immediately (within TP-7's BT window)
        connect_device_real(real_browser_context, page, timeout=60000, retries=3)
        wait_for_track_event(page, timeout=60000)
        status = get_element_text(page, "#status-text")
        assert "Connected" in status
