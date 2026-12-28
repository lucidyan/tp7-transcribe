"""Cluster X: the in-browser transcription pipeline around its models.

The real js/browser-asr.js runs here. Only its two outer edges are faked, so every run is instant and
needs no download: the model worker, voice detector included (answers from a script
the test controls through window.__asr).
"""
import pytest
from tests.helpers import connect_device, send_track_event, wait_for_log, wait_for_transcribe_complete

FAKE_WORKER = """
window.__asr = { voice: true, wordsError: null, turnsError: null, hold: false, posted: [], terminated: 0 };
const RealWorker = window.Worker;
window.Worker = class {
    constructor(url, options) {
        if (!String(url).includes('asr-worker')) return new RealWorker(url, options);
    }
    terminate() { window.__asr.terminated++; }
    postMessage(m) {
        const a = window.__asr;
        a.posted.push(m.type);
        const reply = data => setTimeout(() => this.onmessage({ data }), 5);
        if (m.type === 'load') return reply({ type: 'done', id: m.id });
        if (m.type === 'voice') return reply({ type: 'done', id: m.id, flags: new Uint8Array(Math.floor(m.audio.length / 512)).fill(a.voice ? 1 : 0) });
        if (m.type === 'turns') {
            if (a.turnsError) return reply({ type: 'error', id: m.id, where: 'turns', message: a.turnsError });
            return reply({ type: 'done', id: m.id, turns: [
                { start: 0, end: 1.5, speaker: 0 }, { start: 1.5, end: 60, speaker: 1 }] });
        }
        if (m.type === 'words') {
            if (a.wordsError) return reply({ type: 'error', id: m.id, where: 'words', message: a.wordsError });
            const done = () => reply({ type: 'done', id: m.id, language: 'en', text: 'Hello there. General Kenobi.', words: [
                { text: 'Hello', start: 0.2, end: 0.6 }, { text: 'there.', start: 0.7, end: 1.1 },
                { text: 'General', start: 1.8, end: 2.3 }, { text: 'Kenobi.', start: 2.4, end: 2.9 }] });
            if (a.hold) a.release = done; else done();
        }
    }
};
"""


@pytest.fixture()
def asr_page(page):
    page.add_init_script(FAKE_WORKER)
    page.reload()
    page.on("dialog", lambda dialog: dialog.accept())
    connect_device(page)
    send_track_event(page)
    page.click("#transfer-btn")
    wait_for_log(page, "Transfer complete", timeout=15000)
    page.evaluate("document.getElementById('settingsToggle').click()")
    page.select_option("#provider", "browser-whisper")
    return page


def run(page):
    page.click("#transcribe-btn")
    wait_for_transcribe_complete(page)


def speakers(page):
    return page.eval_on_selector_all("#transcription .speaker", "els => els.map(e => e.textContent)")


def test_words_speakers_and_storage_end_to_end(asr_page):
    run(asr_page)
    assert speakers(asr_page) == ["Speaker 1", "Speaker 2"]
    assert asr_page.eval_on_selector_all("#transcription .word", "els => els.map(e => e.textContent.trim())") == \
        ["Hello there.", "General Kenobi."]
    assert asr_page.locator("#tp7-words .tp7-word").count() == 4
    assert asr_page.locator("#tp7-words .tp7-word.speech").count() == 0
    stored = asr_page.evaluate("""async () => Object.values(
        await (await import('/js/storage.js')).loadTranscriptions()).map(t => [t.text, t.words.length, t.timelineWords.length])""")
    assert stored == [["Hello there.\nGeneral Kenobi.", 2, 4]]


def test_speaker_failure_keeps_the_words(asr_page):
    asr_page.evaluate("window.__asr.turnsError = 'model missing'")
    run(asr_page)
    assert "Hello there. General Kenobi." in asr_page.inner_text("#transcription")
    assert speakers(asr_page) == []
    assert asr_page.locator("#speaker-stats span").count() == 0
    wait_for_log(asr_page, "Speakers not found: model missing")


def test_speakers_can_be_switched_off(asr_page):
    asr_page.fill("#paramsJson", '{"language": "en", "speakers": false}')
    asr_page.dispatch_event("#paramsJson", "change")
    run(asr_page)
    assert speakers(asr_page) == []
    assert "turns" not in asr_page.evaluate("window.__asr.posted")


def test_a_recording_without_speech_says_so_and_keeps_the_saved_transcript(asr_page):
    run(asr_page)
    asr_page.evaluate("window.__asr.voice = false; window.__asr.posted = []")
    run(asr_page)
    wait_for_log(asr_page, "No speech found in this recording")
    assert "words" not in asr_page.evaluate("window.__asr.posted")
    assert "Hello there." in asr_page.inner_text("#transcription")


def test_a_recording_without_speech_and_nothing_saved(asr_page):
    asr_page.evaluate("window.__asr.voice = false")
    run(asr_page)
    assert "No transcription available" in asr_page.inner_text("#transcription")


