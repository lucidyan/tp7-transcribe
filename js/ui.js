// UI Utilities
// =============

/**
 * @typedef {Object} Elements
 * @property {HTMLButtonElement} connectBtn
 * @property {HTMLButtonElement} disconnectBtn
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
 * @property {HTMLElement} resultSection
 * @property {HTMLElement} transcriptionEl
 * @property {HTMLButtonElement} copyBtn
 * @property {HTMLButtonElement} downloadBtn
 * @property {HTMLButtonElement} playBtn
 * @property {HTMLButtonElement} stopBtn
 * @property {HTMLButtonElement} tp7PlayBtn
 * @property {HTMLButtonElement} tp7StopBtn
 * @property {HTMLButtonElement} tp7PrevBtn
 * @property {HTMLButtonElement} tp7NextBtn
 * @property {HTMLInputElement} tp7Seek
 * @property {HTMLElement} tp7Current
 * @property {HTMLElement} tp7Duration
 * @property {HTMLElement} currentTimeEl
 * @property {HTMLElement} totalTimeEl
 * @property {HTMLElement} timeline
 * @property {HTMLElement} timelineProgress
 * @property {HTMLElement} timelineWords
 * @property {HTMLElement} timelineCursor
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
 */

/** @type {Elements} */
export const elements = {
    connectBtn: null,
    disconnectBtn: null,
    transferBtn: null,
    transcribeBtn: null,
    statusEl: null,
    statusText: null,
    trackSection: null,
    filenameEl: null,
    previewBtn: null,
    trackMetaEl: null,
    deviceInfoSection: null,
    deviceInfoEl: null,
    logEl: null,
    resultSection: null,
    transcriptionEl: null,
    copyBtn: null,
    downloadBtn: null,
    playBtn: null,
    stopBtn: null,
    tp7PlayBtn: null,
    tp7StopBtn: null,
    tp7PrevBtn: null,
    tp7NextBtn: null,
    tp7Seek: null,
    tp7Current: null,
    tp7Duration: null,
    currentTimeEl: null,
    totalTimeEl: null,
    timeline: null,
    timelineProgress: null,
    timelineWords: null,
    timelineCursor: null,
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
    addProviderModal: null
};

/**
 * Initialize DOM element references
 */
export function initElements() {
    elements.connectBtn = document.getElementById('connect-btn');
    elements.disconnectBtn = document.getElementById('disconnect-btn');
    elements.transferBtn = document.getElementById('transfer-btn');
    elements.transcribeBtn = document.getElementById('transcribe-btn');
    elements.statusEl = document.getElementById('status');
    elements.statusText = document.getElementById('status-text');
    elements.trackSection = document.getElementById('track-section');
    elements.filenameEl = document.getElementById('filename');
    elements.previewBtn = document.getElementById('preview-btn');
    elements.trackMetaEl = document.getElementById('track-meta');
    elements.deviceInfoSection = document.getElementById('device-info-section');
    elements.deviceInfoEl = document.getElementById('device-info');
    elements.logEl = document.getElementById('log');
    elements.resultSection = document.getElementById('result-section');
    elements.transcriptionEl = document.getElementById('transcription');
    elements.copyBtn = document.getElementById('copy-btn');
    elements.downloadBtn = document.getElementById('download-btn');
    elements.playBtn = document.getElementById('play-btn');
    elements.stopBtn = document.getElementById('stop-btn');
    elements.tp7PlayBtn = document.getElementById('tp7-play-btn');
    elements.tp7StopBtn = document.getElementById('tp7-stop-btn');
    elements.tp7PrevBtn = document.getElementById('tp7-prev-btn');
    elements.tp7NextBtn = document.getElementById('tp7-next-btn');
    elements.tp7Seek = document.getElementById('tp7-seek');
    elements.tp7Current = document.getElementById('tp7-current');
    elements.tp7Duration = document.getElementById('tp7-duration');
    elements.currentTimeEl = document.getElementById('current-time');
    elements.totalTimeEl = document.getElementById('total-time');
    elements.timeline = document.getElementById('timeline');
    elements.timelineProgress = document.getElementById('timeline-progress');
    elements.timelineWords = document.getElementById('timeline-words');
    elements.timelineCursor = document.getElementById('timeline-cursor');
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
    entry.innerHTML = `<span class="time">${time}</span><span class="msg">${msg}</span>`;
    elements.logEl.insertBefore(entry, elements.logEl.firstChild);
    while (elements.logEl.children.length > 100) {
        elements.logEl.removeChild(elements.logEl.lastChild);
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
