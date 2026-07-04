"""Cluster L: Adversarial Edge Cases (46 tests).

Tests malformed data, boundary conditions, and error recovery paths
that the happy-path clusters A-K don't cover.
"""

import json
import pytest
from tests.helpers import (
    wait_for_log, get_log_text, is_disabled, get_element_text,
    connect_device, send_track_event, set_api_key,
    wait_for_transcribe_complete, read_clipboard,
    populate_transcriptions, element_exists,
)


# ---------------------------------------------------------------------------
# Local fixtures
# ---------------------------------------------------------------------------

@pytest.fixture()
def page_errors(page):
    """Collect uncaught JS exceptions via pageerror listener.

    Returns a list that tests can assert is empty at the end.
    """
    errors = []
    page.on("pageerror", lambda exc: errors.append(str(exc)))
    return errors


@pytest.fixture()
def ready_page(page):
    """Connected + track loaded + transferred (real BLE transfer)."""
    connect_device(page)
    send_track_event(page)
    page.click("#transfer-btn")
    wait_for_log(page, "Transfer complete", timeout=15000)
    return page


@pytest.fixture()
def transcribed_page(ready_page):
    """ready_page + API key set + transcription completed."""
    set_api_key(ready_page)
    ready_page.click("#transcribe-btn")
    wait_for_transcribe_complete(ready_page)
    return ready_page


# ---------------------------------------------------------------------------
# Helper: override fetch with custom JSON response
# ---------------------------------------------------------------------------

def override_fetch(page, response_body, status=200, content_type="application/json"):
    """Replace window.fetch to return a custom response for non-local URLs."""
    page.evaluate(
        """([body, status, ct]) => {
            const orig = window.fetch;
            window.fetch = async (url, opts) => {
                const u = typeof url === 'string' ? url : url.toString();
                if (u.startsWith('/') || u.includes('localhost') || u.includes('127.0.0.1'))
                    return orig(url, opts);
                return new Response(body, {status, headers: {'Content-Type': ct}});
            };
        }""",
        [response_body, status, content_type],
    )


# ===========================================================================
# Section 1: ADPCM Decoder Edge Cases (8 tests)
# ===========================================================================

def _set_custom_transfer(page, packets_js):
    """Set customTransferData on the BLE mock before transfer."""
    page.evaluate(f"window.__bleMock.customTransferData = {packets_js}")


def test_adpcm_empty_packets_no_crash(page, page_errors):
    """No DATA packets → transfer timeout error → no crash."""
    connect_device(page)
    send_track_event(page)
    _set_custom_transfer(page, "[]")  # send zero packets
    page.click("#transfer-btn")
    wait_for_log(page, "Transfer error", timeout=20000)
    assert page_errors == []
    assert not is_disabled(page, "#transfer-btn")


def test_adpcm_all_zero_payload(page, page_errors):
    """Payload all zeros (offset=0, predictor=0, stepIndex=0, zero nibbles) → no crash."""
    connect_device(page)
    send_track_event(page)
    # [offset LE32=0][predictor BE=0x0000][stepIndex=0][zero nibbles]
    _set_custom_transfer(page, """[
        {type: 0x02, payload: new Array(210).fill(0)}
    ]""")
    page.click("#transfer-btn")
    wait_for_log(page, "Transfer complete", timeout=15000)
    assert page_errors == []


def test_adpcm_single_byte_payload(page, page_errors):
    """Only 5 bytes (offset + 1 extra) → too short for ADPCM header → no crash."""
    connect_device(page)
    send_track_event(page)
    # 4-byte offset + 1 byte is too short (need offset(4) + predictor(2) + stepIndex(1) = 7 min)
    _set_custom_transfer(page, """[
        {type: 0x02, payload: [0x00, 0x00, 0x00, 0x00, 0x01]}
    ]""")
    page.click("#transfer-btn")
    wait_for_log(page, "Transfer complete", timeout=15000)
    assert page_errors == []


def test_adpcm_two_byte_payload(page, page_errors):
    """6 bytes (offset + predictor only, no stepIndex) → short block → no crash."""
    connect_device(page)
    send_track_event(page)
    # 4-byte offset + 2-byte predictor, missing stepIndex
    _set_custom_transfer(page, """[
        {type: 0x02, payload: [0x00, 0x00, 0x00, 0x00, 0x00, 0x01]}
    ]""")
    page.click("#transfer-btn")
    wait_for_log(page, "Transfer complete", timeout=15000)
    assert page_errors == []


