// TP-7 Transcriber - Main Entry Point
// ====================================

// Build timestamp for debug (injected by serve.py for local dev)
// __BUILD_TIME_INJECT__

import { elements, initElements, log, formatTime, sleep } from './ui.js';
import { state } from './state.js';
import { connect, disconnect, tp7Play, tp7Pause, tp7Stop, tp7SeekTo, setPreviewCallbacks } from './ble.js';
import { transcribe, displayTranscription, copyTranscription, downloadWav, setWordSeekCallback } from './transcribe.js';
import { runTransfer } from './transfer.js';
import { BUILTIN_PROVIDERS, loadProviders, saveCustomProviders, loadApiKey, saveApiKey } from './providers.js';

// Initialize
initElements();

// Check BLE support
if (!navigator.bluetooth) {
    document.getElementById('ble-warning').classList.remove('hidden');
}

// Provider management
let providers = loadProviders();

function renderProviderSelect() {
    const current = elements.providerSelect.value;
    elements.providerSelect.innerHTML = '';
    for (const [id, config] of Object.entries(providers)) {
        const opt = document.createElement('option');
        opt.value = id;
        opt.textContent = config.name;
        elements.providerSelect.appendChild(opt);
    }
    if (providers[current]) elements.providerSelect.value = current;
}

async function loadProviderSettings() {
    const id = elements.providerSelect.value;
    const config = providers[id];
    if (!config) return;

    if (config.info) {
        elements.providerInfoEl.textContent = config.info;
        elements.providerInfoRow.style.display = 'block';
    } else {
        elements.providerInfoRow.style.display = 'none';
    }

    elements.endpointInput.value = localStorage.getItem(`${id}_endpoint`) || config.endpoint;
    elements.keyHeaderInput.value = localStorage.getItem(`${id}_keyHeader`) || config.keyHeader;
    const key = await loadApiKey(id);
    elements.apiKeyInput.value = key ? '••••••••' : '';
    elements.apiKeyInput.dataset.hasKey = key ? 'true' : 'false';
    elements.paramsJson.value = localStorage.getItem(`${id}_params`) || JSON.stringify(config.defaultParams, null, 2);
    elements.deleteProviderBtn.style.display = BUILTIN_PROVIDERS[id] ? 'none' : 'inline-block';
}

function saveProviderSettings() {
    const id = elements.providerSelect.value;
    localStorage.setItem(`${id}_endpoint`, elements.endpointInput.value);
    localStorage.setItem(`${id}_keyHeader`, elements.keyHeaderInput.value);
    localStorage.setItem(`${id}_params`, elements.paramsJson.value);
}

// Settings toggle
elements.settingsToggle.addEventListener('click', () => {
    elements.settingsBlock.classList.toggle('collapsed');
});

// Provider events
elements.providerSelect.addEventListener('change', async () => {
    localStorage.setItem('provider', elements.providerSelect.value);
    await loadProviderSettings();
});

elements.apiKeyInput.addEventListener('change', async () => {
    const val = elements.apiKeyInput.value.trim();
    if (val && val !== '••••••••') {
        await saveApiKey(elements.providerSelect.value, val);
        elements.apiKeyInput.value = '••••••••';
        elements.apiKeyInput.dataset.hasKey = 'true';
        log('API key saved (encrypted)', 'success');
    }
});

elements.endpointInput.addEventListener('change', saveProviderSettings);
elements.keyHeaderInput.addEventListener('change', saveProviderSettings);
elements.paramsJson.addEventListener('change', saveProviderSettings);

if (elements.resetParamsBtn) {
    elements.resetParamsBtn.addEventListener('click', (e) => {
        e.preventDefault();
        const id = elements.providerSelect.value;
        const config = BUILTIN_PROVIDERS[id] || providers[id];
        if (config) {
            elements.paramsJson.value = JSON.stringify(config.defaultParams, null, 2);
            localStorage.removeItem(`${id}_params`);
            log(`Reset: ${config.name}`, 'success');
        }
    });
} else {
    console.error('resetParamsBtn not found!');
}

// Add provider modal
elements.addProviderBtn.addEventListener('click', () => {
    ['newProviderId', 'newProviderName', 'newProviderInfo', 'newProviderEndpoint'].forEach(id =>
        document.getElementById(id).value = '');
    document.getElementById('newProviderKeyHeader').value = 'Authorization';
    document.getElementById('newProviderParams').value = '{}';
    elements.addProviderModal.classList.add('active');
});

