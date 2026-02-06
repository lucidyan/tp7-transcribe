// Audio Transfer from TP-7
// =========================

import { CMD, ADPCM } from './constants.js';
import { frame, cmd, nextRid, requestAudioArgs, fileTransferPath } from './midi.js';
import { decodeADPCM, createWavBlob } from './adpcm.js';
import { elements, log, debugLog, formatTime, sleep } from './ui.js';
import { state, resetPackets } from './state.js';
import { updateButtonStates, tp7Pause } from './ble.js';

const POLL_INTERVAL_MS = 500;
const MAX_POLLS = 600;          // 600 * 500ms = 5 minutes max transfer time
const STALL_THRESHOLD = 10;     // 10 * 500ms = 5 seconds with no new packets = done
const DELAY_ENTER_TRANSFER_MS = 1000;
const DELAY_QUIT_TRANSFER_MS = 300;
const BYTES_PER_KB = 1024;

/**
 * Transfer audio data from TP-7 device
 * @returns {Promise<number[]>} Decoded PCM samples
 */
export async function transferAudio() {
    resetPackets();

    log('Starting transfer...');
    const enterPkt = frame(cmd(CMD.ENTER_FILE_TRANSFER, nextRid(), fileTransferPath(state.pathBytes)));
    debugLog('TX', enterPkt, 'ENTER_FILE_TRANSFER');
    await state.characteristic.writeValueWithoutResponse(enterPkt);
    await sleep(DELAY_ENTER_TRANSFER_MS);

    log('Requesting audio...');
    const track = 0;
    const reqPkt = frame(cmd(CMD.REQUEST_AUDIO, nextRid(), requestAudioArgs(track)));
    debugLog('TX', reqPkt, 'REQUEST_AUDIO');
    await state.characteristic.writeValueWithoutResponse(reqPkt);

    // Wait for transfer to complete (poll until no new packets arrive)
    let lastCount = 0;
    let stallCount = 0;
    for (let i = 0; i < MAX_POLLS; i++) {
        await sleep(POLL_INTERVAL_MS);
        if (state.packets.length !== lastCount) {
            lastCount = state.packets.length;
            stallCount = 0;
        } else {
            stallCount++;
            if (stallCount > STALL_THRESHOLD && state.packets.length > 0) break;
        }
    }

    const totalBytes = state.packets.reduce((sum, p) => sum + p.payload.length, 0);
    log(`Received: ${state.packets.length} packets, ${Math.round(totalBytes / BYTES_PER_KB)}KB`, 'success');

    // Close file transfer (but keep session open)
    if (state.characteristic) {
        const quitPkt = frame(cmd(CMD.QUIT_FILE_TRANSFER, nextRid()));
        debugLog('TX', quitPkt, 'QUIT_FILE_TRANSFER');
        await state.characteristic.writeValueWithoutResponse(quitPkt);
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

    // Force UI repaint
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));

    try {
        const samples = await transferAudio();
        state.transferredSamples = samples;
        state.transferredFilename = state.currentFilename;
        state.lastWavBlob = createWavBlob(samples);

        if (elements.previewBtn) {
            elements.previewBtn.disabled = false;
            log('Preview enabled');
        }

        log(`Transfer complete`, 'success');

    } catch (err) {
        log(`Transfer error: ${err.message}`, 'error');
        elements.transferBtn.disabled = false;
        elements.transferBtn.textContent = 'Transfer';
    }

    // Unfreeze controls
    elements.tp7PlayBtn.disabled = false;
    elements.tp7StopBtn.disabled = false;
    elements.tp7Seek.disabled = false;
    updateButtonStates();
}
