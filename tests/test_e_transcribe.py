"""Cluster E: Transcription API & Display (22 tests)."""

import json
import pytest
from tests.helpers import (
    wait_for_log, get_log_text, is_disabled, has_class,
    get_element_text, connect_device, send_track_event, set_api_key,
    element_exists, wait_for_transcribe_complete,
)


@pytest.fixture()
def ready_page(page):
    """Connected + track loaded + transferred."""
    connect_device(page)
    send_track_event(page)
    page.click("#transfer-btn")
    wait_for_log(page, "Transfer complete", timeout=15000)
    return page


def test_transcribe_without_transfer(page):
    connect_device(page)
    send_track_event(page)
    # Enable transcribe btn manually to test the handler check
    page.evaluate("document.getElementById('transcribe-btn').disabled = false")
    page.click("#transcribe-btn")
    page.wait_for_timeout(500)
    log = get_log_text(page)
    assert "Transfer audio first" in log


def test_transcribe_without_api_key(ready_page):
    ready_page.click("#transcribe-btn")
    ready_page.wait_for_timeout(1000)
    log = get_log_text(ready_page)
    assert "Enter API key" in log or "API key" in log
    # Settings should expand
    assert not has_class(ready_page, "#settingsBlock", "collapsed")


def test_transcribe_triggers_fetch(ready_page):
    set_api_key(ready_page)
    ready_page.evaluate("window.__fetchMock.clearRequests()")
    ready_page.click("#transcribe-btn")
    wait_for_transcribe_complete(ready_page)
    has_req = ready_page.evaluate("window.__fetchMock.allRequests.length > 0")
    assert has_req
    url = ready_page.evaluate("window.__fetchMock.lastRequest?.url || ''")
    assert "elevenlabs" in url or "speech-to-text" in url


def test_transcribe_correct_headers(ready_page):
    set_api_key(ready_page, "test-key-123")
    ready_page.evaluate("window.__fetchMock.clearRequests()")
    ready_page.click("#transcribe-btn")
    wait_for_transcribe_complete(ready_page)
    headers = ready_page.evaluate("window.__fetchMock.lastRequest?.headers || {}")
    assert "xi-api-key" in headers


def test_transcribe_blocks_remote_http_endpoint(ready_page):
    set_api_key(ready_page, "test-key-123")
    ready_page.evaluate("""() => {
        document.getElementById('endpoint').value = 'http://evil.example/transcribe';
        window.__fetchMock.clearRequests();
    }""")

    ready_page.click("#transcribe-btn")
    wait_for_transcribe_complete(ready_page)

    assert ready_page.evaluate("window.__fetchMock.allRequests.length") == 0
    assert "Refusing to send API key" in get_log_text(ready_page)


def test_transcribe_disables_fetch_redirects(ready_page):
    set_api_key(ready_page, "test-key-123")
    ready_page.evaluate("window.__fetchMock.clearRequests()")
    ready_page.click("#transcribe-btn")
    wait_for_transcribe_complete(ready_page)
    redirect = ready_page.evaluate("window.__fetchMock.lastRequest?.redirect")
    assert redirect == "error"


def test_transcribe_sends_formdata(ready_page):
    set_api_key(ready_page)
    ready_page.evaluate("window.__fetchMock.clearRequests()")
    ready_page.click("#transcribe-btn")
    wait_for_transcribe_complete(ready_page)
    entries = ready_page.evaluate("window.__fetchMock.lastRequest?.bodyEntries || {}")
    assert "file" in entries


def test_transcribe_sends_params(ready_page):
    set_api_key(ready_page)
    ready_page.evaluate("window.__fetchMock.clearRequests()")
    ready_page.click("#transcribe-btn")
    wait_for_transcribe_complete(ready_page)
    entries = ready_page.evaluate("window.__fetchMock.lastRequest?.bodyEntries || {}")
    assert "model_id" in entries or "model" in entries


