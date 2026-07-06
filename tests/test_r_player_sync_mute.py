"""Cluster R: player↔preview seek sync + TP-7 player mute.

Behaviours:
  1. When the device (player) and our preview play together, a seek ON the device
     (a POSITION_EVENT jump) drags the preview audio back into sync.
  2. A second toggle silences the TP-7's own playback. MUTE_TRACKS is undocumented
     and doesn't silence normal playback, so "mute" suppresses device playback: while
     muted the app never drives the device (no START/STOP/SEEK reaches it) and the
     browser preview is the player. Muting mid-play stops the device.
  3. Both toggles behave identically (🔊 audible / 🔇 muted, accent when on) and you
     can't turn off BOTH — the sole remaining audible source is locked.
"""

import pytest
from tests.helpers import connect_device, send_track_event, wait_for_log, is_disabled

START_PLAYBACK = 0x50
STOP_PLAYBACK = 0x51
SET_POSITION = 0x4C

# Count product-specific command writes (cmd byte preceded by PRODUCT_SPECIFIC 0x7F at i-2).
PS_CMD_COUNT = """(target) => {
    let n = 0;
    for (const w of window.__bleMock.allWrites) {
        for (let i = 2; i < w.length - 1; i++) {
            if (w[i] === target && w[i - 2] === 0x7F) n++;
        }
    }
    return n;
}"""


def ico(page, selector):
    return page.evaluate(f"document.querySelector('{selector} .ico').textContent")


@pytest.fixture()
def ready_page(page):
    """Connected + track loaded + transferred (toggles live)."""
    connect_device(page)
    send_track_event(page)
    page.click("#transfer-btn")
    wait_for_log(page, "Transfer complete", timeout=15000)
    return page


def test_toggles_disabled_until_transfer(page):
    """Both toggles are disabled until audio is transferred."""
    connect_device(page)
    send_track_event(page)
    assert is_disabled(page, "#preview-btn")
    assert is_disabled(page, "#device-mute-btn")

    page.click("#transfer-btn")
    wait_for_log(page, "Transfer complete", timeout=15000)
    # Device is the sole audible source by default → preview can be enabled,
    # but the device toggle is locked (muting it would leave nothing).
    assert not is_disabled(page, "#preview-btn")
    assert is_disabled(page, "#device-mute-btn")


def test_cannot_mute_both_sources(ready_page):
    """The last audible source is always locked, so both can never be off."""
    # Default: device on (sole) → device locked, preview free.
    assert is_disabled(ready_page, "#device-mute-btn")
    assert not is_disabled(ready_page, "#preview-btn")

    # Enable preview → both on → both free.
    ready_page.click("#preview-btn")
    assert not is_disabled(ready_page, "#device-mute-btn")
    assert not is_disabled(ready_page, "#preview-btn")

    # Mute the device → preview is now sole → preview locked, device free.
    ready_page.click("#device-mute-btn")
    wait_for_log(ready_page, "TP-7 player muted")
    assert is_disabled(ready_page, "#preview-btn")
    assert not is_disabled(ready_page, "#device-mute-btn")

    # Unmute the device → both on again → both free (lock released).
    ready_page.click("#device-mute-btn")
    wait_for_log(ready_page, "TP-7 player unmuted")
    assert not is_disabled(ready_page, "#preview-btn")
    assert not is_disabled(ready_page, "#device-mute-btn")


def test_player_mute_stops_device_when_playing(ready_page):
    """Muting mid-playback stops the device (STOP_PLAYBACK) so it goes silent."""
    ready_page.click("#preview-btn")     # enable preview so the device can be muted
    ready_page.click("#tp7-play-btn")    # device starts playing
    assert ready_page.evaluate(PS_CMD_COUNT, START_PLAYBACK) >= 1

    stops_before = ready_page.evaluate(PS_CMD_COUNT, STOP_PLAYBACK)
    ready_page.click("#device-mute-btn")
    wait_for_log(ready_page, "TP-7 player muted")

    assert ready_page.evaluate(PS_CMD_COUNT, STOP_PLAYBACK) > stops_before  # device silenced
    assert ico(ready_page, "#device-mute-btn") == "🔇"
    # Our transport stays "playing" (preview keeps going); device is just silent.
    assert ready_page.evaluate("document.getElementById('tp7-play-btn').textContent") == "⏸"


