"""Controls firmware replies and stock transfer semantics, no physical device."""
from tests.helpers import connect_device, send_track_event, wait_for_log
from tests.test_p_usb_midi import connect_usb


def writes(page, code):
    return page.evaluate("""code => __midiMock.allWrites.filter(w => w[8] === 127)
        .map(w => {
            const bytes = w.slice(9, -1), out = [];
            for (let i = 0; i < bytes.length; i += 8)
                for (let b = 0; b < 7 && i+b+1 < bytes.length; ++b)
                    out.push(bytes[i+b+1] | ((bytes[i] >> b & 1) << 7));
            return out;
        }).filter(w => w[0] === code)""", code)


def reply(page, data):
    page.evaluate("""async data => {
        const mock = window.__midiMock;
        if (data[0] === 0x49) {
            const {cmd, wrapMidiMessage} = await import('/js/lib/midi.js');
            const {handleIncoming} = await import('/js/ble.js');
            handleIncoming(wrapMidiMessage(cmd(data[0], 1, data.slice(1))));
        } else {
            const req = mock.allWrites.findLast(w => w[8] === 127 && w[10] === 0x4a);
            mock.respond(req, data);
        }
    }""", data)


def status(page, op, index=1, count=3, result=1):
    reply(page, [86, op, result, 1, 1, 0, 0, 0, index, 0, 0, 0, count, 0, 0, 0] + [0] * 12)


def wait_request(page, number):
    page.wait_for_function("n => __midiMock.allWrites.filter(w => w[10] === 74).length >= n", arg=number)


def test_usb_session_requires_confirmation(page):
    page.evaluate("__midiMock.confirmSession = false")
    page.select_option("#transport-select", "usb")
    page.click("#connect-btn")
    wait_for_log(page, "START_SESSION was not confirmed", timeout=7000)
    assert page.is_disabled("#tp7-play-btn")
    assert page.is_visible("#connect-btn")
    assert not page.evaluate("__midiMock.inputHandlerAttached")


def test_inactive_recording_and_stale_notifications(page):
    connect_device(page)
    send_track_event(page)
    page.check("#controls-firmware")
    page.evaluate("__bleMock.sendRecordingState(true)")
    for button in ("#tp7-next-btn", "#transfer-btn", "#tp7-play-btn"):
        assert page.is_disabled(button)
    page.evaluate("__bleMock.sendRecordingState(false)")
    page.evaluate("__bleMock.sendSessionActive(false)")
    assert page.is_disabled("#tp7-next-btn")
    page.click("#disconnect-btn")
    connect_usb(page)
    page.evaluate("__midiMock.sendTrackEvent('recordings','active.wav')")
    page.evaluate("__bleMock.sendTrackEvent('library','old.wav')")
    assert page.inner_text("#filename") == "recordings/active.wav"


def test_next_selects_unseen_file_and_honors_boundary(page):
    connect_usb(page)
    page.evaluate("__midiMock.sendTrackEvent('recordings','A.wav')")
    assert page.is_hidden("#tp7-next-btn")
    assert page.is_disabled("#tp7-next-btn")
    assert page.is_hidden(".device-control")
    page.check("#controls-firmware")
    assert not writes(page, 74)
    page.click("#tp7-next-btn")
    assert writes(page, 74) == [[74, 125, 1, 126]]
    status(page, 1)
    assert page.is_disabled("#transfer-btn")
    page.evaluate("__midiMock.sendTrackEvent('recordings','B.wav')")
    page.wait_for_selector("#transfer-btn:enabled")
    assert page.inner_text("#filename") == "recordings/B.wav"
    page.click("#tp7-prev-btn")
    status(page, 0, result=0)
    wait_for_log(page, "No adjacent selection")
    assert page.inner_text("#filename") == "recordings/B.wav"


def test_catalogue_does_not_navigate_and_reopens_utf8(page):
    connect_usb(page)
    page.evaluate("__midiMock.sendTrackEvent('recordings','A.wav')")
    page.check("#controls-firmware")
    page.click(".device-control summary")
    page.click('[data-remote="list"]')
    status(page, 9, 0, 2)
    names = ["A.wav", "Пример日本語🎙.wav"]
    for i, name in enumerate(names):
        wait_request(page, i + 2)
        assert writes(page, 74)[-1] == [74, 124, i, 0]
        reply(page, [87, i, 0, 0, 1, 0, 0, 0, *name.encode(), 0, *b"recordings", 0])
    assert page.inner_text("#filename") == "recordings/A.wav"
    page.locator("#device-files button").last.click()
    page.wait_for_function("n => document.querySelector('#filename').textContent === n", arg="recordings/" + names[1])
    assert writes(page, 74)[-1] == [74, *b"recordings", 0, *names[1].encode(), 0]