def test_elapsed_counter(ready_page):
    set_api_key(ready_page)
    # Add delay to fetch mock so we can observe elapsed counter
    ready_page.evaluate("window.__fetchMock.setDelay(2000)")
    ready_page.click("#transcribe-btn")
    ready_page.wait_for_timeout(1200)
    text = get_element_text(ready_page, "#transcribe-btn")
    assert "s" in text  # e.g. "1s." or "2s.."
    # Wait for completion
    ready_page.evaluate("window.__fetchMock.setDelay(0)")
    ready_page.wait_for_function(
        "() => { const b = document.getElementById('transcribe-btn'); return !b.disabled && b.textContent === 'Transcribe'; }",
        timeout=15000,
    )


def test_displays_segments(ready_page):
    set_api_key(ready_page)
    ready_page.click("#transcribe-btn")
    wait_for_transcribe_complete(ready_page)
    count = ready_page.evaluate(
        "document.querySelectorAll('#transcription span.word.segment').length"
    )
    assert count == 2  # default mock has 2 segments


def test_words_are_clickable_spans(ready_page):
    set_api_key(ready_page)
    ready_page.click("#transcribe-btn")
    wait_for_transcribe_complete(ready_page)
    spans = ready_page.evaluate("""
        Array.from(document.querySelectorAll('#transcription span.word'))
            .map(s => ({text: s.textContent.trim(), start: s.dataset.start}))
    """)
    assert len(spans) >= 2
    assert spans[0]["start"] is not None


def test_word_fallback(ready_page):
    """When no segments, words are displayed as span.word (no .segment)."""
    set_api_key(ready_page)
    # Override mock to return only words, no segments
    ready_page.evaluate("""() => {
        const orig = window.fetch;
        window.fetch = async (url, opts) => {
            if (typeof url === 'string' && !url.includes('localhost')) {
                return new Response(JSON.stringify({
                    text: 'fallback words',
                    words: [{word: 'fallback', start: 0, end: 0.5}, {word: 'words', start: 0.5, end: 1}],
                    segments: []
                }), {status: 200, headers: {'Content-Type': 'application/json'}});
            }
            return orig(url, opts);
        };
    }""")
    ready_page.click("#transcribe-btn")
    wait_for_transcribe_complete(ready_page)
    word_spans = ready_page.evaluate(
        "document.querySelectorAll('#transcription span.word:not(.segment)').length"
    )
    assert word_spans >= 2


def test_plain_text_fallback(ready_page):
    """When no words/segments, plain text is shown."""
    set_api_key(ready_page)
    ready_page.evaluate("""() => {
        const orig = window.fetch;
        window.fetch = async (url, opts) => {
            if (typeof url === 'string' && !url.includes('localhost')) {
                return new Response(JSON.stringify({
                    text: 'plain text only',
                    words: [],
                    segments: []
                }), {status: 200, headers: {'Content-Type': 'application/json'}});
            }
            return orig(url, opts);
        };
    }""")
    ready_page.click("#transcribe-btn")
    wait_for_transcribe_complete(ready_page)
    text = get_element_text(ready_page, "#transcription")
    assert "plain text only" in text


def test_result_section_visible(ready_page):
    set_api_key(ready_page)
    ready_page.click("#transcribe-btn")
    wait_for_transcribe_complete(ready_page)
    assert not has_class(ready_page, "#result-section", "hidden")


def test_provider_meta_displayed(ready_page):
    set_api_key(ready_page)
    ready_page.click("#transcribe-btn")
    wait_for_transcribe_complete(ready_page)
    ready_page.wait_for_timeout(200)
    meta = ready_page.evaluate(
        "document.getElementById('provider-meta')?.textContent || ''"
    )
    assert "ElevenLabs" in meta


