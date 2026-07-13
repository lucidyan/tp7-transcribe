// Preview Playback + Transcript Highlight Controller
// ================================================

import { elements, log, formatTime, updateAudioToggles } from './ui.js';
import { state } from './state.js';

export function initPreviewController() {
    let previewAudio = null;
    let previewBlobUrl = null;
    let lastActiveWordIndex = -1;
    let lastActiveMarkerIndex = -1;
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
            cancelPendingPause();
            if (previewAudio) {
                previewAudio.pause();   // manual OFF — immediate silence is the intent
            }
            log('Preview OFF');
        }
        updateAudioToggles();
    }

    // The preview always trails the device (BLE latency + drift), so an instant
    // pause on device-stop chops the tail of the phrase. Let it play out to the
    // device's stop position, then pause there.
    let pendingPauseTimer = null;
    const MAX_CATCHUP_MS = 2000;
    function cancelPendingPause() {
        if (pendingPauseTimer) { clearTimeout(pendingPauseTimer); pendingPauseTimer = null; }
    }
    function pauseAtPosition(targetSec) {
        if (!previewAudio || previewAudio.paused) return;
        cancelPendingPause();
        const lag = targetSec - previewAudio.currentTime;
        if (lag <= 0.05) { previewAudio.pause(); return; }
        const ms = Math.min(MAX_CATCHUP_MS, (lag / (previewAudio.playbackRate || 1)) * 1000);
        pendingPauseTimer = setTimeout(() => {
            pendingPauseTimer = null;
            if (previewAudio && !previewAudio.paused) previewAudio.pause();
        }, ms);
    }

    function syncPreviewPlay() {
        cancelPendingPause();
        if ((state.previewEnabled || !state.characteristic) && ensurePreviewAudio()) {
            previewAudio.currentTime = state.tp7CurrentPosition;
            previewAudio.play();
        }
    }

    function syncPreviewPause() {
        pauseAtPosition(state.tp7CurrentPosition);
    }

    // A pending catch-up pause targets the PRE-seek position; once currentTime is
    // force-set it is stale (e.g. Stop seeks to 0 and the preview would play from
    // the beginning until the timer fires). Honor the owed pause now, then seek.
    function honorPendingPause() {
        if (pendingPauseTimer) {
            cancelPendingPause();
            if (previewAudio && !previewAudio.paused) previewAudio.pause();
        }
    }

    function syncPreviewSeek(seconds) {
        if ((state.previewEnabled || !state.characteristic) && previewAudio) {
            honorPendingPause();
            previewAudio.currentTime = Math.min(seconds, previewAudio.duration || seconds);
        }
    }

    function resetPreview() {
        state.previewEnabled = false;
        lastActiveWordIndex = -1;
        lastActiveMarkerIndex = -1;
        lastDevSec = null;
        heldByDevice = false;
        stallCount = 0;
        lastSnapAt = 0;
        lastRateEval = 0;
        smoothDrift = 0;
        cancelPendingPause();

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
    // iOS note: hard-seeking an <audio> gaps the sound for hundreds of ms, and BLE
    // position packets arrive in bursts there — the original 0.5s snap + per-packet
    // hold detection made playback stutter on every word. So: small drift converges
    // smoothly via playbackRate, hard seek only on real divergence (ring scrub), and
    // hold detection only looks at time-spaced samples with two-stall confirmation.
    const HARD_SNAP_SEC = 0.75;     // hard seek beyond this (deliberate ring scrub/seek)
    const SNAP_COOLDOWN_MS = 3000;  // while playing, at most one seek per 3s (seeks gap iOS audio)
    const NUDGE_DRIFT_SEC = 0.3;    // below this (smoothed), leave the rate alone
    const RATE_GAIN = 0.3;          // proportional gain: rate correction per second of drift
    const MAX_RATE_NUDGE = 0.15;    // rate correction scales with drift, capped at ±15%
    const RATE_EVAL_MS = 1000;      // re-evaluate playbackRate at most once a second —
                                    // every assignment restarts iOS time-stretch (audible)
    const DRIFT_EMA = 0.4;          // BLE positions are jittery; smooth before acting
    const HOLD_RATIO = 0.4;         // device must advance ≥40% of real time to count as "playing"
    const MIN_EVAL_DT = 0.35;       // ignore bursty/duplicate packets for hold detection
    const STALLS_TO_PAUSE = 2;      // consecutive stalled samples before pausing
    let stallCount = 0;
    let lastSnapAt = 0;
    let lastRateEval = 0;
    let smoothDrift = 0;
    function syncPosition(seconds) {
        if (previewAudio) {
            const now = Date.now();
            const drift = previewAudio.currentTime - seconds;
            const canSnap = previewAudio.paused || (now - lastSnapAt) > SNAP_COOLDOWN_MS;
            if (Math.abs(drift) > HARD_SNAP_SEC && canSnap) {
                honorPendingPause();
                previewAudio.currentTime = Math.min(seconds, previewAudio.duration || seconds);
                previewAudio.playbackRate = 1;
                lastSnapAt = now;
                smoothDrift = 0;
            } else if (!previewAudio.paused) {
                // Proportional convergence on a SMOOTHED drift, re-evaluated at most
                // once a second: ~1s of drift is gone in a few seconds without the
                // audible gap of a seek or the warble of per-packet rate thrash.
                smoothDrift = smoothDrift * (1 - DRIFT_EMA) + drift * DRIFT_EMA;
                if (now - lastRateEval >= RATE_EVAL_MS) {
                    lastRateEval = now;
                    let target = 1;
                    if (Math.abs(smoothDrift) >= NUDGE_DRIFT_SEC) {
                        const nudge = Math.min(MAX_RATE_NUDGE, Math.abs(smoothDrift) * RATE_GAIN);
                        target = smoothDrift > 0 ? 1 - nudge : 1 + nudge;
                    }
                    if (Math.abs(previewAudio.playbackRate - target) >= 0.01) {
                        previewAudio.playbackRate = target;
                    }
                }
            }
            if (lastDevSec === null) {
                lastDevSec = seconds;
                lastDevWall = now;
            } else if (state.tp7Playing) {
                const dWall = (now - lastDevWall) / 1000;
                if (dWall >= MIN_EVAL_DT) {
                    const advancing = (seconds - lastDevSec) >= HOLD_RATIO * dWall;
                    if (advancing) {
                        stallCount = 0;
                        if (heldByDevice) {
                            cancelPendingPause();   // released before the tail finished
                            if (previewAudio.paused) previewAudio.play();
                            heldByDevice = false;
                        }
                    } else if (++stallCount >= STALLS_TO_PAUSE && !heldByDevice) {
                        pauseAtPosition(seconds);   // ring held → play out to the hold point
                        heldByDevice = true;
                    }
                    lastDevSec = seconds;
                    lastDevWall = now;
                }
            } else {
                lastDevSec = seconds;
                lastDevWall = now;
            }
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

        // Timeline markers render from state.timelineWords (word-level — a
        // different array than the span-level state.words), so they need their
        // own time-based scan. Old saved data has no timelineWords: fall back to
        // the span index, which then matches the markers 1:1.
        let markerIndex = activeIndex;
        if (state.timelineWords && state.timelineWords.length > 0) {
            markerIndex = -1;
            for (let i = 0; i < state.timelineWords.length; i++) {
                const word = state.timelineWords[i];
                if (seconds >= word.start && seconds <= word.end) {
                    markerIndex = i;
                    break;
                }
            }
        }

        if (activeIndex !== lastActiveWordIndex) {
            lastActiveWordIndex = activeIndex;

            const wordSpans = elements.transcriptionEl.querySelectorAll('.word');
            wordSpans.forEach((span, index) => {
                span.classList.toggle('active', index === activeIndex);
            });

            const activeSpan = activeIndex >= 0 ? wordSpans[activeIndex] : null;
            if (activeSpan) {
                const containerRect = elements.transcriptionEl.getBoundingClientRect();
                const spanRect = activeSpan.getBoundingClientRect();

                if (spanRect.top < containerRect.top || spanRect.bottom > containerRect.bottom) {
                    activeSpan.scrollIntoView({ behavior: 'smooth', block: 'center' });
                }
            }
        }

        if (markerIndex !== lastActiveMarkerIndex) {
            lastActiveMarkerIndex = markerIndex;

            const timelineWords = elements.tp7Words?.querySelectorAll('.tp7-word');
            if (timelineWords) {
                timelineWords.forEach((wordElement, index) => {
                    wordElement.classList.toggle('active', index === markerIndex);
                });
            }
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
