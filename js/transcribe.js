// Transcription API
// ==================

import { ADPCM } from './lib/constants.js';
import { elements, log, formatTime } from './ui.js';
import { state } from './state.js';
import { loadApiKey } from './providers.js';
import { ADAPTERS } from './lib/asr-adapters.js';
import { saveTranscription, loadTranscriptions } from './storage.js';
import { transcribeInBrowser } from './browser-asr.js';
import { speakerText } from './lib/diarize.js';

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
function renderTimelineMarkers(items, duration, kind = 'tp7-word') {
    if (!elements.tp7Words) return;
    elements.tp7Words.innerHTML = '';
    if (!duration || !Array.isArray(items) || items.length === 0) return;
    items.forEach((item) => {
        const marker = paint(document.createElement('div'), item);
        marker.className = kind + (marker.className ? ' ' + marker.className : '');
        marker.style.left = (item.start / duration * 100) + '%';
        marker.style.width = Math.max(MIN_MARKER_WIDTH_PCT, ((item.end - item.start) / duration * 100)) + '%';
        elements.tp7Words.appendChild(marker);
    });
}

function showTranscriptionError(message, key) {
    if (key && !showingTake(key)) return;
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
 * @param {string} takeKey - Take that owns the supplied audio
 * @returns {Promise<TranscriptionResult|null>} Transcription result or null on error
 */
export async function transcribe(wavBlob, providers, takeKey) {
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
    if (endpoint.startsWith('browser:')) {
        // No upload and no key: the model runs on this machine's GPU.
        log(`Transcribing via ${providers[providerId].name}...`);
        const name = providers[providerId].name.split(' · ').slice(0, 2).join(' · ');
        // Every step goes to the log and, as the latest one, to the line under the buttons.
        const status = text => {
            log(text);
            showProgress(`${name} — ${text}`);
            // A phone can kill the page for memory without any error. The last step survives the reload.
            try { localStorage.setItem(LAST_STEP, text); } catch { /* storage full or blocked: only the hint is lost */ }
        };
        try {
            currentAbort = new AbortController();
            // The text on screen is the new model's from the first piece: the line under it names that model.
            streaming = { key: takeKey, text: '', provider: { name: providers[providerId].name, endpoint, params } };
            const result = await transcribeInBrowser(wavBlob, {
                language: params.language || 'auto',
                speakers: params.speakers !== false,
                model: params.model || 'auto',
                device: params.device || 'auto',
                threads: params.threads,
                cap: params.cap,
                runtime: params.runtime
            }, currentAbort.signal, status, segments => {
                // Text appears as each piece is recognized; speakers and click-to-seek arrive with the final result.
                streaming.text = segments.map(s => s.text).join(' ');
                showStreaming(takeKey);
            }, (ranges, duration) => {
                // Where the voice detector heard speech, drawn at once; words replace it when they arrive.
                streaming.speech = [ranges, duration];
                if (!takeKey || showingTake(takeKey)) renderTimelineMarkers(ranges, duration, 'tp7-word speech');
            });
            if (!result.segments.length) log('No speech found in this recording', 'error');
            log(`Done: ${result.segments.length} segments, ${result.words?.length || 0} words`, 'success');
            result._provider = { id: providerId, name: providers[providerId].name, endpoint, keyHeader, params };
            return result;
        } catch (err) {
            const cancelled = err.name === 'AbortError';
            log(cancelled ? 'Transcription cancelled' : `${err.name}: ${err.message}`, 'error');
            showTranscriptionError(cancelled ? 'Transcription cancelled' : `Transcription failed: ${err.message}`, takeKey);
            // The grey "speech found here" marks belong to the run that just ended.
            if (!takeKey || showingTake(takeKey)) renderTimelineMarkers([], 0);
            return null;
        } finally {
            currentAbort = null;
            streaming = null;
            showProgress();
            localStorage.removeItem(LAST_STEP); // ended one way or another with the page still alive
        }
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
        // A cloud provider reports nothing until it answers: say where the audio went and that we wait.
        showProgress(`${providers[providerId].name} — ${(wavBlob.size / 1048576).toFixed(1)} MB sent to ${endpointUrl.host}, waiting for the answer`);
        let result;
        const adapter = ADAPTERS[providers[providerId].adapter];
        if (adapter) {
            result = await adapter({ audio: wavBlob, endpoint: endpoint.replace(/\/+$/, ''), apiKey, params,
                signal: currentAbort.signal });
            log(`Done in ${Math.round((Date.now() - t0) / 1000)}s`, 'success');
        } else {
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
                showTranscriptionError(`Transcription failed: HTTP ${response.status}`, takeKey);
                return null;
            }

            log(`Server accepted, done in ${took}s (HTTP ${response.status}) — parsing result…`, 'success');
            result = await response.json();
        }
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
            showTranscriptionError('Transcription cancelled', takeKey);
            return null;
        }
        log(`${err.name}: ${err.message}`, 'error');
        if (err.message === 'Failed to fetch' || err.message === 'Load failed') {
            log('Network error - check internet/VPN', 'error');
        }
        showTranscriptionError(`Transcription failed: ${err.message}`, takeKey);
        return null;
    } finally {
        // A settled request must not be abortable later (e.g. by batch Stop)
        currentAbort = null;
        showProgress();
    }
}