def test_load_timeout_does_not_assume_success(page):
    connect_usb(page)
    page.evaluate("__midiMock.sendTrackEvent('library/A','same.wav')")
    page.evaluate("__midiMock.confirmLoad = false")
    assert not page.evaluate("async () => (await import('/js/ble.js')).tp7LoadFile('library/B','same.wav')")
    assert page.inner_text("#filename") == "library/A/same.wav"
    assert page.is_enabled("#transfer-btn")


def test_excerpt_track_and_offsets(page):
    connect_usb(page)
    page.evaluate("__midiMock.sendTrackEvent('recordings','данные.wav',48000,480000,2)")
    page.select_option("#preview-track", "1")
    page.fill("#preview-start", "2")
    page.fill("#preview-length", "3")
    page.click("#transfer-btn")
    wait_for_log(page, "Transfer complete")
    assert writes(page, 67) == [[67, 1, *b"recordings", 0, *"данные.wav".encode(), 0]]
    assert writes(page, 70) == [[70, 2, 0, 0, 0, 3, 0, 0, 0]]
    assert page.evaluate("async () => (await import('/js/state.js')).state.lastWavBlob.size") == 96044
    assert page.is_disabled("#transcribe-btn")


def partial(page):
    connect_usb(page)
    page.evaluate("__midiMock.sendTrackEvent('recordings','A.wav')")
    page.evaluate("""__midiMock.customTransferData = Array.from({length:5},(_,i) =>
        [i*250&255,(i*250)>>8,0,0,0,1,7,...new Array(2000).fill(17)])""")
    page.click("#transfer-btn")
    page.evaluate("async () => { window.testState = (await import('/js/state.js')).state; }")
    try:
        page.wait_for_function("() => window.testState.transfer?.stream.count === 5", timeout=4500)
    except Exception:
        raise AssertionError(page.inner_text('#log') + str(writes(page, 70)))


def test_resume_only_keeps_whole_seconds(page):
    partial(page)
    page.click("#cancel-transfer")
    page.wait_for_selector("#resume-transfer:visible")
    assert page.is_disabled("#download-btn")
    page.evaluate("__midiMock.customTransferData = null")
    page.click("#resume-transfer")
    wait_for_log(page, "Transfer complete")
    assert writes(page, 70)[-1] == [70, 1, 0, 0, 0, 0, 0, 0, 0]
    assert page.evaluate("async () => (await import('/js/state.js')).state.lastWavBlob.size") == 320044


def test_change_during_transfer_drops_partial(page):
    partial(page)
    page.evaluate("__midiMock.sendTrackEvent('recordings','B.wav')")
    wait_for_log(page, "Selection changed during transfer")
    assert page.is_hidden("#resume-transfer")
    assert page.is_disabled("#download-btn")
    assert page.is_disabled("#transcribe-btn")
    assert len(writes(page, 70)) == 1


def test_early_complete_is_an_error(page):
    partial(page)
    reply(page, [73])
    wait_for_log(page, "Incomplete audio")
    assert page.is_disabled("#download-btn")
    assert page.is_disabled("#transcribe-btn")


def device_info(page, key=0, rate=0, armed=0):
    data = [88, key, 72, 3, 0, 2, 0, 0, 2, 8, 0, 0, 8, 0, 0, 1]
    data += [0] * 4 + [120, 0, 0, 0, 3, 0, 0, 0]
    data += [1, 0, rate, 70, 0, 0, 1, 10, 20, 30, 0, 0, 0, armed, 0, 1]
    reply(page, data)


def test_recorder_info_explicit_rate_and_arm_lock(page):
    connect_usb(page)
    page.evaluate("__midiMock.sendTrackEvent('recordings','A.wav')")
    page.check("#controls-firmware")
    page.click(".device-control summary")
    assert not writes(page, 74)
    page.click("#read-info")
    assert writes(page, 74) == [[74, 123, 0, 0]]
    device_info(page)
    page.wait_for_selector("#recorder-options:visible")
    assert 'Battery 72%' in page.inner_text('#recorder-info')
    assert '120 BPM' in page.inner_text('#recorder-info')
    page.select_option("#record-rate", index=1)
    assert len(writes(page, 74)) == 1
    page.click("#apply-recorder")
    wait_request(page, 2)
    assert writes(page, 74)[-1] == [74, 123, 0, 0]
    device_info(page)
    wait_request(page, 3)
    assert writes(page, 74)[-1] == [74, 123, 24, 1]
    device_info(page, key=24, rate=1)
    wait_for_log(page, "Recorder confirmed rate change")
    page.click("#read-info")
    device_info(page, rate=1, armed=1)
    assert page.is_disabled("#apply-recorder")
    assert len(writes(page, 74)) == 4