def test_player_mute_suppresses_device_playback(ready_page):
    """While muted, pressing Play does NOT command the device (browser-only playback)."""
    ready_page.click("#preview-btn")     # enable preview so the device can be muted
    ready_page.click("#device-mute-btn")  # mute while idle
    wait_for_log(ready_page, "TP-7 player muted")

    starts_before = ready_page.evaluate(PS_CMD_COUNT, START_PLAYBACK)
    ready_page.click("#tp7-play-btn")

    assert ready_page.evaluate(PS_CMD_COUNT, START_PLAYBACK) == starts_before  # device not started
    assert ready_page.evaluate("document.getElementById('tp7-play-btn').textContent") == "⏸"


def test_device_seek_resyncs_preview(ready_page):
    """A position jump from the device snaps the playing preview back into sync."""
    # Device + preview both playing.
    ready_page.evaluate("window.__bleMock.sendPlaybackState(true)")
    ready_page.click("#preview-btn")  # preview ON → audio plays (tp7 is playing)
    ready_page.evaluate("window.__audioMock.setDuration(20)")

    # Preview has played on to ~8s; device is roughly there too.
    ready_page.evaluate("window.__audioMock.simulateTimeUpdate(8)")
    assert ready_page.evaluate("window.__audioMock.currentInstance.paused") is False

    # User seeks ON the device back to 2s → preview must follow, not keep playing at 8s.
    ready_page.evaluate("window.__bleMock.sendPositionEvent(2000)")
    pos = ready_page.evaluate("window.__audioMock.currentInstance.currentTime")
    assert abs(pos - 2.0) < 0.1


def test_ring_hold_pauses_and_resumes_preview(ready_page):
    """Holding the ring (device position stops advancing) pauses the preview; releasing resumes."""
    ready_page.evaluate("window.__bleMock.sendPlaybackState(true)")
    ready_page.click("#preview-btn")
    ready_page.evaluate("window.__audioMock.setDuration(20)")

    ready_page.evaluate("window.__bleMock.sendPositionEvent(5000)")  # baseline
    assert ready_page.evaluate("window.__audioMock.currentInstance.paused") is False

    # Hold detection needs two time-spaced stalled samples (anti-flap for bursty BLE)
    ready_page.wait_for_timeout(500)
    ready_page.evaluate("window.__bleMock.sendPositionEvent(5000)")  # held: same position
    ready_page.wait_for_timeout(500)
    ready_page.evaluate("window.__bleMock.sendPositionEvent(5000)")  # still held
    assert ready_page.evaluate("window.__audioMock.currentInstance.paused") is True

    ready_page.wait_for_timeout(500)
    ready_page.evaluate("window.__bleMock.sendPositionEvent(5600)")  # released: advancing
    assert ready_page.evaluate("window.__audioMock.currentInstance.paused") is False


def test_ring_scrub_follows_even_when_muted(ready_page):
    """With the TP-7 muted, scrubbing the ring still steers the browser preview."""
    ready_page.click("#preview-btn")     # enable preview so device can be muted
    ready_page.click("#tp7-play-btn")    # both playing
    ready_page.click("#device-mute-btn")  # mute device → browser is the player
    wait_for_log(ready_page, "TP-7 player muted")

    ready_page.evaluate("window.__audioMock.setDuration(20)")
    ready_page.evaluate("window.__audioMock.simulateTimeUpdate(8)")
    ready_page.evaluate("window.__bleMock.sendPositionEvent(2000)")  # scrub on the ring
    pos = ready_page.evaluate("window.__audioMock.currentInstance.currentTime")
    assert abs(pos - 2.0) < 0.1