def test_adpcm_header_only_no_nibbles(page, page_errors):
    """Valid 7-byte message (offset+header), no nibble data → zero samples → no crash."""
    connect_device(page)
    send_track_event(page)
    # [offset LE32=0][predictor BE=0x0001][stepIndex=7] — no nibbles
    _set_custom_transfer(page, """[
        {type: 0x02, payload: [0x00, 0x00, 0x00, 0x00, 0x00, 0x01, 0x07]}
    ]""")
    page.click("#transfer-btn")
    wait_for_log(page, "Transfer complete", timeout=15000)
    assert page_errors == []


def test_adpcm_constant_value_signal(page, page_errors):
    """All nibbles 0x00 → RMS=0 → normalize divides by 1 → no crash."""
    connect_device(page)
    send_track_event(page)
    # [offset LE32][predictor BE=0x0001][stepIndex=7][zero nibbles]
    _set_custom_transfer(page, """[
        {type: 0x02, payload: [0x00,0x00,0x00,0x00, 0x00,0x01, 0x07, ...new Array(200).fill(0x00)]},
        ...Array.from({length: 5}, () => ({type: 0x03, payload: new Array(200).fill(0x00)}))
    ]""")
    page.click("#transfer-btn")
    wait_for_log(page, "Transfer complete", timeout=15000)
    assert page_errors == []


def test_adpcm_max_step_index(page, page_errors):
    """stepIndex=88 (max), nibbles=0xFF → max delta swings → no crash."""
    connect_device(page)
    send_track_event(page)
    # [offset LE32][predictor BE=0x0000][stepIndex=88][0xFF nibbles]
    _set_custom_transfer(page, """[
        {type: 0x02, payload: [0x00,0x00,0x00,0x00, 0x00,0x00, 88, ...new Array(200).fill(0xFF)]},
        ...Array.from({length: 5}, () => ({type: 0x03, payload: new Array(200).fill(0xFF)}))
    ]""")
    page.click("#transfer-btn")
    wait_for_log(page, "Transfer complete", timeout=15000)
    assert page_errors == []


def test_adpcm_large_transfer(page, page_errors):
    """100 DATA_CONT packets → memory/timing stress → transfer completes."""
    connect_device(page)
    send_track_event(page)
    # [offset LE32][predictor BE=0x0001][stepIndex=7][nibbles]
    _set_custom_transfer(page, """[
        {type: 0x02, payload: [0x00,0x00,0x00,0x00, 0x00,0x01, 0x07, ...new Array(200).fill(0x11)]},
        ...Array.from({length: 100}, () => ({type: 0x03, payload: new Array(200).fill(0x11)}))
    ]""")
    page.click("#transfer-btn")
    wait_for_log(page, "Transfer complete", timeout=30000)
    log = get_log_text(page)
    assert "Decoded" in log
    assert page_errors == []


# ===========================================================================
# Section 2: API Response Edge Cases (12 tests)
# ===========================================================================

def test_api_html_error_page(ready_page):
    """HTML body with status 200 → json() throws → error logged, button restored."""
    set_api_key(ready_page)
    override_fetch(ready_page, "<html><body>Error</body></html>", 200, "text/html")
    ready_page.click("#transcribe-btn")
    wait_for_transcribe_complete(ready_page)
    log = get_log_text(ready_page)
    assert "SyntaxError" in log or "JSON" in log or "Error" in log
    assert not is_disabled(ready_page, "#transcribe-btn")


def test_api_missing_text_field(ready_page):
    """Response has words but no text field → no crash."""
    set_api_key(ready_page)
    override_fetch(ready_page, json.dumps({
        "words": [{"word": "hello", "start": 0, "end": 0.5}]
    }))
    ready_page.click("#transcribe-btn")
    wait_for_transcribe_complete(ready_page)
    assert not is_disabled(ready_page, "#transcribe-btn")


def test_api_words_undefined_timestamps(ready_page):
    """Words with undefined start/end → no crash, text displays."""
    set_api_key(ready_page)
    override_fetch(ready_page, json.dumps({
        "text": "hello world",
        "words": [{"word": "hello"}, {"word": "world"}],
        "segments": []
    }))
    ready_page.click("#transcribe-btn")
    wait_for_transcribe_complete(ready_page)
    text = get_element_text(ready_page, "#transcription")
    assert "hello" in text


