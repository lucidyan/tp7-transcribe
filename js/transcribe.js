// Transcription API
// ==================

import { ADPCM } from './lib/constants.js';
import { elements, log, formatTime } from './ui.js';
import { state } from './state.js';
import { loadApiKey } from './providers.js';
import { saveTranscription, loadTranscriptions } from './storage.js';

const MIN_MARKER_WIDTH_PCT = 0.5;
const COPIED_FEEDBACK_MS = 2000;
const LOCAL_ENDPOINT_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

// Will be set by main.js
let onWordSeek = null;
export function setWordSeekCallback(fn) {
    onWordSeek = fn;
}

let currentAbort = null;

/** Abort the in-flight transcription request, if any. */
export function cancelTranscription() {
    currentAbort?.abort();
}

// Rebuild the TP-7 timeline markers from state.timelineWords, which may be
// denser than the text spans (word-level vs segment-level) — the preview
// controller matches markers by TIME over state.timelineWords, not by index.
function renderTimelineMarkers(items, duration) {
    if (!elements.tp7Words) return;
    elements.tp7Words.innerHTML = '';
    if (!duration || !Array.isArray(items) || items.length === 0) return;
    items.forEach((item) => {
        const marker = document.createElement('div');
        marker.className = 'tp7-word';
        marker.style.left = (item.start / duration * 100) + '%';
        marker.style.width = Math.max(MIN_MARKER_WIDTH_PCT, ((item.end - item.start) / duration * 100)) + '%';
        elements.tp7Words.appendChild(marker);
    });
}

function showTranscriptionError(message) {
    elements.transcriptionEl.textContent = message;
    elements.transcriptionEl.style.color = 'var(--error-color, #e74c3c)';
    elements.resultSection.classList.remove('hidden');
    setTimeout(() => { elements.transcriptionEl.style.color = ''; }, 5000);
}

/**
 * Parse an endpoint URL, enforcing the HTTPS-or-localhost policy.
 * Shared with the provider Test probe so it can't accept endpoints
 * the real send would refuse.
 * @param {string} endpoint
 * @returns {URL|null}
 */
export function parseAllowedEndpoint(endpoint) {
    let url;
    try {
        url = new URL(endpoint);
    } catch {
        log('Invalid endpoint URL', 'error');
        return null;
    }

    const isLocalHttp = url.protocol === 'http:' && LOCAL_ENDPOINT_HOSTS.has(url.hostname);
    if (url.protocol !== 'https:' && !isLocalHttp) {
        log('Refusing to send API key to non-HTTPS remote endpoint', 'error');
        return null;
    }

    return url;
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

    const endpoint = elements.endpointInput.value.trim();
    const keyHeader = elements.keyHeaderInput.value;
    let params;
    try {
        params = JSON.parse(elements.paramsJson.value);
        // 'null', arrays and scalars parse fine but aren't param maps
        if (params === null || typeof params !== 'object' || Array.isArray(params)) {
            throw new Error('params must be a JSON object');
        }
    } catch {
        log('Invalid params JSON, using provider defaults', 'error');
        params = providers[providerId]?.defaultParams || {};
    }

    if (!endpoint) {
        log('No endpoint configured', 'error');
        return null;
    }
    const endpointUrl = parseAllowedEndpoint(endpoint);
    if (!endpointUrl) return null;

    // Local servers (http://localhost) need no auth — only require a key for remote endpoints.
    const isLocal = endpointUrl.protocol === 'http:' && LOCAL_ENDPOINT_HOSTS.has(endpointUrl.hostname);
    const apiKey = await loadApiKey(providerId);
    if (!apiKey && !isLocal) {
        log('Enter API key in Settings', 'error');
        elements.settingsBlock.classList.remove('collapsed');
        return null;
    }

    log(`Transcribing via ${providers[providerId].name}...`);
    log(`Endpoint: ${endpointUrl.host}`);
    log(`API Key: ${apiKey ? `set (${apiKey.length} chars)` : 'EMPTY'}`);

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
    if (apiKey) {
        if (keyHeader === 'Authorization') {
            headers['Authorization'] = apiKey.startsWith('Bearer ') ? apiKey : `Bearer ${apiKey}`;
        } else {
            headers[keyHeader] = apiKey;
        }
    }

    try {
        currentAbort = new AbortController();
        const t0 = Date.now();
        log(`Uploading audio (${(wavBlob.size / 1048576).toFixed(1)} MB) to ${endpointUrl.host}…`);
        const response = await fetch(endpoint, {
            method: 'POST',
            headers,
            body: formData,
            redirect: 'error',
            signal: currentAbort.signal
        });
        const took = Math.round((Date.now() - t0) / 1000);

        if (!response.ok) {
            const errText = await response.text().catch(() => '');
            log(`Server rejected after ${took}s — HTTP ${response.status}: ${errText.slice(0, 200)}`, 'error');
            showTranscriptionError(`Transcription failed: HTTP ${response.status}`);
            return null;
        }

        log(`Server accepted, done in ${took}s (HTTP ${response.status}) — parsing result…`, 'success');
        const result = await response.json();
        // whisper.cpp nests word timestamps inside each segment; OpenAI/ElevenLabs
        // return them flat. Surface nested words as a top-level `words` array so the
        // word-level timeline density / click-to-seek path works for every provider.
        if (!result.words?.length && Array.isArray(result.segments)) {
            const nested = result.segments.flatMap(s => Array.isArray(s.words) ? s.words : []);
            if (nested.length) result.words = nested;
        }
        log(`Done: ${result.segments?.length || 0} segments, ${result.words?.length || 0} words`, 'success');
        result._provider = {
            id: providerId,
            name: providers[providerId].name,
            endpoint,
            keyHeader,
            params
        };
        return result;

    } catch (err) {
        if (err.name === 'AbortError') {
            log('Transcription cancelled', 'error');
            showTranscriptionError('Transcription cancelled');
            return null;
        }
        log(`${err.name}: ${err.message}`, 'error');
        if (err.message === 'Failed to fetch' || err.message === 'Load failed') {
            log('Network error - check internet/VPN', 'error');
        }
        showTranscriptionError(`Transcription failed: ${err.message}`);
        return null;
    } finally {
        // A settled request must not be abortable later (e.g. by batch Stop)
        currentAbort = null;
    }
}