def test_cue_and_bar_jump_use_file_rate_and_tempo(page):
    connect_usb(page)
    page.evaluate("__midiMock.sendTrackEvent('recordings','A.wav')")
    page.check("#controls-firmware")
    page.click(".device-control summary")
    page.click("#read-cues")
    device_info(page)
    wait_request(page, 2)
    assert writes(page, 74)[-1] == [74, 122, 0, 0]
    reply(page, [89, 0, 1, 64, 128, 187, 0, 0])  # 48,000 samples
    page.click("#cue-list button")
    assert writes(page, 76)[-1] == [76, 232, 3, 0, 0]
    page.click('[data-bars="1"]')
    assert writes(page, 76)[-1] == [76, 208, 7, 0, 0]
    page.evaluate("__midiMock.sendTrackEvent('recordings','B.wav')")
    assert page.is_disabled('[data-bars="1"]')
    assert page.locator('#cue-list button').count() == 0


def test_original_download_and_native_channel(page):
    import hashlib
    import io
    import struct
    import wave
    audio = io.BytesIO()
    with wave.open(audio, 'wb') as wav:
        wav.setparams((2, 2, 96000, 0, "NONE", ""))
        wav.writeframes(struct.pack('<hh', -12345, 23456) * 1000)
    data = audio.getvalue()
    page.click('#original-options summary')
    page.set_input_files('#original-file', {'name': 'Тест.wav', 'mimeType': 'audio/wav', 'buffer': data})
    page.wait_for_function("hash => document.querySelector('#original-info').textContent.includes(hash)",
                           arg=hashlib.sha256(data).hexdigest())
    with page.expect_download() as original:
        page.click('#original-save')
    assert original.value.path().read_bytes() == data
    page.select_option('#original-channels', '1')
    with page.expect_download() as right:
        page.click('#original-export')
    with wave.open(str(right.value.path()), 'rb') as pcm:
        assert (pcm.getnchannels(), pcm.getframerate()) == (1, 96000)
        assert pcm.readframes(1000) == struct.pack('<h', 23456) * 1000
    assert not page.evaluate("__midiMock.allWrites.length + __bleMock.allWrites.length")


def test_session_only_accepts_matched_firmware_reply(page):
    page.evaluate("__midiMock.confirmSession = false")
    page.select_option("#transport-select", "usb")
    page.click("#connect-btn")
    page.wait_for_function("() => __midiMock.allWrites.some(w => w[10] === 0x40)")
    page.evaluate("""() => {
        const mock = window.__midiMock;
        const req = mock.allWrites.find(w => w[10] === 0x40);
        const wrong = req.slice();
        wrong[7] ^= 4;
        mock.respond(wrong, [0x42, 1]);
        const wrongOuter = req.slice();
        wrongOuter[8] = 1;
        mock.respond(wrongOuter, [], 1);
    }""")
    assert not page.evaluate("async () => (await import('/js/state.js')).state.sessionActive")
    page.evaluate("""() => {
        const req = __midiMock.allWrites.find(w => w[10] === 0x40);
        __midiMock.respond(req, [0x42, 1]);
        __midiMock.respond(req, [0x42, 0]);
    }""")
    page.wait_for_function("() => document.querySelector('#status-text').textContent.includes('Connected via USB MIDI')")
    assert page.evaluate("async () => (await import('/js/state.js')).state.sessionActive")


def test_waits_for_matching_open_before_streaming(page):
    connect_usb(page)
    page.evaluate("__midiMock.sendTrackEvent('recordings','range.wav')")
    page.evaluate("__midiMock.openDelay = 1700")
    page.click("#transfer-btn")
    page.wait_for_function("() => __midiMock.allWrites.some(w => w[10] === 0x43)")
    page.evaluate("""() => {
        const old = __midiMock.allWrites.find(w => w[10] === 0x43).slice();
        old[7] ^= 8;
        __midiMock.respond(old, [0x45, 1]);
    }""")
    page.wait_for_timeout(1150)
    assert not writes(page, 0x46)
    wait_for_log(page, "Transfer complete")
    assert len(writes(page, 0x46)) == 1


def test_refused_open_does_not_request_or_abort_audio(page):
    connect_device(page)
    send_track_event(page)
    page.evaluate("__bleMock.openStatus = 1")
    page.click("#transfer-btn")
    wait_for_log(page, "ENTER_FILE_TRANSFER refused", timeout=3000)
    codes = page.evaluate("""() => __bleMock.allWrites
        .map(w => w.slice(3)).filter(w => w[8] === 127).map(w => w[10])""")
    assert 0x43 in codes
    assert all(op not in codes for op in (0x46, 0x48, 0x44))