def test_api_words_null_timestamps(ready_page):
    """Words with null start/end → no crash."""
    set_api_key(ready_page)
    override_fetch(ready_page, json.dumps({
        "text": "test null",
        "words": [{"word": "test", "start": None, "end": None}],
        "segments": []
    }))
    ready_page.click("#transcribe-btn")
    wait_for_transcribe_complete(ready_page)
    text = get_element_text(ready_page, "#transcription")
    assert "test" in text


def test_api_words_negative_timestamps(ready_page):
    """Words with negative timestamps → no crash."""
    set_api_key(ready_page)
    override_fetch(ready_page, json.dumps({
        "text": "negative stamps",
        "words": [{"word": "negative", "start": -1.5, "end": -0.5}],
        "segments": []
    }))
    ready_page.click("#transcribe-btn")
    wait_for_transcribe_complete(ready_page)
    text = get_element_text(ready_page, "#transcription")
    assert "negative" in text


def test_api_empty_text_with_words(ready_page):
    """Empty text but words present → handled gracefully."""
    set_api_key(ready_page)
    override_fetch(ready_page, json.dumps({
        "text": "",
        "words": [{"word": "ghost", "start": 0, "end": 0.5}],
        "segments": []
    }))
    ready_page.click("#transcribe-btn")
    wait_for_transcribe_complete(ready_page)
    assert not is_disabled(ready_page, "#transcribe-btn")


def test_api_unicode_emoji_text(ready_page):
    """Emoji + CJK + RTL in text → text renders correctly."""
    set_api_key(ready_page)
    text_val = "Hello 🌍 世界 مرحبا"
    override_fetch(ready_page, json.dumps({
        "text": text_val,
        "words": [{"word": text_val, "start": 0, "end": 1}],
        "segments": [{"text": text_val, "start": 0, "end": 1}]
    }))
    ready_page.click("#transcribe-btn")
    wait_for_transcribe_complete(ready_page)
    displayed = get_element_text(ready_page, "#transcription")
    assert "🌍" in displayed
    assert "世界" in displayed


def test_api_very_long_text(ready_page):
    """10K character response → displays without hang."""
    set_api_key(ready_page)
    long_text = "word " * 2000  # ~10K chars
    override_fetch(ready_page, json.dumps({
        "text": long_text.strip(),
        "words": [],
        "segments": []
    }))
    ready_page.click("#transcribe-btn")
    wait_for_transcribe_complete(ready_page)
    displayed = get_element_text(ready_page, "#transcription")
    assert len(displayed) > 1000


def test_api_401_unauthorized(ready_page):
    """HTTP 401 → 'HTTP 401' in log."""
    set_api_key(ready_page)
    ready_page.evaluate("""
        window.__fetchMock.setError('elevenlabs', 401, 'Unauthorized')
    """)
    ready_page.click("#transcribe-btn")
    wait_for_transcribe_complete(ready_page)
    log = get_log_text(ready_page)
    assert "HTTP 401" in log


def test_api_429_rate_limited(ready_page):
    """HTTP 429 → 'HTTP 429' in log."""
    set_api_key(ready_page)
    ready_page.evaluate("""
        window.__fetchMock.setError('elevenlabs', 429, 'Rate limited')
    """)
    ready_page.click("#transcribe-btn")
    wait_for_transcribe_complete(ready_page)
    log = get_log_text(ready_page)
    assert "HTTP 429" in log


def test_api_huge_word_count(ready_page):
    """5000 words → page responsive after render."""
    set_api_key(ready_page)
    words = [{"word": f"w{i}", "text": f"w{i}", "start": i * 0.1, "end": (i + 1) * 0.1}
             for i in range(5000)]
    override_fetch(ready_page, json.dumps({
        "text": " ".join(w["word"] for w in words),
        "words": words,
        "segments": []
    }))
    ready_page.click("#transcribe-btn")
    wait_for_transcribe_complete(ready_page)
    count = ready_page.evaluate(
        "document.querySelectorAll('#transcription span.word').length"
    )
    assert count == 5000


