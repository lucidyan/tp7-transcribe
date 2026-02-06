// Transcription API
// ==================

import { ADPCM } from './constants.js';
import { elements, log, formatTime } from './ui.js';
import { state } from './state.js';
import { loadApiKey } from './providers.js';

const API_KEY_PREFIX_LEN = 8;
const API_KEY_SUFFIX_LEN = 4;
const ERROR_TEXT_MAX_LEN = 100;
const MIN_MARKER_WIDTH_PCT = 0.5;
const COPIED_FEEDBACK_MS = 2000;

// Will be set by main.js
let onWordSeek = null;
export function setWordSeekCallback(fn) {
    onWordSeek = fn;
}

/**
 * @typedef {import('./providers.js').Providers} Providers
 */

/**
 * @typedef {Object} TranscriptionResult
 * @property {string} text - Full transcription text
 * @property {Array<{text?: string, word?: string, start: number, end: number}>} [words] - Word-level timestamps
 */

/**
 * Transcribe audio using configured provider API
 * @param {Blob} wavBlob - WAV audio blob
 * @param {Providers} providers - Provider configurations
 * @returns {Promise<TranscriptionResult|null>} Transcription result or null on error
 */
export async function transcribe(wavBlob, providers) {
    const providerId = elements.providerSelect.value;
    const apiKey = await loadApiKey(providerId);
    if (!apiKey) {
        log('Enter API key in Settings', 'error');
        elements.settingsBlock.classList.remove('collapsed');
        return null;
    }

    const endpoint = elements.endpointInput.value;
    const keyHeader = elements.keyHeaderInput.value;
    let params = {};
    try { params = JSON.parse(elements.paramsJson.value); } catch {
        log('Invalid params JSON, using defaults', 'error');
    }

    log(`Transcribing via ${providers[providerId].name}...`);
    log(`Endpoint: ${endpoint}`);
    log(`API Key: ${apiKey ? apiKey.slice(0, API_KEY_PREFIX_LEN) + '...' + apiKey.slice(-API_KEY_SUFFIX_LEN) : 'EMPTY'}`);

    if (!endpoint) {
        log('No endpoint configured', 'error');
        return null;
    }

    const formData = new FormData();
    // Convert Blob to File for iOS compatibility
    const file = new File([wavBlob], 'audio.wav', { type: 'audio/wav' });
    formData.append('file', file);

    for (const [key, value] of Object.entries(params)) {
        if (Array.isArray(value)) {
            value.forEach(v => formData.append(`${key}[]`, v));
        } else {
            formData.append(key, value);
        }
    }

    const headers = {};
    if (keyHeader === 'Authorization') {
        headers['Authorization'] = apiKey.startsWith('Bearer ') ? apiKey : `Bearer ${apiKey}`;
    } else {
        headers[keyHeader] = apiKey;
    }

    try {
        const response = await fetch(endpoint, {
            method: 'POST',
            headers,
            body: formData
        });

        if (!response.ok) {
            const errText = await response.text().catch(() => '');
            log(`HTTP ${response.status}: ${errText.slice(0, ERROR_TEXT_MAX_LEN)}`, 'error');
            return null;
        }

        const result = await response.json();
        log(`Done: ${result.segments?.length || 0} segments, ${result.words?.length || 0} words`, 'success');
        console.log('FULL RESPONSE:', JSON.stringify(result, null, 2));
        return result;

    } catch (err) {
        log(`${err.name}: ${err.message}`, 'error');
        if (err.message === 'Failed to fetch' || err.message === 'Load failed') {
            log('Network error - check internet/VPN', 'error');
        }
        return null;
    }
}

/**
 * Display transcription result in UI
 * @param {TranscriptionResult} result - Transcription result
 * @param {number[]} samples - PCM samples for duration calculation
 */
export function displayTranscription(result, samples) {
    state.transcriptionText = result?.text || '';

    if (!state.transcriptionText) {
        elements.transcriptionEl.textContent = 'No transcription available';
        return;
    }

    // Prefer segments (have punctuation), fall back to words
    const segments = result.segments || [];
    const words = result.words || [];

    // Use segments for display (includes punctuation), words for timeline density
    state.words = segments.length > 0 ? segments : words;
    const duration = samples.length / ADPCM.SAMPLE_RATE;

    elements.transcriptionEl.innerHTML = '';
    if (segments.length > 0) {
        // Display segments with punctuation
        segments.forEach((seg, i) => {
            const span = document.createElement('span');
            span.className = 'word segment';
            span.textContent = (seg.text || '').trim() + ' ';
            span.dataset.index = i;
            span.dataset.start = seg.start;
            span.addEventListener('click', () => {
                if (onWordSeek) onWordSeek(seg.start);
            });
            elements.transcriptionEl.appendChild(span);
        });
        log(`Transcription: ${segments.length} segments`);
    } else if (words.length > 0) {
        // Fall back to words
        words.forEach((word, i) => {
            const span = document.createElement('span');
            span.className = 'word';
            const wordText = word.text || word.word || '';
            span.textContent = wordText + ' ';
            span.dataset.index = i;
            span.dataset.start = word.start;
            span.addEventListener('click', () => {
                if (onWordSeek) onWordSeek(word.start);
            });
            elements.transcriptionEl.appendChild(span);
        });
        log(`Transcription: ${words.length} words`);
    } else {
        elements.transcriptionEl.textContent = state.transcriptionText;
        log(`Transcription: plain text`);
    }

    // Render density on TP-7 timeline (use words if available, else segments)
    const timelineItems = words.length > 0 ? words : segments;
    if (elements.tp7Words && timelineItems.length > 0) {
        elements.tp7Words.innerHTML = '';
        timelineItems.forEach((item) => {
            const marker = document.createElement('div');
            marker.className = 'tp7-word';
            marker.style.left = (item.start / duration * 100) + '%';
            marker.style.width = Math.max(MIN_MARKER_WIDTH_PCT, ((item.end - item.start) / duration * 100)) + '%';
            elements.tp7Words.appendChild(marker);
        });
    }

    state.pendingSamples = samples;

    elements.resultSection.classList.remove('hidden');
}

/**
 * Copy transcription text to clipboard
 */
export function copyTranscription() {
    if (!state.transcriptionText) return;
    navigator.clipboard.writeText(state.transcriptionText).then(() => {
        elements.copyBtn.textContent = 'Copied!';
        setTimeout(() => { elements.copyBtn.textContent = 'Copy'; }, COPIED_FEEDBACK_MS);
    });
}

/**
 * Download audio as WAV file
 */
export function downloadWav() {
    if (!state.lastWavBlob) return;
    const url = URL.createObjectURL(state.lastWavBlob);
    const a = document.createElement('a');
    a.href = url;
    a.download = (state.currentFilename || 'tp7_audio') + '.wav';
    a.click();
    URL.revokeObjectURL(url);
}
