// Audio Transfer from TP-7
// =========================

import { CMD, ADPCM } from './lib/constants.js';
import { cmd, nextRid, requestAudioArgs, fileTransferPath } from './lib/midi.js';
import { decodeADPCM, createWavBlob } from './lib/adpcm.js';
import { elements, log, formatTime, sleep, updateAudioToggles } from './ui.js';
import { state, resetPackets } from './state.js';
import { updateButtonStates, tp7Pause, sendSysex } from './ble.js';

const POLL_INTERVAL_MS = 500;
const MAX_POLLS = 600;          // 600 * 500ms = 5 minutes max transfer time
const STALL_THRESHOLD = 10;     // 10 * 500ms = 5 seconds with no new packets = done
const NO_DATA_TIMEOUT = 30;     // 30 * 500ms = 15 seconds with zero packets = fail
const DELAY_ENTER_TRANSFER_MS = 1000;
const DELAY_QUIT_TRANSFER_MS = 300;
const BYTES_PER_KB = 1024;

/**
 * Transfer audio data from TP-7 device
 * @returns {Promise<Int16Array>} Decoded PCM samples
 */
export async function transferAudio() {
    resetPackets();
    state.audioComplete = false;

    try {
        log('Starting transfer...');
        await sendSysex(cmd(CMD.ENTER_FILE_TRANSFER, nextRid(), fileTransferPath(state.pathBytes)), 'ENTER_FILE_TRANSFER');
        await sleep(DELAY_ENTER_TRANSFER_MS);

        log('Requesting audio...');
        const track = 0;
        await sendSysex(cmd(CMD.REQUEST_AUDIO, nextRid(), requestAudioArgs(track)), 'REQUEST_AUDIO');

        // Wait for the device's AUDIO_COMPLETE signal. The stall path stays as a
        // fallback success: real BLE devices historically finish without the signal.
        let lastCount = 0;
        let stallCount = 0;
        for (let i = 0; i < MAX_POLLS; i++) {
            await sleep(POLL_INTERVAL_MS);
            if (!state.characteristic) {
                throw new Error('Transport disconnected during transfer');
            }
            if (state.audioComplete) break;
            if (state.packets.length !== lastCount) {
                lastCount = state.packets.length;
                stallCount = 0;
            } else {
                stallCount++;
                if (stallCount > STALL_THRESHOLD && state.packets.length > 0) break;
                if (stallCount >= NO_DATA_TIMEOUT && state.packets.length === 0) {
                    throw new Error('No audio data received from device (15s timeout)');
                }
            }
        }

        if (state.packets.length === 0) {
            throw new Error('Transfer ended with no audio data received');
        }
    } catch (err) {
        // Best-effort QUIT so the device doesn't stay stuck in transfer mode.
        if (state.characteristic) {
            try {
                await sendSysex(cmd(CMD.QUIT_FILE_TRANSFER, nextRid()), 'QUIT_FILE_TRANSFER');
            } catch { /* transport already gone */ }
        }
        throw err;
    }

    const totalBytes = state.packets.reduce((sum, p) => sum + p.payload.length, 0);
    log(`Received: ${state.packets.length} packets, ${Math.round(totalBytes / BYTES_PER_KB)}KB`, 'success');

    // Close file transfer (but keep session open)
    if (state.characteristic) {
        await sendSysex(cmd(CMD.QUIT_FILE_TRANSFER, nextRid()), 'QUIT_FILE_TRANSFER');
        await sleep(DELAY_QUIT_TRANSFER_MS);
    }

    // Decode ADPCM to PCM
    log('Decoding...');
    const samples = decodeADPCM(state.packets);
    state.tp7FileDuration = samples.length / ADPCM.SAMPLE_RATE;
    elements.tp7Duration.textContent = formatTime(state.tp7FileDuration);
    log(`Decoded: ${formatTime(state.tp7FileDuration)}`);

    return samples;
}

/**
 * Handle transfer button click
 */
export async function runTransfer() {
    if (state.tp7Playing) await tp7Pause();

    // Freeze all controls during transfer
    elements.transferBtn.disabled = true;
    elements.transferBtn.textContent = 'Transferring...';
    elements.tp7PlayBtn.disabled = true;
    elements.tp7StopBtn.disabled = true;
    elements.tp7Seek.disabled = true;
    elements.transcribeBtn.disabled = true;
    if (elements.previewBtn) elements.previewBtn.disabled = true;
    if (elements.deviceMuteBtn) elements.deviceMuteBtn.disabled = true;
    // ponytail: explicit disable above freezes the buttons during transfer;
    // updateAudioToggles() re-derives the correct enabled set once it completes.

    // Force UI repaint
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));

    const filenameAtStart = state.currentFilename;
    // Drop the previous transfer's audio now: on failure, stale lastWavBlob would
    // let batch (and the user) transcribe the OLD file's audio under this filename.
    state.transferredSamples = null;
    state.transferredFilename = null;
    state.lastWavBlob = null;
    try {
        const samples = await transferAudio();
        state.transferredSamples = samples;
        state.transferredFilename = filenameAtStart;
        state.lastWavBlob = createWavBlob(samples);

        updateAudioToggles();
        log('Preview enabled');
        elements.downloadBtn.disabled = false;

        log(`Transfer complete`, 'success');

    } catch (err) {
        log(`Transfer error: ${err.message}`, 'error');
        elements.transferBtn.disabled = false;
        elements.transferBtn.textContent = 'Transfer';
        updateAudioToggles();
    }

    // Unfreeze controls
    elements.tp7PlayBtn.disabled = false;
    elements.tp7StopBtn.disabled = false;
    elements.tp7Seek.disabled = false;
    updateButtonStates();
}
