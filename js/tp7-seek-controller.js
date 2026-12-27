// TP-7 Seek Slider Controller
// ==========================

import { elements, formatTime } from './ui.js';
import { state } from './state.js';

/**
 * @param {(seconds: number) => void} onSeek
 */
export function initTp7SeekController(onSeek) {
    let seekFired = false;

    function handleTp7SeekDrag() {
        state.sliderDragging = true;
        seekFired = false;
        const value = parseFloat(elements.tp7Seek.value);

        if (state.tp7FileDuration <= 0) return;

        const seconds = (value / 100) * state.tp7FileDuration;
        elements.tp7Current.textContent = formatTime(seconds);
    }

    function handleTp7SeekRelease() {
        if (seekFired) return;
        seekFired = true;
        state.sliderDragging = false;

        if (state.tp7FileDuration <= 0) return;

        const value = parseFloat(elements.tp7Seek.value);
        const seconds = (value / 100) * state.tp7FileDuration;
        onSeek(seconds);
    }

    function updateSliderFromTouch(event) {
        const touch = event.touches[0];
        const rect = elements.tp7Seek.getBoundingClientRect();
        const percentage = Math.max(0, Math.min(100, ((touch.clientX - rect.left) / rect.width) * 100));

        elements.tp7Seek.value = percentage;

        if (state.tp7FileDuration > 0) {
            const seconds = (percentage / 100) * state.tp7FileDuration;
            elements.tp7Current.textContent = formatTime(seconds);
        }
    }

    elements.tp7Seek.addEventListener('keydown', event => {
        if (!['ArrowLeft', 'ArrowRight', 'ArrowDown', 'ArrowUp'].includes(event.key)) return;
        event.preventDefault();
        const direction = ['ArrowRight', 'ArrowUp'].includes(event.key) ? 1 : -1;
        onSeek(state.tp7CurrentPosition + direction * (event.shiftKey ? 5 : 1));
    });
    elements.tp7Seek.addEventListener('input', handleTp7SeekDrag);
    elements.tp7Seek.addEventListener('change', handleTp7SeekRelease);
    elements.tp7Seek.addEventListener('mouseup', handleTp7SeekRelease);
    elements.tp7Seek.addEventListener('touchend', handleTp7SeekRelease, { passive: true });
    elements.tp7Seek.addEventListener('touchcancel', () => {
        state.sliderDragging = false;
        seekFired = true;
        elements.tp7Current.textContent = formatTime(state.tp7CurrentPosition);
        elements.tp7Seek.value = state.tp7FileDuration ? 100 * state.tp7CurrentPosition / state.tp7FileDuration : 0;
    }, { passive: true });

    elements.tp7Seek.addEventListener('touchstart', (event) => {
        event.preventDefault();
        seekFired = false;
        state.sliderDragging = true;
        updateSliderFromTouch(event);
    }, { passive: false });

    elements.tp7Seek.addEventListener('touchmove', (event) => {
        event.preventDefault();
        updateSliderFromTouch(event);
    }, { passive: false });
}