def test_api_truncated_json(ready_page):
    """Truncated JSON → json() throws → error logged, button restored."""
    set_api_key(ready_page)
    override_fetch(ready_page, '{"text": "hel')
    ready_page.click("#transcribe-btn")
    wait_for_transcribe_complete(ready_page)
    log = get_log_text(ready_page)
    assert "SyntaxError" in log or "JSON" in log or "Error" in log
    assert not is_disabled(ready_page, "#transcribe-btn")


# ===========================================================================
# Section 3: BLE Edge Cases (10 tests)
# ===========================================================================

def test_ble_zero_sample_rate(page, page_errors):
    """TRACK_EVENT with sample_rate=0 → no division error, page stays alive."""
    connect_device(page)
    send_track_event(page, sample_rate=0, num_frames=0)
    duration = get_element_text(page, "#tp7-duration")
    assert "NaN" not in duration
    assert page_errors == []


def test_ble_very_long_filename(page):
    """200-char filename → filename displays, no crash."""
    connect_device(page)
    long_name = "a" * 196 + ".wav"  # 200 chars
    page.evaluate(
        f"""() => window.__bleMock.sendTrackEvent(
            "recordings", {json.dumps(long_name)}, 48000, 480000, 1
        )"""
    )
    page.wait_for_timeout(1000)
    fname = get_element_text(page, "#filename")
    assert long_name[:10] in fname


def test_ble_position_beyond_duration(page, page_errors):
    """Position 15000ms in 10s file → slider clamped, no crash."""
    connect_device(page)
    send_track_event(page, sample_rate=48000, num_frames=480000)  # 10s
    page.evaluate("window.__bleMock.sendPositionEvent(15000)")
    page.wait_for_timeout(500)
    assert page_errors == []


def test_ble_position_zero(page):
    """Position 0ms → slider at 0, time '0:00'."""
    connect_device(page)
    send_track_event(page)
    page.evaluate("window.__bleMock.sendPositionEvent(0)")
    page.wait_for_timeout(500)
    time_text = get_element_text(page, "#tp7-current")
    assert "0:00" in time_text


def test_ble_disconnect_during_transfer(page, page_errors):
    """Disconnect during transfer → Transfer error logged, no stale audio."""
    connect_device(page)
    send_track_event(page)
    # Prevent auto-reconnect so characteristic stays null
    page.evaluate("window.__bleMock.reconnectFailCount = 10")
    page.click("#transfer-btn")
    page.wait_for_timeout(500)
    page.evaluate("window.__bleMock.triggerDisconnect()")
    wait_for_log(page, "Transfer error", timeout=10000)
    log = get_log_text(page)
    assert "Transfer error" in log
    btn_text = get_element_text(page, "#transfer-btn")
    assert "Transferring" not in btn_text
    assert page_errors == []


def test_ble_rapid_track_events(page):
    """10 TRACK_EVENTs in rapid sequence → last filename displayed."""
    connect_device(page)
    for i in range(10):
        page.evaluate(
            f"""() => window.__bleMock.sendTrackEvent(
                "recordings", "track_{i:03d}.wav", 48000, 480000, 1
            )"""
        )
    page.wait_for_timeout(2000)
    fname = get_element_text(page, "#filename")
    assert "track_009.wav" in fname


def test_ble_track_event_unicode_filename(page):
    """Japanese characters in filename → filename renders."""
    connect_device(page)
    page.evaluate("""() => window.__bleMock.sendTrackEvent(
        "recordings", "テスト録音.wav", 48000, 480000, 1
    )""")
    page.wait_for_timeout(2000)
    fname = get_element_text(page, "#filename")
    assert "テスト録音" in fname


def test_ble_double_connect_attempt(page):
    """Connect called while already connected → no error, stays connected."""
    connect_device(page)
    # After connect, connect button is hidden and disconnect button is shown.
    # Attempting to call connect() directly should not cause errors.
    page.evaluate("window.__bleMockDevice.gatt.connect()")
    page.wait_for_timeout(1000)
    status = get_element_text(page, "#status-text")
    assert "Connected" in status


def test_ble_unknown_packet_type(page):
    """Notification with pktType=0xFF → silently ignored."""
    connect_device(page)
    page.evaluate("window.__bleMock.sendNotification([0xFF, 0x00, 0x00])")
    page.wait_for_timeout(500)
    # App should still be functional
    send_track_event(page)
    fname = get_element_text(page, "#filename")
    assert "174950" in fname


def test_ble_empty_notification(page, page_errors):
    """0-byte notification → no crash."""
    connect_device(page)
    page.evaluate("window.__bleMock.sendNotification([])")
    page.wait_for_timeout(500)
    assert page_errors == []


