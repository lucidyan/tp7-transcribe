// Audio Playback
// ===============

import { ADPCM } from './constants.js';
import { elements, log, formatTime } from './ui.js';
import { state } from './state.js';

const PCM_INT16_RANGE = 32768; // 2^15, for normalizing int16 samples to -1.0..1.0 float

/**
 * Start or toggle audio playback
 */
export async function play() {
    if (!state.lastWavBlob && !state.pendingSamples) return;

    if (state.isPlaying) {
        pause();
        return;
    }

    try {
        // Create audio element if needed (works better on iOS/Bluefy)
        if (!state.audioElement && state.lastWavBlob) {
            state.audioElement = new Audio();
            state.audioElement.src = URL.createObjectURL(state.lastWavBlob);
            state.audioElement.load();
            state.audioElement.onended = () => {
                state.isPlaying = false;
                elements.playBtn.textContent = '▶';
                state.pausedAt = 0;
            };
            state.audioElement.ontimeupdate = () => {
                if (state.isPlaying && state.audioElement) {
                    elements.currentTimeEl.textContent = formatTime(state.audioElement.currentTime);
                    highlightWord(state.audioElement.currentTime);
                    const pct = (state.audioElement.currentTime / state.audioElement.duration * 100);
                    elements.timelineProgress.style.width = pct + '%';
                    elements.timelineCursor.style.left = pct + '%';
                }
            };
            log('Audio element created');
        }

        if (state.audioElement) {
            state.audioElement.currentTime = state.pausedAt;
            await state.audioElement.play();
            state.isPlaying = true;
            elements.playBtn.textContent = '⏸';
            log('Playing...');
            return;
        }

        // Fallback to AudioContext
        if (!state.audioContext) {
            state.audioContext = new (window.AudioContext || window.webkitAudioContext)();
        }

        if (state.audioContext.state === 'suspended') {
            await state.audioContext.resume();
        }

        if (!state.audioBuffer && state.pendingSamples) {
            const nativeSampleRate = state.audioContext.sampleRate;
            const srcRate = ADPCM.SAMPLE_RATE;
            const ratio = nativeSampleRate / srcRate;
            const newLength = Math.round(state.pendingSamples.length * ratio);

            state.audioBuffer = state.audioContext.createBuffer(1, newLength, nativeSampleRate);
            const channelData = state.audioBuffer.getChannelData(0);

            for (let i = 0; i < newLength; i++) {
                const srcIdx = i / ratio;
                const idx0 = Math.floor(srcIdx);
                const idx1 = Math.min(idx0 + 1, state.pendingSamples.length - 1);
                const frac = srcIdx - idx0;
                const sample = state.pendingSamples[idx0] * (1 - frac) + state.pendingSamples[idx1] * frac;
                channelData[i] = sample / PCM_INT16_RANGE;
            }
        }

        if (!state.audioBuffer) return;

        state.sourceNode = state.audioContext.createBufferSource();
        state.sourceNode.buffer = state.audioBuffer;
        state.sourceNode.connect(state.audioContext.destination);
        state.sourceNode.onended = () => {
            if (state.isPlaying) {
                state.isPlaying = false;
                elements.playBtn.textContent = '▶';
                state.pausedAt = 0;
            }
        };

        state.startTime = state.audioContext.currentTime - state.pausedAt;
        state.sourceNode.start(0, state.pausedAt);
        state.isPlaying = true;
        elements.playBtn.textContent = '⏸';
        requestAnimationFrame(updatePlayback);
    } catch (err) {
        log(`Play error: ${err.message}`, 'error');
    }
}

/**
 * Pause audio playback
 */
export function pause() {
    if (!state.isPlaying) return;

    if (state.audioElement) {
        state.pausedAt = state.audioElement.currentTime;
        state.audioElement.pause();
    } else if (state.sourceNode) {
        state.pausedAt = state.audioContext.currentTime - state.startTime;
        state.sourceNode.stop();
    }

    state.isPlaying = false;
    elements.playBtn.textContent = '▶';
}

/**
 * Stop audio playback and reset position
 */
export function stop() {
    if (state.audioElement) {
        state.audioElement.pause();
        state.audioElement.currentTime = 0;
    } else if (state.isPlaying && state.sourceNode) {
        state.sourceNode.stop();
    }

    state.isPlaying = false;
    state.pausedAt = 0;
    elements.playBtn.textContent = '▶';
    elements.currentTimeEl.textContent = '0:00';
    elements.timelineProgress.style.width = '0%';
    elements.timelineCursor.style.left = '0%';
}

/**
 * Seek to specific time
 * @param {number} time - Time in seconds
 */
export function seekTo(time) {
    const wasPlaying = state.isPlaying;

    if (state.audioElement) {
        state.audioElement.currentTime = time;
        state.pausedAt = time;
    } else {
        if (state.isPlaying && state.sourceNode) {
            state.sourceNode.stop();
            state.isPlaying = false;
        }
        state.pausedAt = time;
    }

    elements.currentTimeEl.textContent = formatTime(time);
    highlightWord(time);

    if (wasPlaying && !state.isPlaying) play();
}

/**
 * Update playback UI (called via requestAnimationFrame)
 */
function updatePlayback() {
    if (!state.isPlaying || !state.audioBuffer) return;

    const currentTime = state.audioContext.currentTime - state.startTime;
    elements.currentTimeEl.textContent = formatTime(currentTime);
    highlightWord(currentTime);

    const duration = state.audioBuffer.duration;
    const pct = (currentTime / duration * 100);
    elements.timelineProgress.style.width = pct + '%';
    elements.timelineCursor.style.left = pct + '%';

    if (currentTime < duration) {
        requestAnimationFrame(updatePlayback);
    }
}

/**
 * Highlight word at current playback time
 * @param {number} time - Current time in seconds
 */
export function highlightWord(time) {
    document.querySelectorAll('.timeline-word.active, .word.active').forEach(el => {
        el.classList.remove('active');
    });

    for (let i = 0; i < state.words.length; i++) {
        if (time >= state.words[i].start && time < state.words[i].end) {
            const markerEl = elements.timelineWords.querySelector(`[data-index="${i}"]`);
            if (markerEl) markerEl.classList.add('active');

            const wordEl = elements.transcriptionEl.querySelector(`[data-index="${i}"]`);
            if (wordEl) {
                wordEl.classList.add('active');
                wordEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
            }
            break;
        }
    }
}

/**
 * Handle timeline click/touch for seeking
 * @param {MouseEvent|TouchEvent} e - Click or touch event
 */
export function handleTimelineSeek(e) {
    if (!state.audioBuffer) return;
    e.preventDefault();
    const rect = elements.timeline.getBoundingClientRect();
    const clientX = e.touches ? e.touches[0].clientX : e.clientX;
    const pct = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    seekTo(pct * state.audioBuffer.duration);
}
