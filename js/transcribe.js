// Transcription API
// ==================

import { elements, log, formatTime } from './ui.js';
import { state } from './state.js';
import { loadApiKey } from './providers.js';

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
    try { params = JSON.parse(elements.paramsJson.value); } catch {}

    log(`Transcribing via ${providers[providerId].name}...`);
    log(`Endpoint: ${endpoint}`);
    log(`API Key: ${apiKey ? apiKey.slice(0,8) + '...' + apiKey.slice(-4) : 'EMPTY'}`);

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

    try {
        const headers = {};
        if (keyHeader === 'Authorization') {
            headers['Authorization'] = apiKey.startsWith('Bearer ') ? apiKey : `Bearer ${apiKey}`;
        } else {
            headers[keyHeader] = apiKey;
        }

        const response = await fetch(endpoint, {
            method: 'POST',
            headers,
            body: formData
        });

        if (!response.ok) {
            const errText = await response.text().catch(() => '');
            log(`HTTP ${response.status}`, 'error');
            log(`Error: ${errText}`, 'error');
            console.error('FULL API ERROR:', errText);
            throw new Error(`HTTP ${response.status}`);
        }

        const result = await response.json();
        log('Transcription complete', 'success');
        console.log('FULL API RESPONSE:', JSON.stringify(result, null, 2));
        log(`Words in response: ${result.words?.length || 0}`);
        return result;

    } catch (err) {
        log(`ERROR: ${err.name}`, 'error');
        log(`Message: ${err.message}`, 'error');
        log(`Endpoint: ${endpoint}`, 'error');
        log(`Provider: ${providerId}`, 'error');
        if (err.stack) {
            log(`Stack: ${err.stack.split('\n')[1]?.trim() || 'N/A'}`, 'error');
        }
        console.error('Full error:', err);
        console.error('Endpoint:', endpoint);
        console.error('Provider:', providerId);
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

    state.words = result.words || [];
    const duration = samples.length / 16000;

    elements.transcriptionEl.innerHTML = '';
    if (state.words.length > 0) {
        state.words.forEach((word, i) => {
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
    } else {
        elements.transcriptionEl.textContent = state.transcriptionText;
    }

    // Render word density on TP-7 timeline
    if (elements.tp7Words) {
        elements.tp7Words.innerHTML = '';
        state.words.forEach((word, i) => {
            const marker = document.createElement('div');
            marker.className = 'tp7-word';
            marker.style.left = (word.start / duration * 100) + '%';
            marker.style.width = Math.max(0.5, (word.end - word.start) / duration * 100) + '%';
            elements.tp7Words.appendChild(marker);
        });
    }

    state.pendingSamples = samples;
    state.audioBuffer = null;

    elements.resultSection.classList.remove('hidden');
    log(`Transcription: ${state.words.length} words`);
}

/**
 * Copy transcription text to clipboard
 */
export function copyTranscription() {
    if (!state.transcriptionText) return;
    navigator.clipboard.writeText(state.transcriptionText).then(() => {
        elements.copyBtn.textContent = 'Copied!';
        setTimeout(() => { elements.copyBtn.textContent = 'Copy'; }, 2000);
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
