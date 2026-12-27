// Batch Transcribe — Transcribe All Automation
// ==============================================

import { loadTranscriptions, getSeenFiles } from './storage.js';
import { updateButtonStates, tp7LoadFile, startSessionKeepalive, stopSessionKeepalive } from './ble.js';
import { runTransfer, cancelTransfer } from './transfer.js';
import { transcribe, displayTranscription, cancelTranscription } from './transcribe.js';
import { elements, log } from './ui.js';
import { state } from './state.js';

const MAX_CONSECUTIVE_FAILURES = 3;

let batchAborted = false;
let batchRunning = false;

/**
 * Start batch transcription of all untranscribed recordings
 * @param {Object} providers - Provider configurations
 */
export async function startBatchTranscribe(providers) {
    if (batchRunning || state.transcribing || state.transfer || state.selectionPending) return;
    batchRunning = true;
    state.batching = true;

    if (!state.characteristic) {
        log('Connect to TP-7 first', 'error');
        state.batching = false;
        batchRunning = false;
        return;
    }

    elements.transferBtn.disabled = true;
    elements.transcribeBtn.disabled = true;
    elements.transcribeAllBtn.textContent = 'Stop';
    batchAborted = false;

    let transcriptions;
    try {
        transcriptions = await loadTranscriptions();
    } catch (err) {
        log(`Batch init failed: ${err.message}`, 'error');
        state.batching = false;
        batchRunning = false;
        restoreButtons();
        return;
    }

    const seen = getSeenFiles();
    const untranscribed = [...seen.entries()]
        .filter(([path, take]) => path.startsWith('recordings/') && !transcriptions[take.key]?.text);

    if (untranscribed.length === 0) {
        log('No untranscribed files seen yet — scroll through your recordings on the TP-7 once so the app can discover them', 'error');
        state.batching = false;
        batchRunning = false;
        restoreButtons();
        return;
    }

    log(`Batch: ${untranscribed.length} file${untranscribed.length > 1 ? 's' : ''} to transcribe`);

    let succeeded = 0;
    let failed = 0;
    let consecutiveFailures = 0;

    // Keep the TP-7 session alive across the batch's long API calls
    startSessionKeepalive();

    for (let i = 0; i < untranscribed.length; i++) {
        if (batchAborted) break;

        const [filename] = untranscribed[i];
        const slash = filename.lastIndexOf('/');
        const folder = filename.slice(0, slash);
        const file = filename.slice(slash + 1);

        log(`Transcribing ${i + 1}/${untranscribed.length}: ${filename}`);
        elements.transcribeAllBtn.textContent = `Stop (${i + 1}/${untranscribed.length})`;

        try {
            if (!state.characteristic) {
                log('Device disconnected, stopping batch', 'error');
                break;
            }

            // Load file on device
            const confirmed = await tp7LoadFile(folder, file);

            if (batchAborted) break;

            // Verify device loaded the requested file
            if (!confirmed || state.currentFilename !== filename) {
                log(`Skipping ${filename}: device did not confirm file load`, 'error');
                failed++;
                consecutiveFailures++;
                if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
                    log(`Stopping batch: ${MAX_CONSECUTIVE_FAILURES} consecutive failures`, 'error');
                    break;
                }
                continue;
            }

            // A directory entry can describe an earlier recording at this path.
            const take = state.selectedTake;
            if (!take || state.selection !== take.key) throw new Error('Selection changed');
            const existing = await loadTranscriptions();
            if (batchAborted) break;
            if (state.selection !== take.key) throw new Error('Selection changed');
            if (existing[take.key]?.text) continue;

            // Transfer audio
            const ok = await runTransfer({ batch: true });

            if (batchAborted) break;

            if (!ok || !state.lastWavBlob || state.transferredTake?.key !== take.key) {
                log(`Skipping ${filename}: transfer produced no audio`, 'error');
                failed++;
                consecutiveFailures++;
                if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
                    log(`Stopping batch: ${MAX_CONSECUTIVE_FAILURES} consecutive failures`, 'error');
                    break;
                }
                continue;
            }

            // Transcribe — snapshot samples BEFORE awaiting: a TRACK_EVENT during
            // the request can reset state.transferredSamples/currentFilename.
            const samples = state.transferredSamples;
            const result = await transcribe(state.lastWavBlob, providers, take.key);
            if (batchAborted) break; // stopped mid-request: drop the result
            if (result) {
                await displayTranscription(result, samples, take);
                succeeded++;
                consecutiveFailures = 0;
            } else {
                failed++;
                consecutiveFailures++;
                log(`Transcription failed for ${filename}`, 'error');
                if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
                    log(`Stopping batch: ${MAX_CONSECUTIVE_FAILURES} consecutive failures — check API key/endpoint`, 'error');
                    break;
                }
            }
        } catch (err) {
            log(`Batch error on ${filename}: ${err.message}`, 'error');
            failed++;
            consecutiveFailures++;
            if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
                log(`Stopping batch: ${MAX_CONSECUTIVE_FAILURES} consecutive failures`, 'error');
                break;
            }
        }
    }

    stopSessionKeepalive();
    state.batching = false;
    batchRunning = false;
    restoreButtons();

    if (batchAborted) {
        log('Batch stopped by user', '');
    } else if (failed === 0 && succeeded > 0) {
        log(`Batch complete: ${succeeded} file${succeeded > 1 ? 's' : ''} transcribed`, 'success');
    } else if (succeeded === 0 && failed > 0) {
        log(`Batch failed: 0/${failed + succeeded} transcribed — check API key/endpoint`, 'error');
    } else {
        log(`Batch finished: ${succeeded} ok, ${failed} failed`, failed > 0 ? 'error' : 'success');
    }
}

function restoreButtons() {
    elements.transcribeAllBtn.textContent = 'Transcribe All';
    updateButtonStates();
}

/**
 * Stop batch transcription
 */
export function stopBatchTranscribe() {
    batchAborted = true;
    // Abort the in-flight request too — but only while the batch owns it
    if (batchRunning) {
        cancelTransfer();
        cancelTranscription();
    }
}

/**
 * Check if batch is currently running
 * @returns {boolean}
 */
export function isBatchRunning() {
    return batchRunning;
}