/**
 * Display transcription result in UI
 * @param {TranscriptionResult} result - Transcription result
 * @param {number[]|null} samples - PCM samples for duration calculation — the
 *   caller's snapshot from BEFORE awaiting transcribe(); a TRACK_EVENT during
 *   the request may have reset state.transferredSamples
 * @param {string} [filename] - Save key snapshot; falls back to state
 */
export async function displayTranscription(result, samples, filename) {
    state.transcriptionText = result?.text || '';

    if (!state.transcriptionText) {
        state.words = [];
        state.timelineWords = [];
        elements.transcriptionEl.textContent = 'No transcription available';
        return;
    }

    // Prefer segments (have punctuation), fall back to words
    const segments = Array.isArray(result.segments) ? result.segments : [];
    const words = Array.isArray(result.words) ? result.words : [];

    // Segments drive the text spans (punctuation); word-level timestamps, when
    // present, drive the timeline markers for density.
    state.words = segments.length > 0 ? segments : words;
    state.timelineWords = words.length > 0 ? words : state.words;
    // Without samples, skip duration-dependent parts (markers) instead of crashing.
    const duration = samples ? samples.length / ADPCM.SAMPLE_RATE : 0;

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

    renderTimelineMarkers(state.timelineWords, duration);

    elements.resultSection.classList.remove('hidden');

    // Show provider info
    const provider = result._provider;
    if (provider) {
        updateProviderMeta(provider);
    }

    // Save under the file the audio was actually transferred from — the device
    // may have navigated elsewhere (currentFilename) since the transfer.
    const saveKey = filename || state.transferredFilename || state.currentFilename;
    if (saveKey) {
        try {
            await saveTranscription(saveKey, {
                text: state.transcriptionText,
                words: state.words,
                // Optional field: only persisted when word-level markers differ
                // from words; displaySavedTranscription falls back to words.
                timelineWords: state.timelineWords !== state.words ? state.timelineWords : undefined,
                date: state.tp7RecordDate?.toISOString() || null,
                duration: state.tp7FileDuration,
                sampleRate: state.tp7SampleRate,
                numTracks: state.tp7NumTracks,
                transcribedAt: new Date().toISOString(),
                provider: provider ? {
                    id: provider.id,
                    name: provider.name,
                    endpoint: provider.endpoint,
                    keyHeader: provider.keyHeader,
                    params: provider.params
                } : null
            });
        } catch (err) {
            log(`Failed to save transcription: ${err.message}`, 'error');
        }
    }
}

/**
 * Format seconds as SRT timestamp HH:MM:SS,mmm
 * @param {number} seconds
 * @returns {string}
 */
function formatSrtTime(seconds) {
    // Work in whole milliseconds so rounding carries into seconds (1.9996s must
    // become 00:00:02,000, not 00:00:01,1000); clamp NaN/Infinity/negatives to 0.
    const totalMs = Number.isFinite(seconds) ? Math.max(0, Math.round(seconds * 1000)) : 0;
    const h = Math.floor(totalMs / 3600000);
    const m = Math.floor((totalMs % 3600000) / 60000);
    const s = Math.floor((totalMs % 60000) / 1000);
    const ms = totalMs % 1000;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
}

/**
 * Generate SRT subtitle text from word/segment timestamps
 * @param {Array<{text?: string, word?: string, start: number, end: number}>} items
 * @returns {string}
 */
