// Batch Transcribe — Transcribe All Automation
// ==============================================

import { loadTranscriptions, getSeenFiles } from './storage.js';
import { tp7LoadFile } from './ble.js';
import { runTransfer } from './transfer.js';
import { transcribe, displayTranscription } from './transcribe.js';
import { elements, log, sleep } from './ui.js';
import { state } from './state.js';

const DELAY_AFTER_LOAD_MS = 2500;
const DELAY_AFTER_SEEK_MS = 500;

let batchAborted = false;
let batchRunning = false;

/**
 * Start batch transcription of all untranscribed recordings
 * @param {Object} providers - Provider configurations
 */
export async function startBatchTranscribe(providers) {
    if (!state.characteristic) {
        log('Connect to TP-7 first', 'error');
        return;
    }

    const transcriptions = await loadTranscriptions();
    const seen = getSeenFiles();
    const untranscribed = [...seen.entries()]
        .filter(([key]) => key.startsWith('recordings/') && !transcriptions[key]?.text);

    if (untranscribed.length === 0) {
        log('No untranscribed files found', 'error');
        return;
    }

    batchRunning = true;
    batchAborted = false;
    elements.transcribeAllBtn.textContent = 'Stop';

    log(`Batch: ${untranscribed.length} files to transcribe`);

    for (let i = 0; i < untranscribed.length; i++) {
        if (batchAborted) break;

        const [filename] = untranscribed[i];
        const parts = filename.split('/');
        const folder = parts[0];
        const file = parts.slice(1).join('/');

        log(`Transcribing ${i + 1}/${untranscribed.length}: ${filename}`);
        elements.transcribeAllBtn.textContent = `Stop (${i + 1}/${untranscribed.length})`;

        try {
            if (!state.characteristic) {
                log('Device disconnected, stopping batch', 'error');
                break;
            }

            // Load file on device
            await tp7LoadFile(folder, file);
            await sleep(DELAY_AFTER_LOAD_MS);

            if (batchAborted) break;

            // Transfer audio
            await runTransfer();

            if (batchAborted || !state.lastWavBlob) break;

            // Transcribe
            const result = await transcribe(state.lastWavBlob, providers);
            if (result) {
                displayTranscription(result, state.transferredSamples);
            }
        } catch (err) {
            log(`Batch error on ${filename}: ${err.message}`, 'error');
        }
    }

    batchRunning = false;
    elements.transcribeAllBtn.textContent = 'Transcribe All';
    elements.transcribeAllBtn.disabled = !state.characteristic;
    log(batchAborted ? 'Batch stopped' : 'Batch complete', batchAborted ? '' : 'success');
}

/**
 * Stop batch transcription
 */
export function stopBatchTranscribe() {
    batchAborted = true;
}

/**
 * Check if batch is currently running
 * @returns {boolean}
 */
export function isBatchRunning() {
    return batchRunning;
}
