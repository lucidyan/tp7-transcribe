// Preview Playback + Transcript Highlight Controller
// ================================================

import { elements, log } from './ui.js';
import { state } from './state.js';
import { setPreviewCallbacks } from './ble.js';
import { setWordSeekCallback } from './transcribe.js';

export function initPreviewController(onSeek) {
    let previewAudio = null;
    let previewBlobUrl = null;
    let previewEnabled = false;
    let lastActiveWordIndex = -1;

    function ensurePreviewAudio() {
        if (!state.lastWavBlob) return false;

        if (!previewAudio || previewAudio.src !== previewBlobUrl) {
            if (previewBlobUrl) {
                URL.revokeObjectURL(previewBlobUrl);
            }

            previewBlobUrl = URL.createObjectURL(state.lastWavBlob);
            previewAudio = new Audio(previewBlobUrl);
            previewAudio.onended = () => {
                elements.previewBtn.textContent = '🔇';
                elements.previewBtn.classList.remove('playing');
            };
        }

        return true;
    }

    function togglePreview() {
        if (!state.lastWavBlob) {
            log('No audio to preview', 'error');
            return;
        }

        previewEnabled = !previewEnabled;

        if (previewEnabled) {
            elements.previewBtn.textContent = '🔊';
            elements.previewBtn.classList.add('playing');
            log('Preview ON - synced with TP-7');

            if (state.tp7Playing && ensurePreviewAudio()) {
                previewAudio.currentTime = state.tp7CurrentPosition;
                previewAudio.play();
            }
        } else {
            elements.previewBtn.textContent = '🔇';
            elements.previewBtn.classList.remove('playing');
            if (previewAudio) {
                previewAudio.pause();
            }
            log('Preview OFF');
        }
    }

    function syncPreviewPlay() {
        if (previewEnabled && ensurePreviewAudio()) {
            previewAudio.currentTime = state.tp7CurrentPosition;
            previewAudio.play();
        }
    }

    function syncPreviewPause() {
        if (previewAudio && !previewAudio.paused) {
            previewAudio.pause();
        }
    }

    function syncPreviewSeek(seconds) {
        if (previewEnabled && previewAudio) {
            previewAudio.currentTime = Math.min(seconds, previewAudio.duration || seconds);
        }
    }

    function resetPreview() {
        previewEnabled = false;
        lastActiveWordIndex = -1;

        if (previewAudio) {
            previewAudio.pause();
            previewAudio = null;
        }

        if (previewBlobUrl) {
            URL.revokeObjectURL(previewBlobUrl);
            previewBlobUrl = null;
        }
    }

    function updateWordHighlight(seconds) {
        if (!state.words || state.words.length === 0) return;

        let activeIndex = -1;
        for (let i = 0; i < state.words.length; i++) {
            const word = state.words[i];
            if (seconds >= word.start && seconds <= word.end) {
                activeIndex = i;
                break;
            }
        }

        if (activeIndex === lastActiveWordIndex) return;
        lastActiveWordIndex = activeIndex;

        const wordSpans = elements.transcriptionEl.querySelectorAll('.word');
        wordSpans.forEach((span, index) => {
            span.classList.toggle('active', index === activeIndex);
        });

        const timelineWords = elements.tp7Words?.querySelectorAll('.tp7-word');
        if (timelineWords) {
            timelineWords.forEach((wordElement, index) => {
                wordElement.classList.toggle('active', index === activeIndex);
            });
        }

        if (activeIndex < 0 || !wordSpans[activeIndex]) return;

        const activeSpan = wordSpans[activeIndex];
        const containerRect = elements.transcriptionEl.getBoundingClientRect();
        const spanRect = activeSpan.getBoundingClientRect();

        if (spanRect.top < containerRect.top || spanRect.bottom > containerRect.bottom) {
            activeSpan.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
    }

    setPreviewCallbacks(syncPreviewPlay, syncPreviewPause, syncPreviewSeek, resetPreview, updateWordHighlight);
    setWordSeekCallback(onSeek);
    elements.previewBtn.addEventListener('click', togglePreview);
}
