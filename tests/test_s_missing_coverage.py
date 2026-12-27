"""Cluster S: Missing Coverage — RECORDING_STATE, Greeting response, USB disconnect.

These tests cover UI paths that had zero integration-test coverage.
"""

import pytest
from tests.helpers import (
    wait_for_log, get_log_text, get_element_text, is_disabled,
    connect_device, send_track_event, has_class, is_visible,
)


# ---------------------------------------------------------------------------
# Import USB connect helper from test_p
# ---------------------------------------------------------------------------

def connect_usb(page):
    page.select_option("#transport-select", "usb")
    page.click("#connect-btn")
    page.wait_for_function(
        "() => document.getElementById('status-text')?.textContent.includes('Connected via USB MIDI')",
        timeout=10000,
    )
    page.wait_for_function("() => window.__midiMock.allWrites.length >= 2", timeout=10000)


# ===========================================================================
# Section 1: RECORDING_STATE UI path
# ===========================================================================

def test_recording_state_active_disables_controls(page):
    """RECORDING_STATE=1 → seek/stop disabled, duration shows 'REC'."""
    connect_device(page)
    send_track_event(page)

    page.evaluate("window.__bleMock.sendRecordingState(true)")
    page.wait_for_timeout(500)

    duration_text = get_element_text(page, "#tp7-duration")
    assert "REC" in duration_text
    assert is_disabled(page, "#tp7-seek")
    assert is_disabled(page, "#tp7-stop-btn")
    assert page.is_visible("#tp7-rec")


def test_recording_state_inactive_restores_controls(page):
    """RECORDING_STATE=0 after recording → seek/stop re-enabled."""
    connect_device(page)
    send_track_event(page)

    page.evaluate("window.__bleMock.sendRecordingState(true)")
    page.wait_for_timeout(300)
    page.evaluate("window.__bleMock.sendRecordingState(false)")
    page.wait_for_timeout(500)

    assert not is_disabled(page, "#tp7-seek")
    assert not is_disabled(page, "#tp7-stop-btn")
    assert page.is_hidden("#tp7-rec")


# ===========================================================================
# Section 2: Greeting response → device-info UI
# ===========================================================================

def test_greeting_response_populates_device_info(page):
    """Greeting response → #device-info shows product info."""
    connect_device(page)

    page.evaluate("""window.__bleMock.sendGreeting("product:TP-7;version:1.2.3;serial:ABC123")""")
    page.wait_for_timeout(500)

    info_text = get_element_text(page, "#device-info")
    assert "TP-7" in info_text or "1.2.3" in info_text


def test_greeting_response_hidden_on_disconnect(page):
    """Disconnect hides #device-info-section."""
    connect_device(page)
    page.evaluate("""window.__bleMock.sendGreeting("product:TP-7;version:1.0")""")
    page.wait_for_timeout(300)

    page.click("#disconnect-btn")
    page.wait_for_timeout(1000)

    visible = page.evaluate("""() => {
        const el = document.getElementById('device-info-section');
        if (!el) return false;
        return !el.classList.contains('hidden');
    }""")
    assert not visible


# ===========================================================================
# Section 3: USB disconnect path
# ===========================================================================

def test_usb_disconnect_resets_ui(page):
    """USB disconnect → status 'Disconnected', no reconnect loop, connect visible."""
    connect_usb(page)

    page.click("#disconnect-btn")
    page.wait_for_timeout(1000)

    status = get_element_text(page, "#status-text")
    assert "Disconnected" in status

    log = get_log_text(page)
    assert "Reconnecting" not in log

    connect_visible = page.evaluate(
        "!document.getElementById('connect-btn').classList.contains('hidden')"
    )
    assert connect_visible


def test_usb_disconnect_clears_midi_handler(page):
    """USB disconnect clears the MIDI input handler."""
    connect_usb(page)

    assert page.evaluate("window.__midiMock.inputHandlerAttached") is True

    page.click("#disconnect-btn")
    page.wait_for_timeout(1000)

    assert page.evaluate("window.__midiMock.inputHandlerAttached") is False