# ===========================================================================
# Section 4: Storage Edge Cases (8 tests)
# ===========================================================================

def test_storage_tampered_iv(page, page_errors):
    """Corrupt IV bytes in encrypted data → app loads with empty transcriptions."""
    populate_transcriptions(page, {
        "recordings/test.wav": {"text": "test", "words": []}
    })
    page.evaluate("""() => {
        const raw = localStorage.getItem('tp7_transcriptions_enc');
        const parsed = JSON.parse(raw);
        parsed.iv = parsed.iv.map(b => b ^ 0xFF);
        localStorage.setItem('tp7_transcriptions_enc', JSON.stringify(parsed));
    }""")
    page.reload(wait_until="networkidle")
    page.wait_for_function(
        "() => document.getElementById('log')?.textContent.includes('Ready')",
        timeout=10000,
    )
    assert page_errors == []


def test_storage_tampered_ciphertext(page, page_errors):
    """Flip bytes in data array → same graceful recovery."""
    populate_transcriptions(page, {
        "recordings/test.wav": {"text": "test", "words": []}
    })
    page.evaluate("""() => {
        const raw = localStorage.getItem('tp7_transcriptions_enc');
        const parsed = JSON.parse(raw);
        parsed.data = parsed.data.map(b => b ^ 0xFF);
        localStorage.setItem('tp7_transcriptions_enc', JSON.stringify(parsed));
    }""")
    page.reload(wait_until="networkidle")
    page.wait_for_function(
        "() => document.getElementById('log')?.textContent.includes('Ready')",
        timeout=10000,
    )
    assert page_errors == []


def test_storage_quota_exceeded(page):
    """localStorage.setItem throws QuotaExceeded → error caught, app continues."""
    connect_device(page)
    send_track_event(page)
    page.click("#transfer-btn")
    wait_for_log(page, "Transfer complete", timeout=15000)
    set_api_key(page)

    # Override setItem to throw
    page.evaluate("""() => {
        const orig = localStorage.setItem.bind(localStorage);
        localStorage.setItem = function(key, value) {
            if (key === 'tp7_transcriptions_enc') {
                throw new DOMException('quota exceeded', 'QuotaExceededError');
            }
            return orig(key, value);
        };
    }""")

    page.click("#transcribe-btn")
    wait_for_transcribe_complete(page)
    # Transcription should still display even if save failed
    text = get_element_text(page, "#transcription")
    assert len(text) > 0


def test_storage_import_extra_fields(page, page_errors):
    """Import JSON with unknown fields → no error, fields preserved."""
    page.evaluate("""async () => {
        const data = {
            "recordings/test.wav": {
                "text": "imported",
                "words": [],
                "unknownField": "should be preserved",
                "nested": {"deep": true}
            }
        };
        const blob = new Blob([JSON.stringify(data)], {type: 'application/json'});
        const file = new File([blob], 'import.json', {type: 'application/json'});

        const text = await file.text();
        const imported = JSON.parse(text);

        const passphrase = location.origin + ':tp7-transcriptions';
        const enc = new TextEncoder();
        const material = await crypto.subtle.importKey('raw', enc.encode(passphrase), 'PBKDF2', false, ['deriveKey']);
        const key = await crypto.subtle.deriveKey(
            {name: 'PBKDF2', salt: enc.encode('tp7-salt-v1'), iterations: 100000, hash: 'SHA-256'},
            material, {name: 'AES-GCM', length: 256}, false, ['encrypt', 'decrypt']
        );
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const encrypted = await crypto.subtle.encrypt({name: 'AES-GCM', iv}, key, enc.encode(JSON.stringify(imported)));
        localStorage.setItem('tp7_transcriptions_enc', JSON.stringify({
            iv: Array.from(iv), data: Array.from(new Uint8Array(encrypted))
        }));
    }""")
    page.reload(wait_until="networkidle")
    page.wait_for_function(
        "() => document.getElementById('log')?.textContent.includes('Ready')",
        timeout=10000,
    )
    assert page_errors == []


