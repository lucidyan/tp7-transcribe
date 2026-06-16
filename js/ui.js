// UI Utilities
// =============

import { CMD, TE_CMD, PKT, SYSEX, BLE_MIDI } from './lib/constants.js';
import { state } from './state.js';

// Reverse lookup: command byte → name
const CMD_NAMES = {};
for (const [name, val] of Object.entries(CMD)) CMD_NAMES[val] = name;
for (const [name, val] of Object.entries(TE_CMD)) CMD_NAMES[val] = name;

const PKT_NAMES = {};
for (const [name, val] of Object.entries(PKT)) PKT_NAMES[val] = name;

const MAX_LOG_ENTRIES = 100;
const MAX_DEBUG_LOG_ENTRIES = 500;
const COPIED_FEEDBACK_MS = 1500;
const CMD_RANGE_START = 0x40;   // lowest product-specific command (START_SESSION)
const CMD_SCAN_WINDOW = 4;     // bytes to scan for command label in TX packets

/**
 * @typedef {Object} Elements
 * @property {HTMLButtonElement} connectBtn
 * @property {HTMLButtonElement} disconnectBtn
 * @property {HTMLSelectElement} transportSelect
 * @property {HTMLElement} transportWarning
 * @property {HTMLElement} transportWarningText
 * @property {HTMLButtonElement} transferBtn
 * @property {HTMLButtonElement} transcribeBtn
 * @property {HTMLElement} statusEl
 * @property {HTMLElement} statusText
 * @property {HTMLElement} trackSection
 * @property {HTMLElement} filenameEl
 * @property {HTMLButtonElement} previewBtn
 * @property {HTMLElement} trackMetaEl
 * @property {HTMLElement} deviceInfoSection
 * @property {HTMLElement} deviceInfoEl
 * @property {HTMLElement} logEl
 * @property {HTMLElement} debugLogEl
 * @property {HTMLButtonElement} debugCopyBtn
 * @property {HTMLButtonElement} debugClearBtn
 * @property {HTMLElement} resultSection
 * @property {HTMLElement} transcriptionEl
 * @property {HTMLButtonElement} copyBtn
 * @property {HTMLButtonElement} copyArrow
 * @property {HTMLElement} copyMenu
 * @property {HTMLButtonElement} downloadBtn
 * @property {HTMLButtonElement} tp7PlayBtn
 * @property {HTMLButtonElement} tp7StopBtn
 * @property {HTMLButtonElement} tp7PrevBtn
 * @property {HTMLButtonElement} tp7NextBtn
 * @property {HTMLButtonElement} tp7RecBtn
 * @property {HTMLInputElement} tp7Seek
 * @property {HTMLElement} tp7Current
 * @property {HTMLElement} tp7Duration
 * @property {HTMLElement} tp7Words
 * @property {HTMLElement} settingsBlock
 * @property {HTMLElement} settingsToggle
 * @property {HTMLSelectElement} providerSelect
 * @property {HTMLElement} providerInfoRow
 * @property {HTMLElement} providerInfoEl
 * @property {HTMLInputElement} endpointInput
 * @property {HTMLInputElement} keyHeaderInput
 * @property {HTMLInputElement} apiKeyInput
 * @property {HTMLTextAreaElement} paramsJson
 * @property {HTMLButtonElement} resetParamsBtn
 * @property {HTMLButtonElement} addProviderBtn
 * @property {HTMLButtonElement} deleteProviderBtn
 * @property {HTMLElement} addProviderModal
 * @property {HTMLElement} browserSection
 * @property {HTMLElement} fileList
 * @property {HTMLButtonElement} transcribeAllBtn
 * @property {HTMLButtonElement} importBtn
 * @property {HTMLButtonElement} exportBtn
 * @property {HTMLInputElement} importFile
 * @property {HTMLElement} importConflictModal
 * @property {HTMLElement} importSummary
 * @property {HTMLElement} conflictList
 * @property {HTMLButtonElement} importKeepAll
 * @property {HTMLButtonElement} importReplaceAll
 * @property {HTMLButtonElement} importConfirm
 */