// One colour per speaker, shared by the timeline, the text and the summary. The first is the app's accent.
const SPEAKER_COLORS = ['var(--accent)', '#4fc3f7', '#aed581', '#ba68c8', '#ffd54f', '#f06292'];

/** Tint an element with its speaker's colour. Items without a speaker keep the stylesheet's look. */
function paint(el, item) {
    if (!Number.isInteger(item.speaker)) return el;
    el.style.setProperty('--speaker', SPEAKER_COLORS[item.speaker % SPEAKER_COLORS.length]);
    el.classList.add('spoken');
    return el;
}

// The in-browser transcription now running: its take and the text recognized so far.
let streaming = null;

const LAST_STEP = 'tp7-asr-last-step';

/** Called once at start-up: if the last local transcription never ended, say at which step the page went away. */
export function reportInterruptedRun() {
    const step = localStorage.getItem(LAST_STEP);
    if (!step) return;
    localStorage.removeItem(LAST_STEP);
    log(`The page was closed or reloaded during the last local transcription. Last step: ${step}`, 'error');
}

/** One visible line under the buttons: which model is working and on what. Empty when idle. */
function showProgress(text = '') {
    const el = document.getElementById('transcribe-status');
    if (el) el.textContent = text;
}

/**
 * Show the running transcription's text so far, if `key` is its take and that take is on screen.
 * Also called when the user comes back to the take, so the unfinished text returns instead of a saved one.
 * @returns {boolean} whether it was shown
 */
export function showStreaming(key) {
    if (!streaming || streaming.key !== key || (key && !showingTake(key))) return false;
    renderSpeakerStats([]);
    updateProviderMeta(streaming.provider);
    // What is on screen is the unfinished text: Copy, playback highlight and the timeline must not
    // keep working from the previous transcript's words.
    state.transcriptionText = streaming.text;
    state.words = [];
    state.timelineWords = [];
    renderTimelineMarkers(...(streaming.speech || [[], 0]), 'tp7-word speech');
    elements.transcriptionEl.textContent = streaming.text + ' …';
    elements.transcriptionEl.scrollTop = elements.transcriptionEl.scrollHeight;
    elements.resultSection.classList.remove('hidden');
    return true;
}

/** A label on its own line wherever the speaker changes. Providers without speakers leave the field out. */
function appendSpeaker(item, previous) {
    if (!Number.isInteger(item.speaker) || item.speaker === previous?.speaker) return;
    const label = document.createElement('span');
    label.className = 'speaker';
    label.textContent = 'Speaker ' + (item.speaker + 1);
    elements.transcriptionEl.appendChild(paint(label, item));
}

/** A small line above the text: who spoke for how long. Empty when the transcript has no speakers. */
function renderSpeakerStats(items) {
    let el = document.getElementById('speaker-stats');
    if (!el) {
        el = document.createElement('div');
        el.id = 'speaker-stats';
        el.className = 'speaker-stats';
        elements.transcriptionEl.parentNode.insertBefore(el, elements.transcriptionEl);
    }
    el.replaceChildren();
    const spoke = new Map();
    for (const item of items) {
        if (Number.isInteger(item.speaker)) spoke.set(item.speaker, (spoke.get(item.speaker) || 0) + item.end - item.start);
    }
    const total = [...spoke.values()].reduce((a, b) => a + b, 0);
    for (const [speaker, seconds] of [...spoke].sort((a, b) => a[0] - b[0])) {
        const entry = paint(document.createElement('span'), { speaker });
        entry.textContent = `Speaker ${speaker + 1} · ${formatTime(seconds)} · ${Math.round(seconds / total * 100)}%`;
        el.appendChild(entry);
    }
}

// Selections can change while the provider is working or storage is encrypting.
function showingTake(key) {
    if (state.characteristic) {
        return key === state.selection && (!state.transcriptKey || state.transcriptKey === key);
    }
    return key === (state.transferredTake?.key || state.transcriptKey);
}

function seekWord(key, seconds) {
    if (key && showingTake(key) && (state.selection === key || state.transferredTake?.key === key)) {
        onWordSeek?.(seconds);
    }
}

