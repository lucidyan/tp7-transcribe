"""Cluster C: Connection & BLE (26 tests)."""

import pytest
from tests.helpers import (
    wait_for_log, get_log_text, is_visible, is_disabled, has_class,
    get_element_text, connect_device, send_track_event,
)

START_SESSION_COUNT_JS = """() => {
    return window.__bleMock.allWrites.filter(w =>
        w.some((b, i) => b === 0x40 && i >= 5 && w[i - 2] === 0x7F)
    ).length;
}"""


def wait_for_start_session(page, count=1):
    page.wait_for_function(
        f"({START_SESSION_COUNT_JS})() >= {count}",
        timeout=10000,
    )


# --- Basic connection ---

def test_connect_triggers_request_device(page):
    page.click("#connect-btn")
    page.wait_for_function(
        "() => document.getElementById('status-text')?.textContent.includes('Connected')",
        timeout=10000,
    )
    # Wait for the full connect flow (greeting + session sends have sleep delays)
    page.wait_for_function(
        "() => window.__bleMock.allWrites.length >= 2",
        timeout=10000,
    )
    writes = page.evaluate("window.__bleMock.allWrites.length")
    assert writes >= 2


def test_connected_status_text(page):
    connect_device(page)
    text = get_element_text(page, "#status-text")
    assert "Connected via Bluetooth: TP-7" in text


def test_connected_status_class(page):
    connect_device(page)
    assert has_class(page, "#status", "connected")


def test_connect_btn_hidden(page):
    connect_device(page)
    assert has_class(page, "#connect-btn", "hidden")
    assert not has_class(page, "#disconnect-btn", "hidden")


def test_track_section_visible(page):
    connect_device(page)
    assert not has_class(page, "#track-section", "hidden")


def test_transcribe_all_enabled(page):
    connect_device(page)
    assert not is_disabled(page, "#transcribe-all-btn")


def test_browser_section_visible(page):
    connect_device(page)
    assert not has_class(page, "#browser-section", "hidden")


def test_greeting_and_session_sent(page):
    connect_device(page)
    # Wait for the full connect flow to finish (greeting + session have sleep delays)
    page.wait_for_function(
        "() => window.__bleMock.allWrites.length >= 2",
        timeout=10000,
    )
    # Check that writes contain GREETING (0x01) and START_SESSION (0x40)
    has_greeting = page.evaluate("""() => {
        return window.__bleMock.allWrites.some(w => w.some(b => b === 0x01));
    }""")
    has_session = page.evaluate("""() => {
        return window.__bleMock.allWrites.some(w =>
            w.some((b, i) => b === 0x40 && i >= 5 && w[i-2] === 0x7F)
        );
    }""")
    assert has_greeting
    assert has_session


# --- Disconnect ---

def test_disconnect_resets_status(page):
    connect_device(page)
    page.click("#disconnect-btn")
    page.wait_for_timeout(500)

    text = get_element_text(page, "#status-text")
    assert "Disconnected" in text
    assert not has_class(page, "#status", "connected")


def test_disconnect_shows_connect(page):
    connect_device(page)
    page.click("#disconnect-btn")
    page.wait_for_timeout(500)

    assert not has_class(page, "#connect-btn", "hidden")
    assert has_class(page, "#disconnect-btn", "hidden")


def test_disconnect_disables_transfer(page):
    connect_device(page)
    page.click("#disconnect-btn")
    page.wait_for_timeout(500)
    assert is_disabled(page, "#transfer-btn")


def test_disconnect_disables_batch(page):
    connect_device(page)
    page.click("#disconnect-btn")
    page.wait_for_timeout(500)
    assert is_disabled(page, "#transcribe-all-btn")


# --- TRACK_EVENT ---

def test_track_event_filename(page):
    connect_device(page)
    send_track_event(page)
    text = get_element_text(page, "#filename")
    assert "2026-02-05_174950_000.wav" in text


def test_track_event_duration(page):
    connect_device(page)
    # 48000 Hz, 480000 frames = 10 seconds
    send_track_event(page, sample_rate=48000, num_frames=480000)
    dur = get_element_text(page, "#tp7-duration")
    assert "0:10" in dur


def test_track_event_metadata(page):
    connect_device(page)
    send_track_event(page, sample_rate=48000, num_tracks=1)
    meta = get_element_text(page, "#track-meta")
    assert "48kHz" in meta
    assert "1 track" in meta


def test_track_event_enables_transfer(page):
    connect_device(page)
    send_track_event(page)
    assert not is_disabled(page, "#transfer-btn")


# --- POSITION_EVENT ---

