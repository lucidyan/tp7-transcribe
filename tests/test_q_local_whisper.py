"""Cluster Q: Local Whisper provider (whisper.cpp / OpenAI-compatible) E2E.

Covers the built-in "Local Whisper" provider: that it ships in the provider list,
that transcription against its localhost endpoint is allowed (not blocked like a
remote http endpoint), that the configured params (incl. language) reach the
server, and that whisper's segment + nested word timestamps render (clickable
seek spans + word-level timeline density).
"""

import json
import pytest
from tests.helpers import (
    wait_for_log, get_log_text, connect_device, send_track_event,
    set_api_key, wait_for_transcribe_complete, has_class,
)

LOCAL_ENDPOINT = "http://localhost:8080/inference"

# whisper.cpp verbose_json shape: top-level text + segments with start/end (seconds)
# and nested word timestamps (NO top-level `words`) — exactly what the server returns.
WHISPER_RESPONSE = {
    "task": "transcribe",
    "language": "russian",
    "detected_language": "russian",
    "duration": 3.0,
    "text": "Привет, мир. Это тест.",
    "segments": [
        {"id": 0, "text": "Привет, мир.", "start": 0.0, "end": 1.5,
         "words": [{"word": "Привет,", "start": 0.0, "end": 0.8},
                   {"word": "мир.", "start": 0.8, "end": 1.5}]},
        {"id": 1, "text": "Это тест.", "start": 1.6, "end": 3.0,
         "words": [{"word": "Это", "start": 1.6, "end": 2.2},
                   {"word": "тест.", "start": 2.2, "end": 3.0}]},
    ],
}

# Intercept the localhost whisper endpoint (the default fetch mock passes localhost
# through) and return a whisper-shaped response, recording the request.
INSTALL_LOCAL_FETCH = """() => {
    window.__localReq = null;
    const orig = window.fetch;
    window.fetch = async (url, opts) => {
        const u = typeof url === 'string' ? url : url.toString();
        if (u.includes('localhost:8080') || u.includes('/inference')) {
            const entries = {};
            if (opts && opts.body instanceof FormData) {
                opts.body.forEach((v, k) => {
                    entries[k] = (v instanceof Blob) ? {name: v.name, size: v.size} : v;
                });
            }
            window.__localReq = {url: u, headers: (opts && opts.headers) || {},
                                 entries, redirect: opts && opts.redirect};
            return new Response(JSON.stringify(__RESP__),
                {status: 200, headers: {'Content-Type': 'application/json'}});
        }
        return orig(url, opts);
    };
}""".replace("__RESP__", json.dumps(WHISPER_RESPONSE))


def use_local_provider(page):
    """Select the built-in Local Whisper provider through the settings UI."""
    page.evaluate("""() => {
        const b = document.getElementById('settingsBlock');
        if (b.classList.contains('collapsed')) document.getElementById('settingsToggle').click();
    }""")
    page.wait_for_timeout(100)
    page.select_option("#provider", "local")
    page.wait_for_function(
        "() => document.getElementById('endpoint').value.includes('localhost:8080')",
        timeout=3000,
    )


@pytest.fixture()
def ready_page(page):
    """Connected + track loaded + transferred (audio blob ready)."""
    connect_device(page)
    send_track_event(page)
    page.click("#transfer-btn")
    wait_for_log(page, "Transfer complete", timeout=15000)
    return page


def test_builtin_local_provider_present(page):
    """The Local Whisper provider ships built-in and loads its endpoint + params."""
    options = page.evaluate(
        "Array.from(document.getElementById('provider').options).map(o => o.value)"
    )
    assert "local" in options
    use_local_provider(page)
    assert page.evaluate("document.getElementById('provider').value") == "local"
    assert page.evaluate("document.getElementById('endpoint').value") == LOCAL_ENDPOINT
    assert page.evaluate("document.getElementById('keyHeader').value") == "Authorization"
    params_text = page.evaluate("document.getElementById('paramsJson').value")
    assert "verbose_json" in params_text and "language" in params_text