/** @type {Elements} */
export const elements = {
    connectBtn: null,
    disconnectBtn: null,
    transportSelect: null,
    transportWarning: null,
    transportWarningText: null,
    transferBtn: null,
    transcribeBtn: null,
    statusEl: null,
    statusText: null,
    trackSection: null,
    filenameEl: null,
    previewBtn: null,
    deviceMuteBtn: null,
    trackMetaEl: null,
    deviceInfoSection: null,
    deviceInfoEl: null,
    logEl: null,
    debugLogEl: null,
    debugCopyBtn: null,
    debugClearBtn: null,
    resultSection: null,
    transcriptionEl: null,
    copyBtn: null,
    copyArrow: null,
    copyMenu: null,
    downloadBtn: null,
    tp7PlayBtn: null,
    tp7StopBtn: null,
    tp7PrevBtn: null,
    tp7NextBtn: null,
    tp7RecBtn: null,
    tp7Seek: null,
    tp7Current: null,
    tp7Duration: null,
    tp7Words: null,
    settingsBlock: null,
    settingsToggle: null,
    providerSelect: null,
    providerInfoRow: null,
    providerInfoEl: null,
    endpointInput: null,
    keyHeaderInput: null,
    apiKeyInput: null,
    paramsJson: null,
    resetParamsBtn: null,
    addProviderBtn: null,
    deleteProviderBtn: null,
    addProviderModal: null,
    browserSection: null,
    fileList: null,
    transcribeAllBtn: null,
    importBtn: null,
    exportBtn: null,
    importFile: null,
    importConflictModal: null,
    importSummary: null,
    conflictList: null,
    importKeepAll: null,
    importReplaceAll: null,
    importConfirm: null
};

/**
 * Initialize DOM element references
 */
