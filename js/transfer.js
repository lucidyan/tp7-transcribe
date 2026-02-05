// Audio Transfer from TP-7
// =========================

import { CMD, SYSEX } from './constants.js';
import { frame, cmd } from './midi.js';
import { decodeADPCM, createWavBlob } from './adpcm.js';
import { elements, log, debugLog, formatTime, sleep } from './ui.js';
import { state, resetPackets } from './state.js';
import { updateButtonStates } from './ble.js';

/**
 * Transfer audio data from TP-7 device
 * @returns {Promise<number[]>} Decoded PCM samples
 */
export async function transferAudio() {
    resetPackets();

    log('Starting transfer...');
    const pathArray = [0].concat(Array.from(state.pathBytes));
    const enterPkt = frame(cmd(CMD.ENTER_FILE_TRANSFER, 2, pathArray));
    debugLog('TX', enterPkt, 'ENTER_FILE_TRANSFER');
    await state.characteristic.writeValueWithoutResponse(enterPkt);
    await sleep(1000);

    log('Requesting audio...');
    const reqPkt = frame(cmd(CMD.REQUEST_AUDIO, 3, [0, 0, 0, 0, 0, SYSEX.MAX_7BIT, SYSEX.MAX_7BIT, SYSEX.MAX_7BIT, SYSEX.MAX_7BIT]));
    debugLog('TX', reqPkt, 'REQUEST_AUDIO');
    await state.characteristic.writeValueWithoutResponse(reqPkt);

    // Wait for transfer to complete
    let lastCount = 0;
    let stall = 0;
    for (let i = 0; i < 600; i++) {
        await sleep(500);
        if (state.packets.length !== lastCount) {
            lastCount = state.packets.length;
            stall = 0;
        } else {
            stall++;
            if (stall > 10 && state.packets.length > 0) break;
        }
    }

    const totalBytes = state.packets.reduce((sum, p) => sum + p.payload.length, 0);
    log(`Received: ${state.packets.length} packets, ${Math.round(totalBytes/1024)}KB`, 'success');

    // Close file transfer (but keep session open)
    const quitPkt = frame(cmd(CMD.QUIT_FILE_TRANSFER, 4));
    debugLog('TX', quitPkt, 'QUIT_FILE_TRANSFER');
    await state.characteristic.writeValueWithoutResponse(quitPkt);
    await sleep(300);

    // Decode ADPCM to PCM
    log('Decoding...');
    const samples = decodeADPCM(state.packets);
    state.tp7FileDuration = samples.length / 16000;
    elements.tp7Duration.textContent = formatTime(state.tp7FileDuration);
    log(`Decoded: ${formatTime(state.tp7FileDuration)}`);

    return samples;
}

/**
 * Handle transfer button click
 */
export async function runTransfer() {
    elements.transferBtn.disabled = true;
    elements.transferBtn.textContent = 'Transferring...';

    // Force UI repaint
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));

    try {
        const samples = await transferAudio();
        state.transferredSamples = samples;
        state.transferredFilename = state.currentFilename;
        state.lastWavBlob = createWavBlob(samples);

        // Enable preview button
        if (elements.previewBtn) {
            elements.previewBtn.disabled = false;
            log('Preview enabled');
        }

        log(`Transfer complete`, 'success');
        updateButtonStates();

    } catch (err) {
        log(`Transfer error: ${err.message}`, 'error');
        elements.transferBtn.disabled = false;
        elements.transferBtn.textContent = 'Transfer';
    }
}