function generateSRT(items) {
    if (!items || items.length === 0) return state.transcriptionText || '';
    let n = 0;
    return items.filter(item => (item.text || item.word || '').trim()).map(item => {
        const text = (item.text || item.word || '').trim();
        return `${++n}\n${formatSrtTime(item.start)} --> ${formatSrtTime(item.end)}\n${text}`;
    }).join('\n\n');
}

/**
 * Get stored JSON for current file
 * @returns {Promise<string>}
 */
async function generateJSON() {
    if (!state.currentFilename) return '{}';
    const all = await loadTranscriptions();
    const data = all[state.currentFilename];
    return data ? JSON.stringify(data, null, 2) : '{}';
}

const FORMAT_LABELS = { text: 'Copy', srt: 'Copy SRT', json: 'Copy JSON' };
let activeFormat = 'text';

function updateCopyLabel(label) {
    elements.copyBtn.textContent = label || FORMAT_LABELS[activeFormat];
}

/**
 * Copy transcription to clipboard in the active format
 */
async function copyActive() {
    if (!state.transcriptionText) return;
    let content;
    if (activeFormat === 'srt') {
        content = generateSRT(state.words);
    } else if (activeFormat === 'json') {
        content = await generateJSON();
    } else {
        content = state.transcriptionText;
    }
    await navigator.clipboard.writeText(content);
    updateCopyLabel('Copied!');
    setTimeout(() => updateCopyLabel(), COPIED_FEEDBACK_MS);
}

/**
 * Wire up split button: main = copy in active format, arrow = format selector
 */
export function initCopyButtons() {
    // Main button: copy in active format
    elements.copyBtn.addEventListener('click', () => copyActive());

    // Arrow: toggle format selector
    elements.copyArrow.addEventListener('click', (e) => {
        e.stopPropagation();
        elements.copyMenu.classList.toggle('open');
    });

    // Menu items: select format, update label, close
    elements.copyMenu.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-format]');
        if (!btn) return;
        e.stopPropagation();
        // Update selection
        elements.copyMenu.querySelectorAll('button').forEach(b => b.classList.remove('selected'));
        btn.classList.add('selected');
        activeFormat = btn.dataset.format;
        updateCopyLabel();
        elements.copyMenu.classList.remove('open');
    });

    // Click anywhere else: close menu
    document.addEventListener('click', (e) => {
        if (!e.target.closest('.split-btn')) {
            elements.copyMenu.classList.remove('open');
        }
    });
}

/**
 * Update provider metadata display below transcription
 */
function updateProviderMeta(provider) {
    let el = document.getElementById('provider-meta');
    if (!el) {
        el = document.createElement('div');
        el.id = 'provider-meta';
        el.className = 'provider-meta';
        elements.transcriptionEl.parentNode.insertBefore(el, elements.transcriptionEl.nextSibling);
    }
    const parts = [provider.name];
    if (provider.params?.model) parts.push(provider.params.model);
    if (provider.endpoint) {
        try { parts.push(new URL(provider.endpoint).hostname); } catch { /* skip */ }
    }
    el.textContent = parts.join(' · ');
}

/**
 * Display a saved transcription from storage (text only, no player features)
 * @param {Object} data - Stored transcription data
 */
export function displaySavedTranscription(data) {
    state.transcriptionText = data.text || '';
    // Defensive: imported data may carry words of the wrong type
    state.words = Array.isArray(data.words)
        ? data.words.filter(w => w && typeof w === 'object')
        : [];
    state.timelineWords = Array.isArray(data.timelineWords) && data.timelineWords.length > 0
        ? data.timelineWords
        : state.words;

    // Rebuild markers from the saved timestamps (they carry start/end), so the
    // timeline matches THIS file instead of keeping the previous file's markers.
    renderTimelineMarkers(state.timelineWords, data.duration || state.tp7FileDuration);

    elements.transcriptionEl.innerHTML = '';
    if (state.words.length > 0) {
        state.words.forEach((item, i) => {
            const span = document.createElement('span');
            span.className = 'word';
            span.textContent = (item.text || item.word || '').trim() + ' ';
            span.dataset.index = i;
            span.dataset.start = item.start;
            span.addEventListener('click', () => {
                if (onWordSeek) onWordSeek(item.start);
            });
            elements.transcriptionEl.appendChild(span);
        });
    } else {
        elements.transcriptionEl.textContent = state.transcriptionText || 'No transcription available';
    }
    elements.resultSection.classList.remove('hidden');
    if (data.provider) {
        updateProviderMeta(data.provider);
    } else {
        const el = document.getElementById('provider-meta');
        if (el) el.textContent = '';
    }
}

/**
 * Download audio as WAV file
 */
export function downloadWav() {
    if (!state.lastWavBlob) return;
    const url = URL.createObjectURL(state.lastWavBlob);
    const a = document.createElement('a');
    a.href = url;
    const basename = (state.currentFilename || 'tp7_audio').replace(/^.*\//, '').replace(/\.wav$/i, '');
    a.download = basename + '.wav';
    a.click();
    URL.revokeObjectURL(url);
}