def test_retranscribe_confirmation(ready_page):
    """Second transcription triggers confirm dialog."""
    set_api_key(ready_page)

    # First transcription
    ready_page.click("#transcribe-btn")
    wait_for_transcribe_complete(ready_page)

    # Set up dialog handler
    dialog_fired = {"value": False}

    def on_dialog(dialog):
        dialog_fired["value"] = True
        dialog.accept()

    ready_page.on("dialog", on_dialog)

    # Second transcription
    ready_page.click("#transcribe-btn")
    wait_for_transcribe_complete(ready_page)
    assert dialog_fired["value"]


def test_retranscribe_cancel(ready_page):
    """Dismissing confirm prevents new transcription."""
    set_api_key(ready_page)

    ready_page.click("#transcribe-btn")
    wait_for_transcribe_complete(ready_page)

    ready_page.evaluate("window.__fetchMock.clearRequests()")
    ready_page.on("dialog", lambda d: d.dismiss())

    ready_page.click("#transcribe-btn")
    ready_page.wait_for_timeout(1000)

    req_count = ready_page.evaluate("window.__fetchMock.allRequests.length")
    assert req_count == 0


def test_saved_to_storage(ready_page):
    set_api_key(ready_page)
    ready_page.click("#transcribe-btn")
    wait_for_transcribe_complete(ready_page)
    enc = ready_page.evaluate("localStorage.getItem('tp7_transcriptions_enc')")
    assert enc is not None
    parsed = json.loads(enc)
    assert "iv" in parsed and "data" in parsed


def test_api_error_handled(ready_page):
    set_api_key(ready_page)
    ready_page.evaluate("""
        window.__fetchMock.setError('elevenlabs', 500, 'Internal Server Error')
    """)
    ready_page.click("#transcribe-btn")
    wait_for_transcribe_complete(ready_page)
    log = get_log_text(ready_page)
    assert "HTTP 500" in log


def test_network_error_handled(ready_page):
    set_api_key(ready_page)
    ready_page.evaluate("""
        window.__fetchMock.setNetworkError('elevenlabs', 'Failed to fetch')
    """)
    ready_page.click("#transcribe-btn")
    wait_for_transcribe_complete(ready_page)
    log = get_log_text(ready_page)
    assert "Network error" in log or "Failed to fetch" in log


def test_button_restored_after_error(ready_page):
    set_api_key(ready_page)
    ready_page.evaluate("""
        window.__fetchMock.setError('elevenlabs', 500, 'fail')
    """)
    ready_page.click("#transcribe-btn")
    wait_for_transcribe_complete(ready_page)
    text = get_element_text(ready_page, "#transcribe-btn")
    assert text == "Transcribe"
    assert not is_disabled(ready_page, "#transcribe-btn")


def test_button_restored_after_success(ready_page):
    set_api_key(ready_page)
    ready_page.click("#transcribe-btn")
    wait_for_transcribe_complete(ready_page)
    text = get_element_text(ready_page, "#transcribe-btn")
    assert text == "Transcribe"
    assert not is_disabled(ready_page, "#transcribe-btn")


def test_timeline_markers(ready_page):
    set_api_key(ready_page)
    ready_page.click("#transcribe-btn")
    wait_for_transcribe_complete(ready_page)
    count = ready_page.evaluate(
        "document.querySelectorAll('#tp7-words .tp7-word').length"
    )
    assert count > 0


def test_openai_authorization_header(ready_page):
    """OpenAI provider uses Authorization: Bearer header."""
    ready_page.click("#settingsToggle")
    ready_page.wait_for_timeout(100)
    ready_page.select_option("#provider", "openai")
    ready_page.wait_for_timeout(200)

    set_api_key(ready_page, "sk-openai-test")
    ready_page.evaluate("window.__fetchMock.clearRequests()")
    ready_page.click("#transcribe-btn")
    wait_for_transcribe_complete(ready_page)
    headers = ready_page.evaluate("window.__fetchMock.lastRequest?.headers || {}")
    auth = headers.get("Authorization", "")
    assert auth.startswith("Bearer ")