def test_ring_hold_pauses_when_muted(ready_page):
    """Holding the ring pauses the preview even when the TP-7 is muted (browser is player)."""
    ready_page.click("#preview-btn")
    ready_page.click("#tp7-play-btn")
    ready_page.click("#device-mute-btn")
    wait_for_log(ready_page, "TP-7 player muted")
    ready_page.evaluate("window.__audioMock.setDuration(20)")

    ready_page.evaluate("window.__bleMock.sendPositionEvent(5000)")  # baseline
    ready_page.wait_for_timeout(500)
    ready_page.evaluate("window.__bleMock.sendPositionEvent(5000)")  # held (stall 1)
    ready_page.wait_for_timeout(500)
    ready_page.evaluate("window.__bleMock.sendPositionEvent(5000)")  # held (stall 2)
    assert ready_page.evaluate("window.__audioMock.currentInstance.paused") is True


def test_unmute_resumes_device_in_sync(ready_page):
    """Unmuting while playing resumes the device: re-seek to current position + START."""
    ready_page.click("#preview-btn")      # enable preview so device can be muted
    ready_page.click("#tp7-play-btn")     # device playing
    ready_page.click("#device-mute-btn")  # mute → STOP
    wait_for_log(ready_page, "TP-7 player muted")

    starts_before = ready_page.evaluate(PS_CMD_COUNT, START_PLAYBACK)
    seeks_before = ready_page.evaluate(PS_CMD_COUNT, SET_POSITION)
    ready_page.click("#device-mute-btn")  # unmute → SET_POSITION + START
    wait_for_log(ready_page, "TP-7 player unmuted")

    assert ready_page.evaluate(PS_CMD_COUNT, START_PLAYBACK) > starts_before  # device resumed
    assert ready_page.evaluate(PS_CMD_COUNT, SET_POSITION) > seeks_before     # re-synced position


def test_muted_stop_and_seek_skip_device(ready_page):
    """While muted, Stop and slider-seek drive only the browser, never the device."""
    ready_page.click("#preview-btn")      # enable preview
    ready_page.click("#device-mute-btn")  # mute while idle (no STOP yet)
    wait_for_log(ready_page, "TP-7 player muted")

    stops_before = ready_page.evaluate(PS_CMD_COUNT, STOP_PLAYBACK)
    seeks_before = ready_page.evaluate(PS_CMD_COUNT, SET_POSITION)

    ready_page.click("#tp7-stop-btn")
    ready_page.evaluate("""() => {
        const s = document.getElementById('tp7-seek');
        s.value = 50;
        s.dispatchEvent(new Event('change', { bubbles: true }));
    }""")
    ready_page.wait_for_timeout(150)

    assert ready_page.evaluate(PS_CMD_COUNT, STOP_PLAYBACK) == stops_before  # device not stopped
    assert ready_page.evaluate(PS_CMD_COUNT, SET_POSITION) == seeks_before   # device not seeked


def test_muted_ignores_device_playback_state(ready_page):
    """While muted, an incoming PLAYBACK_STATE from the device doesn't disturb the browser."""
    ready_page.click("#preview-btn")
    ready_page.click("#tp7-play-btn")     # preview playing
    ready_page.click("#device-mute-btn")  # mute → browser is the player
    wait_for_log(ready_page, "TP-7 player muted")
    assert ready_page.evaluate("window.__audioMock.currentInstance.paused") is False

    ready_page.evaluate("window.__bleMock.sendPlaybackState(false)")  # device reports 'stopped'
    ready_page.wait_for_timeout(100)
    assert ready_page.evaluate("window.__audioMock.currentInstance.paused") is False
    assert ready_page.evaluate("document.getElementById('tp7-play-btn').textContent") == "⏸"


def test_track_change_resets_toggles(ready_page):
    """Switching to a different track on the device resets both toggles (and re-locks them)."""
    ready_page.click("#preview-btn")
    assert not is_disabled(ready_page, "#device-mute-btn")

    send_track_event(ready_page, filename="2026-05-26_000000_000.wav")

    assert is_disabled(ready_page, "#preview-btn")
    assert is_disabled(ready_page, "#device-mute-btn")
    assert ico(ready_page, "#preview-btn") == "🔇"
    assert ico(ready_page, "#device-mute-btn") == "🔊"