document.getElementById('cancelAddProvider').addEventListener('click', () =>
    elements.addProviderModal.classList.remove('active'));

document.getElementById('confirmAddProvider').addEventListener('click', async () => {
    const id = document.getElementById('newProviderId').value.trim().toLowerCase().replace(/\s+/g, '_');
    const name = document.getElementById('newProviderName').value.trim();
    const info = document.getElementById('newProviderInfo').value.trim();
    const endpoint = document.getElementById('newProviderEndpoint').value.trim();
    const keyHeader = document.getElementById('newProviderKeyHeader').value.trim();
    let params;
    try { params = JSON.parse(document.getElementById('newProviderParams').value); }
    catch { log('Invalid JSON', 'error'); return; }

    if (!id || !name || !endpoint) { log('Fill required fields', 'error'); return; }
    if (providers[id]) { log('ID exists', 'error'); return; }

    providers[id] = { name, info: info || null, endpoint, keyHeader: keyHeader || 'Authorization', defaultParams: params };
    saveCustomProviders(providers);
    renderProviderSelect();
    elements.providerSelect.value = id;
    localStorage.setItem('provider', id);
    await loadProviderSettings();
    elements.addProviderModal.classList.remove('active');
    log(`Added: ${name}`, 'success');
});

elements.deleteProviderBtn.addEventListener('click', async () => {
    const id = elements.providerSelect.value;
    if (BUILTIN_PROVIDERS[id]) { log('Cannot delete built-in', 'error'); return; }
    if (confirm(`Delete "${providers[id].name}"?`)) {
        delete providers[id];
        saveCustomProviders(providers);
        ['_endpoint', '_keyHeader', '_api_key', '_api_key_enc', '_params'].forEach(s => localStorage.removeItem(id + s));
        renderProviderSelect();
        localStorage.setItem('provider', 'elevenlabs');
        await loadProviderSettings();
    }
});

elements.addProviderModal.addEventListener('click', (e) => {
    if (e.target === elements.addProviderModal) elements.addProviderModal.classList.remove('active');
});

// Init providers
(async () => {
    renderProviderSelect();
    const savedProvider = localStorage.getItem('provider');
    if (savedProvider && providers[savedProvider]) {
        elements.providerSelect.value = savedProvider;
    }
    await loadProviderSettings();
})();

// Transcribe button handler
async function runTranscribe() {
    if (!state.transferredSamples) {
        log('Transfer audio first', 'error');
        return;
    }

    elements.transcribeBtn.disabled = true;
    elements.transcribeBtn.textContent = 'Transcribing...';

    // Yield to let UI update
    await sleep(0);

    try {
        const result = await transcribe(state.lastWavBlob, providers);
        if (result) {
            displayTranscription(result, state.transferredSamples);
        }
    } catch (err) {
        log(`Error: ${err.message}`, 'error');
    }

    elements.transcribeBtn.disabled = false;
    elements.transcribeBtn.textContent = 'Transcribe';
}

// Event listeners
elements.connectBtn.addEventListener('click', connect);
elements.disconnectBtn.addEventListener('click', disconnect);
elements.transferBtn.addEventListener('click', runTransfer);
elements.transcribeBtn.addEventListener('click', runTranscribe);
elements.copyBtn.addEventListener('click', copyTranscription);
elements.downloadBtn.addEventListener('click', downloadWav);

elements.tp7PlayBtn.addEventListener('click', () => {
    if (state.tp7Playing) {
        tp7Pause();
    } else {
        tp7Play();
    }
});

elements.tp7StopBtn.addEventListener('click', tp7Stop);
elements.tp7PrevBtn.addEventListener('click', () => log('Prev track: Use TP-7 directly'));
elements.tp7NextBtn.addEventListener('click', () => log('Next track: Use TP-7 directly'));

// Preview audio playback - synced with TP-7 controls
let previewAudio = null;
let previewBlobUrl = null;
let previewEnabled = false; // Whether local preview is active