def test_cancel_pending_open_closes_without_starting_stream(page):
    connect_usb(page)
    page.evaluate("__midiMock.sendTrackEvent('recordings','cancel.wav')")
    page.evaluate("__midiMock.openDelay = 450")
    page.click("#transfer-btn")
    page.click("#cancel-transfer")
    wait_for_log(page, "Transfer error")
    assert len(writes(page, 0x44)) == 1
    assert not writes(page, 0x46)
    assert not writes(page, 0x48)


def test_unplug_during_file_open_does_not_request_audio(page):
    connect_device(page)
    send_track_event(page)
    page.evaluate("__bleMock.openDelay = 1600")
    page.click("#transfer-btn")
    page.click("#disconnect-btn")
    wait_for_log(page, "Transfer error")
    assert not page.evaluate("() => __bleMock.allWrites.some(w => w[3 + 10] === 0x46)")


def test_named_load_needs_both_reply_and_matching_track(page):
    connect_usb(page)
    page.evaluate("__midiMock.sendTrackEvent('recordings','first.wav')")
    page.evaluate("""async () => {
        __midiMock.confirmLoad = false;
        const {tp7LoadFile} = await import('/js/ble.js');
        window.loadResult = tp7LoadFile('recordings', 'second.wav');
    }""")
    request = page.evaluate("() => __midiMock.allWrites.findLast(w => w[10] === 0x4a)")
    page.evaluate("__midiMock.sendTrackEvent('recordings','second.wav')")
    assert page.evaluate("async () => (await import('/js/state.js')).state.selectionPending")
    page.evaluate("w => __midiMock.respond(w, [])", request)
    assert page.evaluate("() => window.loadResult")


def test_mismatched_request_cannot_stop_or_seek_the_player(page):
    connect_usb(page)
    page.evaluate("__midiMock.sendTrackEvent('recordings','track.wav')")
    page.click("#tp7-play-btn")
    page.wait_for_function("() => document.querySelector('#tp7-play-btn').textContent === '⏸'")
    page.evaluate("""() => {
        const done = __midiMock.allWrites.findLast(w => w[10] === 0x50);
        __midiMock.respond(done, [0x4e, 0]);
        __midiMock.respond(done, [0x4d, 0xb8, 0x0b, 0, 0]);
    }""")
    assert page.evaluate("async () => (await import('/js/state.js')).state.tp7Playing")
    assert page.evaluate("async () => (await import('/js/state.js')).state.tp7CurrentPosition") == 0


def test_delayed_ble_greeting_precedes_session_and_keeps_file_identity(page):
    page.evaluate("""() => {
        __bleMock.greetingDelay = 550;
        __bleMock.greetingText = 'product:TP-7;serial:TEST-22';
    }""")
    page.click("#connect-btn")
    page.wait_for_function("() => __bleMock.allWrites.some(w => w[3 + 8] === 1)")
    page.wait_for_timeout(250)
    assert not page.evaluate("() => __bleMock.allWrites.some(w => w[3 + 10] === 64)")
    page.wait_for_selector("#disconnect-btn:visible")
    send_track_event(page)
    selection = page.evaluate("async () => (await import('/js/state.js')).state.selection")
    assert page.evaluate("async () => (await import('/js/state.js')).state.recorderSerial") == "serial:TEST-22"
    page.click("#disconnect-btn")
    connect_device(page)
    send_track_event(page)
    assert page.evaluate("async () => (await import('/js/state.js')).state.selection") == selection


def test_expired_request_never_leaves_the_bluetooth_write_queue(page):
    connect_device(page)
    result = page.evaluate("""async () => {
        const {sendSysex, requestReply} = await import('/js/ble.js');
        const {cmd, nextRid} = await import('/js/lib/midi.js');
        const port = __bleMockCharacteristic;
        const send = port.writeValueWithoutResponse.bind(port);
        let started, release;
        const startedWriting = new Promise(done => started = done);
        const unblock = new Promise(done => release = done);
        port.writeValueWithoutResponse = async bytes => {
            started(); await unblock; return send(bytes);
        };
        __bleMock.resetWrites();
        const first = sendSysex(cmd(0x4c, nextRid(), [0, 0, 0, 0]));
        await startedWriting;
        const error = await requestReply(cmd(0x43, nextRid()), 'Queued open', () => true, 40)
            .then(() => null, e => ({sent: e.sent, message: e.message}));
        release(); await first;
        await new Promise(done => setTimeout(done, 30));
        return [error, __bleMock.allWrites.map(w => w[3 + 10])];
    }""")
    assert result == [{"sent": False, "message": "Queued open was not confirmed"}, [0x4c]]