export async function displayTranscription(result, samples, take) {
    if (!take) return;
    const { key, filename } = take;
    const segments = Array.isArray(result?.segments) ? result.segments : [];
    const words = Array.isArray(result?.words) ? result.words : [];
    const spans = segments.length ? segments : words;
    const provider = result?._provider;
    if (!result?.text) {
        if (showingTake(key)) {
            state.transcriptionText = '';
            state.words = [];
            state.timelineWords = [];
            elements.transcriptionEl.textContent = 'No transcription available';
            renderSpeakerStats([]);
        }
        return;
    }
    // Save under the file the audio was actually transferred from — the device
    // may have navigated elsewhere (currentFilename) since the transfer.
    try {
        await saveTranscription(key, {
            text: result.text,
            words: spans,
            // Optional field: only persisted when word-level markers differ
            // from words; displaySavedTranscription falls back to words.
            timelineWords: words.length && segments.length ? words : undefined,
            ...take,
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
    if (!showingTake(key)) {
        log('Finished transcription for ' + filename);
        return;
    }
    state.transcriptKey = key;
    state.transcriptionText = result.text;

    // Segments drive the text spans (punctuation); word-level timestamps, when
    // present, drive the timeline markers for density.
    state.words = spans;
    state.timelineWords = words.length > 0 ? words : state.words;
    // Without samples, skip duration-dependent parts (markers) instead of crashing.
    const duration = samples ? samples.length / ADPCM.SAMPLE_RATE : 0;

    elements.transcriptionEl.innerHTML = '';
    if (segments.length > 0) {
        // Display segments with punctuation
        segments.forEach((seg, i) => {
            appendSpeaker(seg, segments[i - 1]);
            const span = paint(document.createElement('span'), seg);
            span.classList.add('word', 'segment');
            span.textContent = (seg.text || '').trim() + ' ';
            span.dataset.index = i;
            span.dataset.start = seg.start;
            span.addEventListener('click', () => {
                seekWord(key, seg.start);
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
                seekWord(key, word.start);
            });
            elements.transcriptionEl.appendChild(span);
        });
        log(`Transcription: ${words.length} words`);
    } else {
        elements.transcriptionEl.textContent = state.transcriptionText;
        log(`Transcription: plain text`);
    }

    renderTimelineMarkers(state.timelineWords, duration);
    renderSpeakerStats(state.words);

    elements.resultSection.classList.remove('hidden');

    // Show provider info
    if (provider) {
        updateProviderMeta(provider);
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
        const text = (Number.isInteger(item.speaker) ? `Speaker ${item.speaker + 1}: ` : '') +
            (item.text || item.word || '').trim();
        return `${++n}\n${formatSrtTime(item.start)} --> ${formatSrtTime(item.end)}\n${text}`;
    }).join('\n\n');
}

/**
 * Get stored JSON for current file
 * @returns {Promise<string>}
 */
async function generateJSON() {
    const key = state.transcriptKey;
    if (!key) return '{}';
    const all = await loadTranscriptions();
    const data = all[key];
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
        // Speaker labels are built for the clipboard only and never stored in the text.
        content = state.words?.some(w => Number.isInteger(w.speaker))
            ? speakerText(state.words) : state.transcriptionText;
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
        // An in-browser provider has no host: nothing to add, and no dangling separator.
        try { parts.push(new URL(provider.endpoint).hostname); } catch { /* skip */ }
        if (!parts.at(-1)) parts.pop();
    }
    el.textContent = parts.join(' · ');
}

/**
 * Display a saved transcription from storage (text only, no player features)
 * @param {Object} data - Stored transcription data
 */
export function displaySavedTranscription(data, key) {
    state.transcriptKey = data.text ? key : null;
    // Earlier builds stored the labels inside the text.
    state.transcriptionText = (data.text || '').replace(/^Speaker \d+: /gm, '');
    // Defensive: imported data may carry words of the wrong type
    state.words = Array.isArray(data.words)
        ? data.words.filter(w => w && typeof w === 'object')
        : [];
    state.timelineWords = Array.isArray(data.timelineWords) && data.timelineWords.length > 0
        ? data.timelineWords
        : state.words;

    // Rebuild markers from the saved timestamps (they carry start/end), so the
    // timeline matches THIS file instead of keeping the previous file's markers.
    const matchesRecorder = !state.characteristic || key === state.selection;
    renderTimelineMarkers(matchesRecorder ? state.timelineWords : [], data.duration || state.tp7FileDuration);

    renderSpeakerStats(matchesRecorder ? state.words : []);
    elements.transcriptionEl.innerHTML = '';
    if (matchesRecorder && state.words.length > 0) {
        state.words.forEach((item, i) => {
            appendSpeaker(item, state.words[i - 1]);
            const span = paint(document.createElement('span'), item);
            span.classList.add('word');
            span.textContent = (item.text || item.word || '').trim() + ' ';
            span.dataset.index = i;
            span.dataset.start = item.start;
            span.addEventListener('click', () => {
                seekWord(key, item.start);
            });
            elements.transcriptionEl.appendChild(span);
        });
    } else {
        elements.transcriptionEl.textContent = state.transcriptionText || 'No transcription available';
    }
    elements.resultSection.classList.toggle('hidden', !data.text);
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
    const basename = (state.transferredFilename || 'tp7_audio').replace(/^.*\//, '').replace(/\.wav$/i, '');
    a.download = state.downloadName || basename + '.wav';
    a.click();
    URL.revokeObjectURL(url);
}