def test_a_cancelled_run_puts_the_saved_transcript_back(asr_page):
    run(asr_page)
    asr_page.evaluate("window.__asr.hold = true")
    asr_page.click("#transcribe-btn")
    asr_page.wait_for_function("() => document.querySelectorAll('#tp7-words .tp7-word.speech').length > 0")
    asr_page.click("#cancel-transcribe-btn")
    wait_for_log(asr_page, "Transcription cancelled")
    wait_for_transcribe_complete(asr_page)
    assert speakers(asr_page) == ["Speaker 1", "Speaker 2"]
    assert "Hello there." in asr_page.inner_text("#transcription")
    assert asr_page.locator("#tp7-words .tp7-word.speech").count() == 0
    assert asr_page.locator("#tp7-words .tp7-word").count() == 4
    assert asr_page.evaluate("window.__asr.terminated") >= 1   # the workers were stopped, not left running
    # And the next run starts clean.
    asr_page.evaluate("window.__asr.hold = false; window.__asr.wordsError = null")
    run(asr_page)
    assert speakers(asr_page) == ["Speaker 1", "Speaker 2"]


def test_a_model_error_shows_the_reason(asr_page):
    asr_page.evaluate("window.__asr.wordsError = 'GPU device lost'")
    run(asr_page)
    wait_for_log(asr_page, "GPU device lost")
    assert "GPU device lost" in asr_page.inner_text("#transcription")
    assert asr_page.is_enabled("#transcribe-btn")


def test_disconnecting_mid_run_still_shows_the_result(asr_page):
    asr_page.evaluate("window.__asr.hold = true")
    asr_page.click("#transcribe-btn")
    asr_page.wait_for_function("() => typeof window.__asr.release === 'function'")
    asr_page.click("#disconnect-btn")
    asr_page.evaluate("window.__asr.release()")
    wait_for_transcribe_complete(asr_page)
    assert "Hello there." in asr_page.inner_text("#transcription")


def test_batch_mode_uses_the_browser_model(asr_page):
    asr_page.evaluate("window.__asr.posted = []")
    asr_page.click("#transcribe-all-btn")
    wait_for_log(asr_page, "Batch complete", timeout=60000)
    assert "words" in asr_page.evaluate("window.__asr.posted")
    stored = asr_page.evaluate("""async () => Object.values(
        await (await import('/js/storage.js')).loadTranscriptions()).map(t => t.provider?.id)""")
    assert stored and set(stored) == {"browser-whisper"}


def test_unfinished_text_on_screen_is_what_copy_and_highlighting_use(asr_page):
    run(asr_page)                                   # a finished transcript with speakers is saved
    asr_page.evaluate("window.__asr.hold = true")
    asr_page.click("#transcribe-btn")
    asr_page.wait_for_function("() => typeof window.__asr.release === 'function'")
    # Step away and back: the screen now shows the unfinished run, not the saved transcript.
    send_track_event(asr_page, filename="other.wav")
    send_track_event(asr_page)
    asr_page.wait_for_timeout(300)
    assert asr_page.locator("#transcription .word").count() == 0
    state = asr_page.evaluate("""async () => {
        const { state } = await import('/js/state.js');
        return [state.transcriptionText, state.words.length, state.timelineWords.length];
    }""")
    assert state == ["", 0, 0]                       # nothing of the old transcript left to copy or highlight
    assert asr_page.locator("#tp7-words .tp7-word.speech").count() > 0
    asr_page.evaluate("window.__asr.release()")
    wait_for_transcribe_complete(asr_page)
    asr_page.click("#copy-btn")
    assert asr_page.evaluate("() => navigator.clipboard.readText()") == \
        "Speaker 1: Hello there.\nSpeaker 2: General Kenobi."


def test_the_line_under_the_buttons_says_which_model_and_which_step(asr_page):
    asr_page.evaluate("window.__asr.hold = true")
    asr_page.click("#transcribe-btn")
    asr_page.wait_for_function("() => typeof window.__asr.release === 'function'")
    line = asr_page.inner_text("#transcribe-status")
    assert line.startswith("In browser · Whisper — Recognizing 1 of 1")
    asr_page.evaluate("window.__asr.release()")
    wait_for_transcribe_complete(asr_page)
    assert asr_page.inner_text("#transcribe-status") == ""
    wait_for_log(asr_page, "Language: en")


def test_no_model_is_loaded_for_a_silent_recording(asr_page):
    asr_page.evaluate("window.__asr.voice = false; window.__asr.posted = []")
    run(asr_page)
    # The voice detector is asked, and that is all: neither Whisper nor the speaker models are loaded.
    assert asr_page.evaluate("window.__asr.posted") == ["voice"]


def test_after_a_reload_mid_run_the_log_names_the_last_step(asr_page):
    asr_page.evaluate("window.__asr.hold = true")
    asr_page.click("#transcribe-btn")
    asr_page.wait_for_function("() => typeof window.__asr.release === 'function'")
    assert "Recognizing 1 of 1" in asr_page.evaluate("localStorage.getItem('tp7-asr-last-step')")
    asr_page.reload()                                # what a phone does when it kills the tab for memory
    wait_for_log(asr_page, "The page was closed or reloaded during the last local transcription. Last step: Recognizing 1 of 1")
    assert asr_page.evaluate("localStorage.getItem('tp7-asr-last-step')") is None


def test_a_finished_run_leaves_no_such_note(asr_page):
    run(asr_page)
    assert asr_page.evaluate("localStorage.getItem('tp7-asr-last-step')") is None
