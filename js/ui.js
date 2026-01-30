// UI Utilities
// =============

// DOM Elements cache
export const elements = {
    connectBtn: null,
    refreshBtn: null,
    disconnectBtn: null,
    transferBtn: null,
    transcribeBtn: null,
    statusEl: null,
    statusText: null,
    trackSection: null,
    filenameEl: null,
    logEl: null,
    progressFill: null,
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

// Initialize DOM element references
export function initElements() {
    elements.connectBtn = document.getElementById('connect-btn');
    elements.refreshBtn = document.getElementById('refresh-btn');
    elements.disconnectBtn = document.getElementById('disconnect-btn');
    elements.transferBtn = document.getElementById('transfer-btn');
    elements.transcribeBtn = document.getElementById('transcribe-btn');
    elements.statusEl = document.getElementById('status');
    elements.statusText = document.getElementById('status-text');
    elements.trackSection = document.getElementById('track-section');
    elements.filenameEl = document.getElementById('filename');
    elements.logEl = document.getElementById('log');
    elements.progressFill = document.getElementById('progress-fill');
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

// Logging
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

// Progress bar
export function setProgress(pct) {
    elements.progressFill.style.width = pct + '%';
}

// Time formatting
export function formatTime(seconds) {
    if (!seconds || seconds < 0) return '0:00';
    const m = Math.floor(seconds / 60);
    const s = Math.floor(seconds % 60);
    return `${m}:${s.toString().padStart(2, '0')}`;
}

// Sleep utility
export function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}