def test_local_http_endpoint_not_blocked(ready_page):
    """A http://localhost endpoint is allowed (unlike remote http)."""
    use_local_provider(ready_page)
    set_api_key(ready_page)
    ready_page.evaluate(INSTALL_LOCAL_FETCH)
    ready_page.click("#transcribe-btn")
    wait_for_transcribe_complete(ready_page)
    assert "Refusing to send API key" not in get_log_text(ready_page)
    sent = ready_page.evaluate("window.__localReq")
    assert sent is not None and "/inference" in sent["url"]


def test_local_whisper_no_api_key_needed(ready_page):
    """A localhost endpoint transcribes with NO API key (remote endpoints still require one)."""
    use_local_provider(ready_page)
    # deliberately do NOT set an API key
    ready_page.evaluate(INSTALL_LOCAL_FETCH)
    ready_page.click("#transcribe-btn")
    wait_for_transcribe_complete(ready_page)
    assert "Enter API key" not in get_log_text(ready_page)
    sent = ready_page.evaluate("window.__localReq")
    assert sent is not None and "/inference" in sent["url"]


def test_local_whisper_sends_language_and_format(ready_page):
    """Configured params (language=ru, response_format) reach the server as form fields."""
    use_local_provider(ready_page)
    set_api_key(ready_page)
    ready_page.evaluate(INSTALL_LOCAL_FETCH)
    ready_page.click("#transcribe-btn")
    wait_for_transcribe_complete(ready_page)
    entries = ready_page.evaluate("window.__localReq && window.__localReq.entries") or {}
    assert "file" in entries
    assert entries.get("language") == "ru"
    assert entries.get("response_format") == "verbose_json"
    auth = (ready_page.evaluate("window.__localReq && window.__localReq.headers") or {}).get("Authorization", "")
    assert auth.startswith("Bearer ")


def test_local_whisper_renders_segment_timestamps(ready_page):
    """Whisper-shaped segments render as clickable seek spans with timestamps."""
    use_local_provider(ready_page)
    set_api_key(ready_page)
    ready_page.evaluate(INSTALL_LOCAL_FETCH)
    ready_page.click("#transcribe-btn")
    wait_for_transcribe_complete(ready_page)

    spans = ready_page.evaluate("""
        Array.from(document.querySelectorAll('#transcription span.word.segment'))
            .map(s => ({text: s.textContent.trim(), start: s.dataset.start}))
    """)
    assert len(spans) == 2
    assert spans[0]["start"] == "0"
    assert spans[1]["start"] == "1.6"   # second segment's timestamp preserved

    # Timeline density uses word-level granularity: the 4 words nested in the 2
    # segments are flattened to top-level and drive 4 markers (not 2 segment markers).
    markers = ready_page.evaluate("document.querySelectorAll('#tp7-words .tp7-word').length")
    assert markers == 4

    assert not has_class(ready_page, "#result-section", "hidden")
    text = ready_page.evaluate("document.getElementById('transcription')?.textContent || ''")
    assert "Привет" in text


def test_local_whisper_word_timestamps_surfaced(ready_page):
    """whisper.cpp nests words in segments; the app flattens them to top-level so the
    word-level timestamp path (density/seek) works, not just segment-level."""
    use_local_provider(ready_page)
    set_api_key(ready_page)
    ready_page.evaluate(INSTALL_LOCAL_FETCH)
    ready_page.click("#transcribe-btn")
    wait_for_transcribe_complete(ready_page)

    # Display keeps segment punctuation; the timeline density comes from the flattened
    # word-level timestamps. 4 nested words → 4 markers at distinct per-word positions.
    starts = ready_page.evaluate(
        "Array.from(document.querySelectorAll('#tp7-words .tp7-word')).map(m => m.style.left)"
    )
    assert len(starts) == 4  # one marker per word (Привет, мир., Это, тест.)
    assert len(set(starts)) >= 2  # distinct positions → real per-word timestamps