export function initElements() {
    elements.connectBtn = document.getElementById('connect-btn');
    elements.disconnectBtn = document.getElementById('disconnect-btn');
    elements.transportSelect = document.getElementById('transport-select');
    elements.transportWarning = document.getElementById('transport-warning');
    elements.transportWarningText = document.getElementById('transport-warning-text');
    elements.transferBtn = document.getElementById('transfer-btn');
    elements.transcribeBtn = document.getElementById('transcribe-btn');
    elements.statusEl = document.getElementById('status');
    elements.statusText = document.getElementById('status-text');
    elements.trackSection = document.getElementById('track-section');
    elements.filenameEl = document.getElementById('filename');
    elements.previewBtn = document.getElementById('preview-btn');
    elements.deviceMuteBtn = document.getElementById('device-mute-btn');
    elements.trackMetaEl = document.getElementById('track-meta');
    elements.deviceInfoSection = document.getElementById('device-info-section');
    elements.deviceInfoEl = document.getElementById('device-info');
    elements.logEl = document.getElementById('log');
    elements.debugLogEl = document.getElementById('debug-log');
    elements.debugCopyBtn = document.getElementById('debug-copy-btn');
    elements.debugClearBtn = document.getElementById('debug-clear-btn');
    elements.resultSection = document.getElementById('result-section');
    elements.transcriptionEl = document.getElementById('transcription');
    elements.copyBtn = document.getElementById('copy-btn');
    elements.copyArrow = document.getElementById('copy-arrow');
    elements.copyMenu = document.getElementById('copy-menu');
    elements.downloadBtn = document.getElementById('download-btn');
    elements.tp7PlayBtn = document.getElementById('tp7-play-btn');
    elements.tp7StopBtn = document.getElementById('tp7-stop-btn');
    elements.tp7PrevBtn = document.getElementById('tp7-prev-btn');
    elements.tp7NextBtn = document.getElementById('tp7-next-btn');
    elements.tp7RecBtn = document.getElementById('tp7-rec-btn');
    elements.tp7Seek = document.getElementById('tp7-seek');
    elements.tp7Current = document.getElementById('tp7-current');
    elements.tp7Duration = document.getElementById('tp7-duration');
    elements.tp7Words = document.getElementById('tp7-words');
    elements.settingsBlock = document.getElementById('settingsBlock');
    elements.settingsToggle = document.getElementById('settingsToggle');
    elements.providerSelect = document.getElementById('provider');
    elements.providerInfoRow = document.getElementById('providerInfoRow');
    elements.providerInfoEl = document.getElementById('providerInfo');
    elements.endpointInput = document.getElementById('endpoint');
    elements.keyHeaderInput = document.getElementById('keyHeader');
    elements.apiKeyInput = document.getElementById('apiKey');
    elements.paramsJson = document.getElementById('paramsJson');
    elements.resetParamsBtn = document.getElementById('resetParams');
    elements.addProviderBtn = document.getElementById('addProviderBtn');
    elements.deleteProviderBtn = document.getElementById('deleteProviderBtn');
    elements.addProviderModal = document.getElementById('addProviderModal');
    elements.browserSection = document.getElementById('browser-section');
    elements.fileList = document.getElementById('file-list');
    elements.transcribeAllBtn = document.getElementById('transcribe-all-btn');
    elements.importBtn = document.getElementById('import-btn');
    elements.exportBtn = document.getElementById('export-btn');
    elements.importFile = document.getElementById('import-file');
    elements.importConflictModal = document.getElementById('importConflictModal');
    elements.importSummary = document.getElementById('import-summary');
    elements.conflictList = document.getElementById('conflict-list');
    elements.importKeepAll = document.getElementById('importKeepAll');
    elements.importReplaceAll = document.getElementById('importReplaceAll');
    elements.importConfirm = document.getElementById('importConfirm');

    // Debug tab switching
    document.querySelectorAll('.log-tab').forEach(tab => {
        tab.addEventListener('click', () => {
            document.querySelectorAll('.log-tab').forEach(t => t.classList.remove('active'));
            document.querySelectorAll('.log-pane').forEach(p => p.classList.remove('active'));
            tab.classList.add('active');
            document.getElementById(tab.dataset.tab + '-pane').classList.add('active');
        });
    });

    // Debug copy all
    elements.debugCopyBtn.addEventListener('click', () => {
        const entries = elements.debugLogEl.querySelectorAll('.debug-entry');
        const lines = Array.from(entries).map(e => e.textContent).join('\n');
        navigator.clipboard.writeText(lines).then(() => {
            elements.debugCopyBtn.textContent = 'Copied!';
            setTimeout(() => { elements.debugCopyBtn.textContent = 'Copy All'; }, COPIED_FEEDBACK_MS);
        });
    });

    // Debug clear
    elements.debugClearBtn.addEventListener('click', () => {
        elements.debugLogEl.innerHTML = '';
    });
}

/**
 * Log message to the UI log panel
 * @param {string} msg - Message to log
 * @param {string} [type=''] - Log type: 'error', 'success', or empty
 */
export function log(msg, type = '') {
    const time = new Date().toLocaleTimeString();
    const entry = document.createElement('div');
    entry.className = 'log-entry' + (type ? ' ' + type : '');
    const timeEl = document.createElement('span');
    timeEl.className = 'time';
    timeEl.textContent = time;
    const msgEl = document.createElement('span');
    msgEl.className = 'msg';
    msgEl.textContent = msg;
    entry.append(timeEl, msgEl);
    elements.logEl.insertBefore(entry, elements.logEl.firstChild);
    while (elements.logEl.children.length > MAX_LOG_ENTRIES) {
        elements.logEl.removeChild(elements.logEl.lastChild);
    }
}

/**
 * Log raw BLE command to debug panel
 * @param {'TX'|'RX'} dir - Direction: TX = sent, RX = received
 * @param {Uint8Array|number[]} bytes - Raw bytes
 * @param {string} [label] - Optional label override
 */