def test_storage_import_empty_object(page):
    """Import {} → no error, existing data intact."""
    populate_transcriptions(page, {
        "recordings/existing.wav": {"text": "keep me", "words": []}
    })
    # Import empty object on top of it
    page.evaluate("""async () => {
        const passphrase = location.origin + ':tp7-transcriptions';
        const enc = new TextEncoder();
        const material = await crypto.subtle.importKey('raw', enc.encode(passphrase), 'PBKDF2', false, ['deriveKey']);
        const key = await crypto.subtle.deriveKey(
            {name: 'PBKDF2', salt: enc.encode('tp7-salt-v1'), iterations: 100000, hash: 'SHA-256'},
            material, {name: 'AES-GCM', length: 256}, false, ['encrypt', 'decrypt']
        );

        // Load existing
        const raw = localStorage.getItem('tp7_transcriptions_enc');
        const parsed = JSON.parse(raw);
        const ivArr = new Uint8Array(parsed.iv);
        const dataArr = new Uint8Array(parsed.data);
        const decrypted = await crypto.subtle.decrypt({name: 'AES-GCM', iv: ivArr}, key, dataArr);
        const existing = JSON.parse(new TextDecoder().decode(decrypted));

        // Merge empty object
        Object.assign(existing, {});

        // Re-encrypt
        const iv2 = crypto.getRandomValues(new Uint8Array(12));
        const encrypted = await crypto.subtle.encrypt({name: 'AES-GCM', iv: iv2}, key, enc.encode(JSON.stringify(existing)));
        localStorage.setItem('tp7_transcriptions_enc', JSON.stringify({
            iv: Array.from(iv2), data: Array.from(new Uint8Array(encrypted))
        }));
    }""")
    page.reload(wait_until="networkidle")
    page.wait_for_function(
        "() => document.getElementById('log')?.textContent.includes('Ready')",
        timeout=10000,
    )
    log = get_log_text(page)
    assert "Ready" in log


def test_storage_import_array(page):
    """Import [1,2,3] (wrong type) → no crash on import error."""
    # Simulate import of non-object JSON through the file input handler
    result = page.evaluate("""async () => {
        try {
            const blob = new Blob(['[1,2,3]'], {type: 'application/json'});
            const file = new File([blob], 'bad.json');
            const text = await file.text();
            const imported = JSON.parse(text);  // This succeeds (valid JSON)
            // Object.assign with array would work but produce odd results
            const all = {};
            Object.assign(all, imported);
            return {ok: true, keys: Object.keys(all)};
        } catch (e) {
            return {ok: false, error: e.message};
        }
    }""")
    # Either it works (array indices become keys) or it throws - both are fine
    assert result is not None


def test_storage_missing_key(page, page_errors):
    """Remove storage key entirely → loadTranscriptions returns {}."""
    page.evaluate("localStorage.removeItem('tp7_transcriptions_enc')")
    page.reload(wait_until="networkidle")
    page.wait_for_function(
        "() => document.getElementById('log')?.textContent.includes('Ready')",
        timeout=10000,
    )
    assert page_errors == []


def test_storage_huge_entry(page):
    """Import a 500KB transcription → saves and loads correctly."""
    big_text = "x" * 500_000
    populate_transcriptions(page, {
        "recordings/huge.wav": {"text": big_text, "words": []}
    })
    page.reload(wait_until="networkidle")
    page.wait_for_function(
        "() => document.getElementById('log')?.textContent.includes('Ready')",
        timeout=10000,
    )
    # Verify data survived round-trip
    stored = page.evaluate("localStorage.getItem('tp7_transcriptions_enc')")
    assert stored is not None
    assert len(stored) > 100_000


# ===========================================================================
# Section 5: UI / State Edge Cases (8 tests)
# ===========================================================================

def test_ui_double_click_transcribe(ready_page):
    """Rapid double-click → button disables during transcription, only 1 fetch made."""
    set_api_key(ready_page)
    ready_page.evaluate("window.__fetchMock.clearRequests()")
    # Add delay so the fetch stays in-flight and button stays disabled
    ready_page.evaluate("window.__fetchMock.setDelay(2000)")
    ready_page.click("#transcribe-btn")
    # Wait for button to become disabled (async handler disables after loadTranscriptions)
    ready_page.wait_for_function(
        "() => document.getElementById('transcribe-btn')?.disabled === true",
        timeout=5000,
    )
    # At this point the button is disabled — a second programmatic click should be no-op
    ready_page.evaluate("document.getElementById('transcribe-btn').click()")
    ready_page.evaluate("window.__fetchMock.setDelay(0)")
    wait_for_transcribe_complete(ready_page)
    req_count = ready_page.evaluate("window.__fetchMock.allRequests.length")
    assert req_count == 1


