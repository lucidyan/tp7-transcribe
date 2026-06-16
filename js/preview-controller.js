// Preview Playback + Transcript Highlight Controller
// ================================================

import { elements, log, formatTime, updateAudioToggles } from './ui.js';
import { state } from './state.js';

export function initPreviewController() {
    let previewAudio = null;
    let previewBlobUrl = null;
    let lastActiveWordIndex = -1;
    // Device-follow tracking: the TP-7 ring is a scrub control with no dedicated
    // message — we infer scrub/hold from the POSITION_EVENT stream.
    let lastDevSec = null;
    let lastDevWall = 0;
    let heldByDevice = false;

    function onTimeUpdate() {
        // The device drives the clock while connected — except when it's muted, where
        // the preview is the player and must drive the timeline itself.
        if (!previewAudio || (state.characteristic && !state.tp7DeviceMuted)) return;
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
                state.previewEnabled = false;
                updateAudioToggles();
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

        state.previewEnabled = !state.previewEnabled;

        if (state.previewEnabled) {
            log('Preview ON - synced with TP-7');
            if (state.tp7Playing && ensurePreviewAudio()) {
                previewAudio.currentTime = state.tp7CurrentPosition;
                previewAudio.play();
            }
        } else {
            if (previewAudio) {
                previewAudio.pause();
            }
            log('Preview OFF');
        }
        updateAudioToggles();
    }

    function syncPreviewPlay() {
        if ((state.previewEnabled || !state.characteristic) && ensurePreviewAudio()) {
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
        if ((state.previewEnabled || !state.characteristic) && previewAudio) {
            previewAudio.currentTime = Math.min(seconds, previewAudio.duration || seconds);
        }
    }

    function resetPreview() {
        state.previewEnabled = false;
        lastActiveWordIndex = -1;
        lastDevSec = null;
        heldByDevice = false;

        if (previewAudio) {
            previewAudio.pause();
            previewAudio = null;
        }

        if (previewBlobUrl) {
            URL.revokeObjectURL(previewBlobUrl);
            previewBlobUrl = null;
        }
    }

    // The TP-7's ring (scrub/seek/hold) only reaches us as a POSITION_EVENT stream,
    // so we make the preview follow that stream:
    //   - diverged position (scrub or seek on the ring) → snap the preview to it;
    //   - position not advancing in real time (ring held) → pause the preview;
    //   - position advancing again → resume.
    // This runs whether or not the device is muted, so the ring always steers the
    // browser preview.
    const FOLLOW_DRIFT_SEC = 0.5;   // snap if preview & device diverge more than this
    const HOLD_RATIO = 0.4;         // device must advance ≥40% of real time to count as "playing"
    function syncPosition(seconds) {
        if (previewAudio) {
            const now = Date.now();
            if (Math.abs(previewAudio.currentTime - seconds) > FOLLOW_DRIFT_SEC) {
                previewAudio.currentTime = Math.min(seconds, previewAudio.duration || seconds);
            }
            if (lastDevSec !== null && state.tp7Playing) {
                const dWall = (now - lastDevWall) / 1000;
                const advancing = dWall > 0 && (seconds - lastDevSec) >= HOLD_RATIO * dWall;
                if (!advancing && !previewAudio.paused) {
                    previewAudio.pause();       // ring held / scrub stalled → pause in step
                    heldByDevice = true;
                } else if (advancing && heldByDevice && previewAudio.paused) {
                    previewAudio.play();        // ring released → resume
                    heldByDevice = false;
                }
            }
            lastDevSec = seconds;
            lastDevWall = now;
        }
        updateWordHighlight(seconds);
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
        syncPosition,
        updateWordHighlight
    };
}
