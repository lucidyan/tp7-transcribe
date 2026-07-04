// File Browser Controller
// =======================

import { loadTranscriptions } from './storage.js';
import { elements, log } from './ui.js';
import { state } from './state.js';
import { tp7LoadFile } from './ble.js';
import { displaySavedTranscription } from './transcribe.js';

let activeFolder = 'recordings';

/**
 * Parse date from TP-7 filename pattern: YYYY-MM-DD_HHMMSS_NNN.wav
 * @param {string} filename - e.g. "2026-02-05_174950_000.wav"
 * @returns {string} Formatted date string
 */
function parseDateFromFilename(filename) {
    // Remove folder prefix if present
    const base = filename.includes('/') ? filename.split('/').pop() : filename;
    const match = base.match(/(\d{4})-(\d{2})-(\d{2})_(\d{2})(\d{2})(\d{2})/);
    if (!match) return base;
    const [, y, mo, d, h, mi, s] = match;
    return `${y}-${mo}-${d} ${h}:${mi}:${s}`;
}

/**
 * Initialize file browser tabs and event handlers
 */
export function initFileBrowser() {
    if (!elements.browserSection) return;

    // Tab switching
    elements.browserSection.querySelectorAll('.browser-tab').forEach(tab => {
        tab.addEventListener('click', () => {
            elements.browserSection.querySelectorAll('.browser-tab').forEach(t => t.classList.remove('active'));
            tab.classList.add('active');
            activeFolder = tab.dataset.folder;
            refreshFileList();
        });
    });

    refreshFileList();
}

/**
 * Refresh the file list from storage
 */
export async function refreshFileList() {
    if (!elements.fileList) return;

    const transcriptions = await loadTranscriptions();
    const entries = Object.entries(transcriptions)
        .filter(([key, data]) => key.startsWith(activeFolder + '/') && data.text)
        .sort(([a], [b]) => b.localeCompare(a)); // newest first

    elements.fileList.innerHTML = '';

    if (entries.length === 0) {
        elements.fileList.innerHTML = '<div style="padding: 12px; color: var(--text-dim); font-size: 0.85rem;">No files yet. Navigate files on TP-7 to populate.</div>';
        return;
    }

    // Show browser section if we have files
    elements.browserSection.classList.remove('hidden');

    entries.forEach(([filename, data]) => {
        const item = document.createElement('div');
        item.className = 'file-item';
        if (filename === state.currentFilename) item.classList.add('active');

        const dateSpan = document.createElement('span');
        dateSpan.className = 'file-date';
        dateSpan.textContent = parseDateFromFilename(filename);

        item.appendChild(dateSpan);

        item.addEventListener('click', (e) => handleFileClick(e, filename, data));
        elements.fileList.appendChild(item);
    });
}

/**
 * Handle click on a file in the browser
 */
function handleFileClick(e, filename, data) {
    const parts = filename.split('/');
    const folder = parts[0];
    const file = parts.slice(1).join('/');

    // Highlight active item
    elements.fileList.querySelectorAll('.file-item').forEach(el => el.classList.remove('active'));
    e.currentTarget.classList.add('active');

    if (state.characteristic) {
        // Connected: load file on device — don't pre-set currentFilename here;
        // let TRACK_EVENT own it so resetTrackState fires and clears stale audio.
        tp7LoadFile(folder, file);
        log(`Loading ${filename} on TP-7`);
        if (data.text) {
            displaySavedTranscription(data);
        }
    } else if (data.text) {
        // Disconnected with transcription: clear stale audio state so Transcribe
        // can't attribute old audio to this file.
        state.transferredSamples = null;
        state.transferredFilename = null;
        state.lastWavBlob = null;
        state.currentFilename = filename;
        displaySavedTranscription(data);
        log(`Showing saved transcription for ${filename}`);
    } else {
        log(`${filename}: no transcription available`, 'error');
    }
}