function ensurePreviewAudio() {
    if (!state.lastWavBlob) return false;
    if (!previewAudio || previewAudio.src !== previewBlobUrl) {
        if (previewBlobUrl) URL.revokeObjectURL(previewBlobUrl);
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
        // If TP-7 is playing, start local audio too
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

// Sync local audio with TP-7 play
function syncPreviewPlay() {
    if (previewEnabled && ensurePreviewAudio()) {
        previewAudio.currentTime = state.tp7CurrentPosition;
        previewAudio.play();
    }
}

// Sync local audio with TP-7 pause/stop
function syncPreviewPause() {
    if (previewAudio && !previewAudio.paused) {
        previewAudio.pause();
    }
}

// Sync local audio with TP-7 seek
function syncPreviewSeek(seconds) {
    if (previewEnabled && previewAudio) {
        previewAudio.currentTime = Math.min(seconds, previewAudio.duration || seconds);
    }
}

// Reset preview when track changes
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

// Highlight active word and auto-scroll
let lastActiveWordIndex = -1;

function updateWordHighlight(seconds) {
    if (!state.words || state.words.length === 0) return;

    // Find active word
    let activeIndex = -1;
    for (let i = 0; i < state.words.length; i++) {
        const word = state.words[i];
        if (seconds >= word.start && seconds <= word.end) {
            activeIndex = i;
            break;
        }
    }

    // Skip if same word
    if (activeIndex === lastActiveWordIndex) return;
    lastActiveWordIndex = activeIndex;

    // Update transcription text highlighting
    const wordSpans = elements.transcriptionEl.querySelectorAll('.word');
    wordSpans.forEach((span, i) => {
        span.classList.toggle('active', i === activeIndex);
    });

    // Update timeline word highlighting
    const timelineWords = elements.tp7Words?.querySelectorAll('.tp7-word');
    if (timelineWords) {
        timelineWords.forEach((el, i) => {
            el.classList.toggle('active', i === activeIndex);
        });
    }

    // Auto-scroll transcription
    if (activeIndex >= 0 && wordSpans[activeIndex]) {
        const activeSpan = wordSpans[activeIndex];
        const container = elements.transcriptionEl;
        const spanRect = activeSpan.getBoundingClientRect();
        const containerRect = container.getBoundingClientRect();

        if (spanRect.top < containerRect.top || spanRect.bottom > containerRect.bottom) {
            activeSpan.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
    }
}

// Register callbacks with BLE module
setPreviewCallbacks(syncPreviewPlay, syncPreviewPause, syncPreviewSeek, resetPreview, updateWordHighlight);

// Word click seeks both TP-7 and preview
setWordSeekCallback((seconds) => {
    tp7SeekTo(seconds);
});

elements.previewBtn.addEventListener('click', togglePreview);

// TP-7 Seek slider handlers
function handleTp7SeekDrag() {
    state.sliderDragging = true;
    const val = parseFloat(elements.tp7Seek.value);
    if (state.tp7FileDuration > 0) {
        const seconds = (val / 100) * state.tp7FileDuration;
        elements.tp7Current.textContent = formatTime(seconds);
    }
}

function handleTp7SeekRelease() {
    state.sliderDragging = false;
    const val = parseFloat(elements.tp7Seek.value);
    if (!state.characteristic) {
        log('Not connected', 'error');
        return;
    }
    if (state.tp7FileDuration <= 0) {
        log(`Duration unknown`, 'error');
        return;
    }
    const seconds = (val / 100) * state.tp7FileDuration;
    tp7SeekTo(seconds);
}

elements.tp7Seek.addEventListener('input', handleTp7SeekDrag);
elements.tp7Seek.addEventListener('change', handleTp7SeekRelease);
elements.tp7Seek.addEventListener('mouseup', handleTp7SeekRelease);
elements.tp7Seek.addEventListener('touchend', handleTp7SeekRelease, { passive: true });

// Manual touch handling for iOS
elements.tp7Seek.addEventListener('touchstart', (e) => {
    e.preventDefault();
    state.sliderDragging = true;
    updateSliderFromTouch(e);
}, { passive: false });

elements.tp7Seek.addEventListener('touchmove', (e) => {
    e.preventDefault();
    updateSliderFromTouch(e);
}, { passive: false });

function updateSliderFromTouch(e) {
    const touch = e.touches[0];
    const rect = elements.tp7Seek.getBoundingClientRect();
    const pct = Math.max(0, Math.min(100, ((touch.clientX - rect.left) / rect.width) * 100));
    elements.tp7Seek.value = pct;
    if (state.tp7FileDuration > 0) {
        elements.tp7Current.textContent = formatTime((pct / 100) * state.tp7FileDuration);
    }
}

log('Ready. Connect to TP-7 to begin.');