def test_position_event_time(page):
    connect_device(page)
    send_track_event(page, sample_rate=48000, num_frames=480000)
    page.evaluate("window.__bleMock.sendPositionEvent(5000)")
    page.wait_for_timeout(200)
    text = get_element_text(page, "#tp7-current")
    assert "0:05" in text


def test_position_event_slider(page):
    connect_device(page)
    send_track_event(page, sample_rate=48000, num_frames=480000)  # 10s
    page.evaluate("window.__bleMock.sendPositionEvent(5000)")  # 5s
    page.wait_for_timeout(200)
    val = page.evaluate("parseFloat(document.getElementById('tp7-seek').value)")
    assert 40 <= val <= 60  # ~50%


# --- PLAYBACK_STATE ---

def test_playback_state_playing(page):
    connect_device(page)
    page.evaluate("window.__bleMock.sendPlaybackState(true)")
    page.wait_for_timeout(200)
    text = get_element_text(page, "#tp7-play-btn")
    assert "⏸" in text


def test_playback_state_stopped(page):
    connect_device(page)
    page.evaluate("window.__bleMock.sendPlaybackState(true)")
    page.wait_for_timeout(100)
    page.evaluate("window.__bleMock.sendPlaybackState(false)")
    page.wait_for_timeout(200)
    text = get_element_text(page, "#tp7-play-btn")
    assert "▶" in text


# --- Auto-reconnect ---

def test_auto_reconnect_triggered(page):
    connect_device(page)
    wait_for_start_session(page)
    # Trigger unintentional disconnect
    page.evaluate("window.__bleMock.triggerDisconnect()")
    page.wait_for_timeout(500)
    log = get_log_text(page)
    assert "Reconnecting (1/" in log
    assert (not is_visible(page, "#connect-btn")) or is_disabled(page, "#connect-btn")


def test_manual_connect_during_reconnect_does_not_duplicate_handshake(page):
    connect_device(page)
    wait_for_start_session(page)
    page.evaluate("window.__bleMock.resetWrites()")

    page.evaluate("window.__bleMock.triggerDisconnect()")
    wait_for_log(page, "Reconnecting (1/", timeout=5000)

    # Force the old UI race path even though the button is now hidden/disabled.
    page.evaluate("""() => {
        const btn = document.getElementById('connect-btn');
        btn.disabled = false;
        btn.classList.remove('hidden');
        btn.click();
    }""")

    page.wait_for_function(
        "() => document.getElementById('status-text')?.textContent.includes('Connected via Bluetooth: TP-7')",
        timeout=15000,
    )
    wait_for_start_session(page)
    page.wait_for_timeout(3000)
    start_sessions = page.evaluate(START_SESSION_COUNT_JS)
    assert start_sessions == 1


def test_intentional_disconnect_no_reconnect(page):
    connect_device(page)
    page.click("#disconnect-btn")
    page.wait_for_timeout(3000)  # Wait long enough for reconnect to trigger if it would
    log = get_log_text(page)
    assert "Reconnecting" not in log


def test_auto_reconnect_success(page):
    connect_device(page)
    # Trigger disconnect, mock will reconnect successfully
    page.evaluate("window.__bleMock.triggerDisconnect()")
    # Wait for reconnect cycle
    page.wait_for_function(
        "() => document.getElementById('status-text')?.textContent.includes('Connected via Bluetooth: TP-7')",
        timeout=15000,
    )
    text = get_element_text(page, "#status-text")
    assert "Connected via Bluetooth: TP-7" in text


def test_auto_reconnect_max_retries(page):
    connect_device(page)
    # Make all reconnect attempts fail
    page.evaluate("window.__bleMock.reconnectFailCount = 10")
    page.evaluate("window.__bleMock.triggerDisconnect()")
    # Wait for all 5 retries to fail
    wait_for_log(page, "Auto-reconnect failed", timeout=30000)
    log = get_log_text(page)
    assert "Auto-reconnect failed" in log


# --- Error handling ---

def test_connect_error_handled(page):
    page.evaluate("window.__bleMock.requestDeviceShouldFail = true")
    page.click("#connect-btn")
    page.wait_for_timeout(1000)
    log = get_log_text(page)
    assert "Error:" in log or "cancelled" in log.lower()


# --- Track change ---

def test_track_change_resets_transfer(page):
    connect_device(page)
    send_track_event(page, filename="2026-02-05_174950_000.wav")
    page.wait_for_timeout(200)

    # Send a different track
    send_track_event(page, filename="2026-02-06_100000_000.wav")
    page.wait_for_timeout(200)

    text = get_element_text(page, "#transfer-btn")
    assert "Transfer" in text
