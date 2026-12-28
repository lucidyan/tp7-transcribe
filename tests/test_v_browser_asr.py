"""Cluster V: speech recognition inside the page (WebGPU), with word times and speakers.

The first tests need no model. The live test runs the real models on a three-voice
dialogue synthesised with the macOS `say` command. It downloads about 710 MB into the
test browser's profile on its first run and needs a full Chrome build with a real GPU
(the default headless shell only has a software adapter):

    TP7_LIVE_BROWSER_ASR=1 \
    TP7_CHROMIUM="$HOME/Library/Caches/ms-playwright/chromium-<n>/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing" \
        pytest tests/test_v_browser_asr.py
"""

import base64
import os
import shutil
import subprocess
import wave

import pytest
from tests.helpers import connect_device, send_track_event, wait_for_log, wait_for_transcribe_complete

SPEAKER_RESULT = """async () => {
    const { displayTranscription } = await import('/js/transcribe.js');
    const { state } = await import('/js/state.js');
    const take = { key: 'tp7-take-v1:test', filename: 'recordings/talk.wav' };
    state.transferredTake = take;
    const words = [
        { text: 'Hello', start: 0, end: 0.4, speaker: 0 }, { text: 'there.', start: 0.5, end: 0.9, speaker: 0 },
        { text: 'Hi.', start: 1.2, end: 1.5, speaker: 1 }, { text: 'Bye.', start: 4, end: 4.3, speaker: 0 }
    ];
    await displayTranscription({
        text: 'Hello there.\\nHi.\\nBye.',
        segments: [
            { text: 'Hello there.', start: 0, end: 0.9, speaker: 0 },
            { text: 'Hi.', start: 1.2, end: 1.5, speaker: 1 },
            { text: 'Bye.', start: 4, end: 4.3, speaker: 0 }
        ],
        words
    }, new Int16Array(16000 * 5), take);
}"""


def labels(page):
    return page.evaluate("() => [...document.querySelectorAll('#transcription .speaker')].map(e => e.textContent)")


def test_browser_providers_are_built_in(page):
    options = page.evaluate("() => [...document.querySelectorAll('#provider option')].map(o => o.value)")
    assert "browser-whisper" in options


def test_speaker_labels_render_and_survive_reload(page):
    page.evaluate(SPEAKER_RESULT)
    assert labels(page) == ["Speaker 1", "Speaker 2", "Speaker 1"]
    # Click targets are unchanged: one per segment, in order.
    assert page.evaluate(
        "() => [...document.querySelectorAll('#transcription .word')].map(e => e.dataset.start)") == ["0", "1.2", "4"]
    assert page.locator("#tp7-words .tp7-word").count() == 4  # the timeline is drawn from words
    # The saved copy shows the same labels.
    page.evaluate("""async () => {
        const { displaySavedTranscription } = await import('/js/transcribe.js');
        const { loadTranscriptions } = await import('/js/storage.js');
        document.getElementById('transcription').innerHTML = '';
        const key = 'tp7-take-v1:test';
        displaySavedTranscription((await loadTranscriptions())[key], key);
    }""")
    assert labels(page) == ["Speaker 1", "Speaker 2", "Speaker 1"]


def test_srt_names_the_speaker(page):
    page.evaluate(SPEAKER_RESULT)
    page.click("#copy-arrow")
    page.click('#copy-menu [data-format="srt"]')
    page.click("#copy-btn")
    srt = page.evaluate("() => navigator.clipboard.readText()")
    assert "Speaker 2: Hi." in srt and "00:00:01,200 --> 00:00:01,500" in srt


def test_text_is_stored_plain_and_copied_with_speakers(page):
    page.evaluate(SPEAKER_RESULT)
    stored = page.evaluate("""async () => (await (await import('/js/storage.js')).loadTranscriptions())['tp7-take-v1:test'].text""")
    assert stored == "Hello there.\nHi.\nBye."
    page.click("#copy-btn")
    assert page.evaluate("() => navigator.clipboard.readText()") == \
        "Speaker 1: Hello there.\nSpeaker 2: Hi.\nSpeaker 1: Bye."


def test_speakers_have_their_own_colour_and_a_summary(page):
    page.evaluate(SPEAKER_RESULT)
    colour = "e => getComputedStyle(e).getPropertyValue('--speaker').trim()"
    markers = page.eval_on_selector_all("#tp7-words .tp7-word", f"els => els.map({colour})")
    assert markers[0] == markers[1] == markers[3] != markers[2]   # words of speaker 1, 1, 2, 1
    text = page.eval_on_selector_all("#transcription .word", f"els => els.map({colour})")
    assert text == [markers[0], markers[2], markers[0]]
    assert page.eval_on_selector_all("#transcription .speaker", f"els => els.map({colour})") == text
    # Segments last 0.9 s + 0.3 s for speaker 1 and 0.3 s for speaker 2.
    stats = page.eval_on_selector_all("#speaker-stats span", "els => els.map(e => e.textContent)")
    assert stats == ["Speaker 1 · 0:01 · 80%", "Speaker 2 · 0:00 · 20%"]
    assert page.eval_on_selector_all("#speaker-stats span", f"els => els.map({colour})") == [markers[0], markers[2]]


