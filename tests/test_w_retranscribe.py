"""Cluster W: re-transcribing a take with another provider replaces what is shown and stored."""
from tests.helpers import (
    connect_device, send_track_event, set_api_key, wait_for_log, wait_for_transcribe_complete,
)

# Stands in for the in-browser models: same result shape, no download.
STUB = """
export async function transcribeInBrowser(wav, options, signal, status, partial, speech) {
    status('stub');
    partial([{ text: 'Local', start: 0, end: 0.4 }]);
    window.__metaWhileStreaming = document.getElementById('provider-meta')?.textContent;
    const words = [{ text: 'Local', start: 0, end: 0.4, speaker: 0 }, { text: 'result.', start: 0.5, end: 0.9, speaker: 0 }];
    return { text: 'Local result.', segments: [{ text: 'Local result.', start: 0, end: 0.9, speaker: 0 }], words };
}
"""


def test_second_provider_replaces_text_and_provider_line(page):
    page.route("**/js/browser-asr.js", lambda route: route.fulfill(content_type="text/javascript", body=STUB))
    page.reload()
    connect_device(page)
    send_track_event(page)
    page.click("#transfer-btn")
    wait_for_log(page, "Transfer complete", timeout=15000)
    set_api_key(page)
    page.click("#transcribe-btn")
    wait_for_transcribe_complete(page)
    assert "ElevenLabs" in page.inner_text("#provider-meta")
    first = page.inner_text("#transcription")

    page.on("dialog", lambda dialog: dialog.accept())
    page.select_option("#provider", "browser-whisper")
    page.click("#transcribe-btn")
    wait_for_transcribe_complete(page)
    assert "Local result." in page.inner_text("#transcription") and page.inner_text("#transcription") != first
    assert "Whisper" in page.inner_text("#provider-meta") and "ElevenLabs" not in page.inner_text("#provider-meta")
    # While the new text streams in, the line under it already names the new model, with no dangling separator.
    streaming = page.evaluate("window.__metaWhileStreaming")
    assert "Whisper" in streaming and "ElevenLabs" not in streaming and not streaming.rstrip().endswith("·")
    stored = page.evaluate("""async () => {
        const all = await (await import('/js/storage.js')).loadTranscriptions();
        return Object.values(all).map(t => [t.text, t.provider?.id]);
    }""")
    assert stored == [["Local result.", "browser-whisper"]]


def test_new_result_shows_even_while_an_earlier_transcript_is_open(page):
    """Two saved takes can share a path. With the older one on screen, Transcribe still shows the new result."""
    page.route("**/js/browser-asr.js", lambda route: route.fulfill(content_type="text/javascript", body=STUB))
    page.reload()
    connect_device(page)
    send_track_event(page)
    page.click("#transfer-btn")
    wait_for_log(page, "Transfer complete", timeout=15000)
    page.evaluate("""async () => {
        const { displaySavedTranscription } = await import('/js/transcribe.js');
        displaySavedTranscription({ text: 'Earlier text.', words: [{ text: 'Earlier text.', start: 0, end: 1 }],
            provider: { name: 'Old model' } }, 'recordings/2026-02-05_174950_000.wav');
    }""")
    assert "Old model" in page.inner_text("#provider-meta")
    page.evaluate("document.getElementById('settingsToggle').click()")
    page.select_option("#provider", "browser-whisper")
    page.click("#transcribe-btn")
    wait_for_transcribe_complete(page)
    assert "Local result." in page.inner_text("#transcription")
    assert "Whisper" in page.inner_text("#provider-meta")


def test_collapsed_settings_name_the_model(page):
    assert "collapsed" in page.get_attribute("#settingsBlock", "class")
    assert page.inner_text("#settings-current") == "ElevenLabs Scribe"
    page.evaluate("document.getElementById('settingsToggle').click()")
    page.select_option("#provider", "browser-whisper")
    assert "Whisper" in page.inner_text("#settings-current")


SLOW_STUB = """
export async function transcribeInBrowser(wav, options, signal, status, partial, speech) {
    const slow = window.__slow;
    if (slow) {
        partial([{ text: 'Fresh so far', start: 0, end: 1 }]);
        await new Promise(resolve => { window.__finish = resolve; });
    }
    const text = slow ? 'New result.' : 'Old result.';
    return { text, segments: [{ text, start: 0, end: 0.9 }], words: [{ text, start: 0, end: 0.9 }] };
}
"""


def test_leaving_a_take_mid_transcription_and_returning_keeps_audio_and_text(page):
    page.route("**/js/browser-asr.js", lambda route: route.fulfill(content_type="text/javascript", body=SLOW_STUB))
    page.reload()
    page.on("dialog", lambda dialog: dialog.accept())
    connect_device(page)
    send_track_event(page, filename="a.wav")
    page.click("#transfer-btn")
    wait_for_log(page, "Transfer complete", timeout=15000)
    page.evaluate("document.getElementById('settingsToggle').click()")
    page.select_option("#provider", "browser-whisper")
    page.click("#transcribe-btn")
    wait_for_transcribe_complete(page)
    assert "Old result." in page.inner_text("#transcription")

    page.evaluate("window.__slow = true")
    page.click("#transcribe-btn")
    page.wait_for_function("() => document.getElementById('transcription').textContent.includes('Fresh so far')")
    send_track_event(page, filename="b.wav")
    assert "Fresh so far" not in page.inner_text("#transcription")
    send_track_event(page, filename="a.wav")
    # Back on the take: its audio is still there and the unfinished text is shown, never the saved one.
    page.wait_for_timeout(300)
    assert "Fresh so far" in page.inner_text("#transcription")
    assert "Old result." not in page.inner_text("#transcription")
    assert page.is_enabled("#download-btn")
    assert page.evaluate("async () => !!(await import('/js/state.js')).state.transferredSamples")

    page.evaluate("window.__finish()")
    wait_for_transcribe_complete(page)
    assert "New result." in page.inner_text("#transcription")
    assert page.is_enabled("#transcribe-btn")
