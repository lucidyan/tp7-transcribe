"""Cluster P: USB MIDI transport."""

from tests.helpers import (
    wait_for_log, get_log_text, get_element_text, is_disabled,
    populate_transcriptions,
)


USB_START_SESSION_COUNT_JS = """() => {
    return window.__midiMock.allWrites.filter(w =>
        w.some((b, i) => b === 0x40 && i >= 10 && w[i - 2] === 0x7F)
    ).length;
}"""


def connect_usb(page):
    page.select_option("#transport-select", "usb")
    page.click("#connect-btn")
    page.wait_for_function(
        "() => document.getElementById('status-text')?.textContent.includes('Connected via USB MIDI')",
        timeout=10000,
    )
    page.wait_for_function("() => window.__midiMock.allWrites.length >= 2", timeout=10000)


def has_usb_command(page, command):
    return page.evaluate(
        """(command) => window.__midiMock.allWrites.some(w =>
            w.some((b, i) => b === command && i >= 10 && w[i - 2] === 0x7F)
        )""",
        command,
    )


def test_usb_connect_sends_raw_sysex_handshake(page):
    connect_usb(page)

    writes = page.evaluate("window.__midiMock.allWrites")
    assert len(writes) >= 2
    assert all(w[0] == 0xF0 for w in writes[:2])
    assert page.evaluate("window.__bleMock.allWrites.length") == 0
    assert any(w[8] == 0x01 for w in writes)
    assert page.evaluate(USB_START_SESSION_COUNT_JS) == 1
    assert "Connected via USB MIDI: TP-7 MIDI" in get_element_text(page, "#status-text")


def test_usb_track_event_enables_transfer(page):
    connect_usb(page)
    page.evaluate("""() => window.__midiMock.sendTrackEvent(
        'recordings', '2026-02-05_174950_000.wav', 48000, 480000, 1, '2026-02-05T17:49:50'
    )""")

    page.wait_for_function(
        "() => document.getElementById('filename')?.textContent.includes('2026-02-05_174950_000.wav')",
        timeout=5000,
    )
    assert not is_disabled(page, "#transfer-btn")


def test_usb_transfer_completes_from_audio_data(page):
    connect_usb(page)
    page.evaluate("""() => window.__midiMock.sendTrackEvent(
        'recordings', '2026-02-05_174950_000.wav', 48000, 480000, 1, '2026-02-05T17:49:50'
    )""")
    page.wait_for_function("() => !document.getElementById('transfer-btn').disabled", timeout=5000)

    page.click("#transfer-btn")
    wait_for_log(page, "Transfer complete", timeout=15000)

    assert has_usb_command(page, 0x46)  # REQUEST_AUDIO
    assert has_usb_command(page, 0x44)  # QUIT_FILE_TRANSFER
    assert not is_disabled(page, "#transcribe-btn")
    assert not is_disabled(page, "#download-btn")


def test_usb_playback_uses_midi_output(page):
    connect_usb(page)
    page.evaluate("window.__midiMock.resetWrites()")

    page.click("#tp7-play-btn")
    page.wait_for_timeout(200)

    assert has_usb_command(page, 0x50)  # START_PLAYBACK


def test_usb_file_browser_load_uses_midi_output(page):
    populate_transcriptions(page, {
        "recordings/saved.wav": {
            "text": "Saved transcription.",
            "words": [],
            "date": None,
            "duration": 3,
            "sampleRate": 48000,
            "numTracks": 1,
            "transcribedAt": None,
            "provider": None,
        }
    })
    page.reload(wait_until="networkidle")
    page.wait_for_function(
        "() => document.getElementById('log')?.textContent.includes('Ready')",
        timeout=10000,
    )
    connect_usb(page)
    page.evaluate("window.__midiMock.resetWrites()")

    page.click("#file-list .file-item")
    page.wait_for_timeout(300)

    assert has_usb_command(page, 0x4A)  # LOAD_FILE


def test_usb_no_tp7_port_logs_error(page):
    page.select_option("#transport-select", "usb")
    page.evaluate("window.__midiMock.noPorts = true")

    page.click("#connect-btn")
    wait_for_log(page, "No TP-7 MIDI port found", timeout=5000)

    assert "No TP-7 MIDI port found" in get_log_text(page)
    assert not page.evaluate("document.getElementById('connect-btn').classList.contains('hidden')")


def test_usb_sysex_denied_logs_error(page):
    page.select_option("#transport-select", "usb")
    page.evaluate("window.__midiMock.accessShouldFail = true")

    page.click("#connect-btn")
    wait_for_log(page, "USB MIDI access denied or SysEx unavailable", timeout=5000)

    assert "USB MIDI access denied or SysEx unavailable" in get_log_text(page)
