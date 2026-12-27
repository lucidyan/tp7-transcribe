// File Browser Controller
// =======================

import { getSeenFiles, loadTranscriptions, transcriptionPath, associateLegacy } from './storage.js';
import { elements, log, formatTime } from './ui.js';
import { state } from './state.js';
import { tp7LoadFile, clearSelection, updateButtonStates } from './ble.js';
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
    const sources = new Map();
    for (const [filename, seen] of getSeenFiles()) {
        sources.set(seen.key || filename, { filename, data: seen });
    }
    for (const [key, data] of Object.entries(transcriptions)) {
        sources.set(key, { filename: transcriptionPath(key, data), data });
    }
    const entries = [...sources.entries()]
        .filter(([, {filename, data}]) => filename?.startsWith(activeFolder + '/') && (data.text || state.sessionActive))
        .sort(([, a], [, b]) => b.filename.localeCompare(a.filename) ||
            String(b.data.date || '').localeCompare(String(a.data.date || '')));
    const counts = new Map();
    for (const [, {filename}] of entries) counts.set(filename, (counts.get(filename) || 0) + 1);

    elements.fileList.innerHTML = '';

    if (entries.length === 0) {
        elements.fileList.innerHTML = '<div style="padding: 12px; color: var(--text-dim); font-size: 0.85rem;">No files yet. Navigate files on TP-7 to populate.</div>';
        return;
    }

    // Show browser section if we have files
    elements.browserSection.classList.remove('hidden');

    entries.forEach(([key, { filename, data }]) => {
        const item = document.createElement('div');
        item.className = 'file-item';
        if (key === (state.transcriptKey || state.selection)) item.classList.add('active');

        const dateSpan = document.createElement('span');
        dateSpan.className = 'file-date';
        const prefix = filename.slice(activeFolder.length + 1, filename.lastIndexOf('/') + 1);
        dateSpan.textContent = prefix + parseDateFromFilename(filename);
        if (data.duration > 0) dateSpan.textContent += ' (' + formatTime(data.duration) + ')';

        if (counts.get(filename) > 1) {
            const detail = data.key ? [
                data.date && new Date(data.date).toLocaleString(), data.numFrames + ' frames',
                data.sampleRate + ' Hz', data.numTracks + ' tracks', data.recorder
            ].filter(Boolean).join(' · ') : 'Earlier record, path only';
            dateSpan.textContent += ' · ' + detail;
        }
        item.appendChild(dateSpan);

        const take = state.selectedTake;
        if (data.text && key === filename && take?.filename === filename &&
            state.selection === take.key && !transcriptions[take.key]?.text) {
            const link = document.createElement('button');
            link.className = 'small-btn';
            link.textContent = 'Use for this take';
            link.onclick = async event => {
                event.stopPropagation();
                if (state.selection !== take.key || state.selectionPending || state.batching) return;
                try {
                    const linked = await associateLegacy(take);
                    if (linked && state.selection === take.key) {
                        displaySavedTranscription(linked, take.key);
                        log('Linked saved transcription to ' + filename);
                    }
                    await refreshFileList();
                } catch (err) {
                    log('Could not link transcription: ' + err.message, 'error');
                }
            };
            item.appendChild(link);
        }
        item.addEventListener('click', (e) => handleFileClick(e, key, filename, data));
        elements.fileList.appendChild(item);
    });
}

/**
 * Handle click on a file in the browser
 */
function handleFileClick(e, key, filename, data) {
    const slash = filename.lastIndexOf('/');
    if (state.batching) return;
    if (state.characteristic) {
        if (state.currentFilename === filename && state.selection && !state.selectionPending &&
            (key === state.selection || (key === data.key && data.text))) {
            // Several saved takes can share the device's current path. Select the text independently.
            displaySavedTranscription(data, key);
            elements.fileList.querySelector('.active')?.classList.remove('active');
            e.currentTarget.classList.add('active');
            if (key !== state.selection) log('Showing an earlier transcript. The recorder remains on its current take.');
            return;
        }
        // Only a matching TRACK_EVENT updates selection and transcript.
        tp7LoadFile(filename.slice(0, slash), filename.slice(slash + 1));
        return;
    }
    if (data.text) {
        elements.fileList.querySelectorAll('.file-item').forEach(el => el.classList.remove('active'));
        e.currentTarget.classList.add('active');
        // Disconnected with transcription: clear stale audio state so Transcribe
        // can't attribute old audio to this file.
        clearSelection();
        updateButtonStates();
        state.currentFilename = filename;
        displaySavedTranscription(data, key);
        log(`Showing saved transcription for ${filename}`);
    } else {
        log(`${filename}: no transcription available`, 'error');
    }
}