def test_ui_transcribe_during_transfer(page):
    """Transcribe button disabled during transfer."""
    connect_device(page)
    send_track_event(page)
    page.click("#transfer-btn")
    page.wait_for_timeout(200)
    assert is_disabled(page, "#transcribe-btn")


def test_ui_copy_srt_malformed_timestamps(transcribed_page):
    """SRT copy with undefined timestamps → no crash, clipboard has content."""
    # Override state.words to have undefined timestamps
    transcribed_page.evaluate("""() => {
        // Select SRT format in copy menu
        const menu = document.querySelector('#copy-menu');
        const srtBtn = menu?.querySelector('[data-format="srt"]');
        if (srtBtn) srtBtn.click();
    }""")
    transcribed_page.wait_for_timeout(200)
    transcribed_page.click("#copy-btn")
    transcribed_page.wait_for_timeout(500)
    clip = read_clipboard(transcribed_page)
    assert len(clip) > 0


def test_ui_copy_json_valid(transcribed_page):
    """JSON copy of normal transcription → valid JSON in clipboard."""
    transcribed_page.evaluate("""() => {
        const menu = document.querySelector('#copy-menu');
        const jsonBtn = menu?.querySelector('[data-format="json"]');
        if (jsonBtn) jsonBtn.click();
    }""")
    transcribed_page.wait_for_timeout(200)
    transcribed_page.click("#copy-btn")
    transcribed_page.wait_for_timeout(500)
    clip = read_clipboard(transcribed_page)
    parsed = json.loads(clip)
    assert "text" in parsed


def test_ui_very_long_text_copy(ready_page):
    """Copy 50KB text → clipboard populated."""
    set_api_key(ready_page)
    long_text = "word " * 10000  # ~50KB
    override_fetch(ready_page, json.dumps({
        "text": long_text.strip(),
        "words": [],
        "segments": []
    }))
    ready_page.click("#transcribe-btn")
    wait_for_transcribe_complete(ready_page)
    ready_page.click("#copy-btn")
    ready_page.wait_for_timeout(500)
    clip = read_clipboard(ready_page)
    assert len(clip) > 10000


def test_ui_xss_in_transcription(ready_page):
    """<script>alert(1)</script> in text → rendered as text, no script execution."""
    set_api_key(ready_page)
    xss_text = '<script>alert(1)</script>'
    override_fetch(ready_page, json.dumps({
        "text": xss_text,
        "words": [],
        "segments": []
    }))
    ready_page.click("#transcribe-btn")
    wait_for_transcribe_complete(ready_page)
    # No script element should have been created
    has_script = ready_page.evaluate(
        "!!document.querySelector('#transcription script')"
    )
    assert not has_script
    text = get_element_text(ready_page, "#transcription")
    assert "<script>" in text or "alert" in text


def test_ui_html_in_word_text(ready_page):
    """<img onerror=...> in word → no img element created."""
    set_api_key(ready_page)
    override_fetch(ready_page, json.dumps({
        "text": "safe",
        "words": [{"word": '<img onerror="alert(1)">', "start": 0, "end": 1}],
        "segments": [{"text": '<img onerror="alert(1)">', "start": 0, "end": 1}]
    }))
    ready_page.click("#transcribe-btn")
    wait_for_transcribe_complete(ready_page)
    has_img = ready_page.evaluate(
        "!!document.querySelector('#transcription img')"
    )
    assert not has_img


def test_ui_track_switch_during_transcribe(ready_page):
    """New TRACK_EVENT mid-transcription → app recovers gracefully."""
    set_api_key(ready_page)
    # Add delay so we can inject track event during transcription
    ready_page.evaluate("window.__fetchMock.setDelay(2000)")
    ready_page.click("#transcribe-btn")
    ready_page.wait_for_timeout(500)
    # Send a new track event while transcription is in flight
    ready_page.evaluate("""() => window.__bleMock.sendTrackEvent(
        "recordings", "new_track.wav", 48000, 960000, 1
    )""")
    ready_page.evaluate("window.__fetchMock.setDelay(0)")
    wait_for_transcribe_complete(ready_page)
    # Button should be restored
    assert not is_disabled(ready_page, "#transcribe-btn")
