// Preview Playback + Transcript Highlight Controller
// ================================================

import { elements, log, formatTime } from './ui.js';
import { state } from './state.js';

export function initPreviewController() {
    let previewAudio = null;
    let previewBlobUrl = null;
    let previewEnabled = false;
    let lastActiveWordIndex = -1;

    function onTimeUpdate() {
        if (!previewAudio || state.characteristic) return;
        const seconds = previewAudio.currentTime;
        state.tp7CurrentPosition = seconds;
        if (!state.sliderDragging) {
            elements.tp7Current.textContent = formatTime(seconds);
            if (state.tp7FileDuration > 0) {
                elements.tp7Seek.value = Math.min(100, (seconds / state.tp7FileDuration) * 100);
            }
        }
        updateWordHighlight(seconds);
    }

    function ensurePreviewAudio() {
        if (!state.lastWavBlob) return false;

        if (!previewAudio || previewAudio.src !== previewBlobUrl) {
            if (previewBlobUrl) {
                URL.revokeObjectURL(previewBlobUrl);
            }

            previewBlobUrl = URL.createObjectURL(state.lastWavBlob);
            previewAudio = new Audio(previewBlobUrl);
            previewAudio.onended = () => {
                state.tp7Playing = false;
                elements.tp7PlayBtn.textContent = '▶';
                elements.previewBtn.textContent = '🔇';
                elements.previewBtn.classList.remove('playing');
            };
            previewAudio.ontimeupdate = onTimeUpdate;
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
        if ((previewEnabled || !state.characteristic) && ensurePreviewAudio()) {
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
        if ((previewEnabled || !state.characteristic) && previewAudio) {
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

    elements.previewBtn.addEventListener('click', togglePreview);

    return {
        syncPlay: syncPreviewPlay,
        syncPause: syncPreviewPause,
        syncSeek: syncPreviewSeek,
        reset: resetPreview,
        updateWordHighlight
    };
}