export function debugLog(dir, bytes, label) {
    if (!elements.debugLogEl) return;
    const now = new Date();
    const ts = now.toLocaleTimeString('en-US', { hour12: false }) + '.' + String(now.getMilliseconds()).padStart(3, '0');
    const hex = Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join(' ');

    // Auto-detect label from command byte if not provided
    if (!label) {
        const arr = Array.from(bytes);
        // Check packet type for RX
        if (dir === 'RX' && arr.length > 0) {
            const pktName = PKT_NAMES[arr[0]];
            if (pktName === 'DATA_FIRST' || pktName === 'DATA_CONT') {
                label = pktName;
            } else if (pktName === 'MIDI') {
                // Find command byte after 0x7F product-specific wrapper
                const wrapperIdx = arr.indexOf(SYSEX.MAX_7BIT, BLE_MIDI.HEADER_SIZE);
                const scanStart = wrapperIdx >= 0 ? wrapperIdx + 2 : BLE_MIDI.HEADER_SIZE;
                for (let i = scanStart; i < arr.length; i++) {
                    if (CMD_NAMES[arr[i]] && arr[i] >= CMD_RANGE_START) {
                        label = CMD_NAMES[arr[i]];
                        break;
                    }
                }
                if (!label) label = 'MIDI';
            }
        }
        // For TX, find command byte in SysEx
        if (dir === 'TX') {
            for (let i = SYSEX.CMD_OFFSET; i < arr.length && i < SYSEX.CMD_OFFSET + CMD_SCAN_WINDOW; i++) {
                if (arr[i] === TE_CMD.GREETING) { label = 'GREETING'; break; }
                if (CMD_NAMES[arr[i]] && arr[i] >= CMD_RANGE_START) { label = CMD_NAMES[arr[i]]; break; }
            }
            if (!label) label = 'CMD';
        }
    }

    const entry = document.createElement('div');
    entry.className = 'debug-entry';
    const dirClass = dir === 'TX' ? 'tx' : 'rx';
    const arrow = dir === 'TX' ? '\u2192' : '\u2190';
    entry.innerHTML = `<span class="debug-time">${ts}</span><span class="debug-dir ${dirClass}">${arrow} ${dir}</span><span class="debug-label">${label}</span><span class="debug-hex">${hex}</span>`;
    elements.debugLogEl.insertBefore(entry, elements.debugLogEl.firstChild);

    while (elements.debugLogEl.children.length > MAX_DEBUG_LOG_ENTRIES) {
        elements.debugLogEl.removeChild(elements.debugLogEl.lastChild);
    }
}

/**
 * Format seconds as m:ss
 * @param {number} seconds - Time in seconds
 * @returns {string} Formatted time string
 */
export function formatTime(seconds) {
    if (!seconds || seconds < 0) return '0:00';
    const m = Math.floor(seconds / 60);
    const s = Math.floor(seconds % 60);
    return `${m}:${s.toString().padStart(2, '0')}`;
}

/**
 * Sleep for specified milliseconds
 * @param {number} ms - Milliseconds to sleep
 * @returns {Promise<void>}
 */
export function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Set an audio-toggle button (browser preview / TP-7 player) to on (🔊, audible)
 * or off (🔇, muted), keeping its text label. Both buttons behave identically:
 * accent highlight = audible. Only the .ico span changes.
 * @param {HTMLButtonElement} btn
 * @param {boolean} on
 */
export function setAudioToggle(btn, on) {
    if (!btn) return;
    const ico = btn.querySelector('.ico');
    if (ico) ico.textContent = on ? '🔊' : '🔇';
    btn.classList.toggle('on', on);
}

/**
 * Sync both audio-toggle buttons to current state and enforce two rules:
 *   - disabled until audio has been transferred;
 *   - the last audible source can't be turned off (no muting both at once),
 *     so whichever is the sole audible source is locked.
 */
export function updateAudioToggles() {
    const ready = !!state.transferredSamples;
    const previewOn = state.previewEnabled;
    const deviceOn = !state.tp7DeviceMuted;
    setAudioToggle(elements.previewBtn, previewOn);
    setAudioToggle(elements.deviceMuteBtn, deviceOn);
    // Lock the only remaining audible source so it can't be silenced too.
    elements.previewBtn.disabled = !ready || (previewOn && !deviceOn);
    elements.deviceMuteBtn.disabled = !ready || (deviceOn && !previewOn);
}