def test_a_transcript_without_speakers_looks_as_before(page):
    page.evaluate("""async () => {
        const { displayTranscription } = await import('/js/transcribe.js');
        const { state } = await import('/js/state.js');
        const take = { key: 'tp7-take-v1:plain', filename: 'recordings/plain.wav' };
        state.transferredTake = take;
        await displayTranscription({ text: 'One two.', segments: [{ text: 'One two.', start: 0, end: 1 }] },
            new Int16Array(16000 * 2), take);
    }""")
    assert page.locator("#speaker-stats span").count() == 0
    assert page.locator("#transcription .spoken, #tp7-words .spoken").count() == 0
    assert page.eval_on_selector("#tp7-words .tp7-word", "e => e.style.getPropertyValue('--speaker')") == ""


# --------------------------------------------------------------------------- live

VOICES = ["Daniel", "Samantha", "Eddy (English (US))"]
LINES = [
    "Good afternoon. I would like to know how long the battery lasts during a recording session.",
    "It runs for about seven hours, which is enough for a long interview or a full day of notes.",
    "Can we also export the transcript with timestamps for every single word in the recording?",
    "Yes, and each speaker should be labelled, otherwise the conversation is hard to follow.",
    "Then let us check how the model tells three different people apart in one recording.",
    "Sounds good. I will press the button now and we will read the result together.",
]

live = pytest.mark.skipif(
    not os.environ.get("TP7_LIVE_BROWSER_ASR") or not shutil.which("say"),
    reason="TP7_LIVE_BROWSER_ASR not set, or no macOS `say` (downloads models, needs a GPU browser)",
)


def dialogue(folder):
    """Three voices taking turns with half a second between them → 16 kHz mono wav bytes."""
    out_path = folder / "dialogue.wav"
    with wave.open(str(out_path), "wb") as out:
        out.setparams((1, 2, 16000, 0, "NONE", ""))
        for i, line in enumerate(LINES):
            aiff, wav = folder / f"{i}.aiff", folder / f"{i}.wav"
            subprocess.run(["say", "-v", VOICES[i % 3], "-o", str(aiff), line], check=True)
            subprocess.run(["afconvert", "-f", "WAVE", "-d", "LEI16@16000", "-c", "1", str(aiff), str(wav)], check=True)
            with wave.open(str(wav)) as turn:
                out.writeframes(turn.readframes(turn.getnframes()))
            out.writeframes(b"\0\0" * 8000)
    return out_path.read_bytes()


@live
def test_live_words_and_speakers(page, tmp_path):
    assert page.evaluate("async () => !!(await navigator.gpu?.requestAdapter())"), "no WebGPU adapter"
    connect_device(page)
    send_track_event(page)
    page.click("#transfer-btn")
    wait_for_log(page, "Transfer complete", timeout=15000)
    # Swap the mock transfer for real speech, as if it had just arrived from the recorder.
    page.evaluate("""async (b64) => {
        const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
        const { state } = await import('/js/state.js');
        state.lastWavBlob = new Blob([bytes], { type: 'audio/wav' });
        state.transferredSamples = new Int16Array(bytes.buffer.slice(44));
    }""", base64.b64encode(dialogue(tmp_path)).decode())
    page.evaluate("""() => {
        const b = document.getElementById('settingsBlock');
        if (b.classList.contains('collapsed')) document.getElementById('settingsToggle').click();
    }""")
    page.select_option("#provider", "browser-whisper")
    page.click("#transcribe-btn")
    # The voice detector's six turns are on the timeline before any of them is recognized.
    page.wait_for_function("() => document.querySelectorAll('#tp7-words .tp7-word.speech').length === 6", timeout=600000)
    wait_for_transcribe_complete(page, timeout=900000)
    assert page.locator("#tp7-words .tp7-word.speech").count() == 0
    assert page.eval_on_selector_all("#speaker-stats span", "els => els.length") == 3

    text = page.text_content("#transcription").lower()
    # Numbers and spelling vary by model ("7 hours", "labeled"): check words they agree on.
    for expected in ("battery", "hours", "timestamps", "different people", "press the button"):
        assert expected in text, (expected, text)
    # Daniel, Samantha, Eddy, twice over.
    assert labels(page) == ["Speaker 1", "Speaker 2", "Speaker 3"] * 2
    markers = page.locator("#tp7-words .tp7-word").count()
    assert markers > 60
    starts = page.evaluate(
        "() => [...document.querySelectorAll('#transcription .word')].map(e => parseFloat(e.dataset.start))")
    assert starts == sorted(starts) and starts[-1] > 20
