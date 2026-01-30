// ADPCM Decoding and WAV Creation
// ================================

import { INDEX_TABLE, STEP_TABLE, PKT } from './constants.js';

/**
 * @typedef {Object} Packet
 * @property {number} type - Packet type (PKT.DATA_FIRST or PKT.DATA_CONT)
 * @property {Uint8Array} payload - Packet payload data
 */

/**
 * Decode ADPCM packets to PCM samples
 * @param {Packet[]} packets - Array of received data packets
 * @returns {number[]} Normalized PCM samples (16-bit signed)
 */
export function decodeADPCM(packets) {
    const audioData = [];
    for (const pkt of packets) {
        const start = pkt.type === PKT.DATA_FIRST ? 5 : 0;
        for (let i = start; i < pkt.payload.length; i++) {
            audioData.push(pkt.payload[i]);
        }
    }

    let start = 0;
    while (start < audioData.length && audioData[start] === 0) start++;

    let pred = audioData[start] | (audioData[start + 1] << 8);
    if (pred >= 32768) pred -= 65536;
    let idx = Math.min(88, Math.max(0, audioData[start + 2]));
    let step = STEP_TABLE[idx];

    const samples = [];
    for (let i = start + 3; i < audioData.length; i++) {
        const byte = audioData[i];
        for (let nibbleIdx = 0; nibbleIdx < 2; nibbleIdx++) {
            const delta = nibbleIdx === 0 ? (byte >> 4) & 0xF : byte & 0xF;
            idx = Math.max(0, Math.min(88, idx + INDEX_TABLE[delta]));
            let diff = step >> 3;
            if (delta & 4) diff += step;
            if (delta & 2) diff += step >> 1;
            if (delta & 1) diff += step >> 2;
            pred = Math.max(-32768, Math.min(32767, pred + (delta & 8 ? -diff : diff)));
            step = STEP_TABLE[idx];
            samples.push(pred);
        }
    }

    // Normalize audio - remove DC offset and scale
    const mean = samples.reduce((sum, s) => sum + s, 0) / samples.length;
    const dcRemoved = samples.map(s => s - mean);
    const rms = Math.sqrt(dcRemoved.reduce((sum, s) => sum + s * s, 0) / dcRemoved.length);
    const scale = 2000 / rms;
    const normalized = dcRemoved.map(s => Math.max(-32768, Math.min(32767, Math.round(s * scale))));

    return normalized;
}

/**
 * Create WAV blob from PCM samples
 * @param {number[]} samples - PCM samples (16-bit signed)
 * @param {number} [sampleRate=16000] - Sample rate in Hz
 * @returns {Blob} WAV audio blob
 */
export function createWavBlob(samples, sampleRate = 16000) {
    const dataSize = samples.length * 2;
    const buffer = new ArrayBuffer(44 + dataSize);
    const view = new DataView(buffer);

    /**
     * Write ASCII string to buffer
     * @param {number} offset
     * @param {string} str
     */
    const writeString = (offset, str) => {
        for (let i = 0; i < str.length; i++) {
            view.setUint8(offset + i, str.charCodeAt(i));
        }
    };

    writeString(0, 'RIFF');
    view.setUint32(4, 36 + dataSize, true);
    writeString(8, 'WAVE');
    writeString(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeString(36, 'data');
    view.setUint32(40, dataSize, true);

    for (let i = 0; i < samples.length; i++) {
        view.setInt16(44 + i * 2, samples[i], true);
    }

    return new Blob([buffer], { type: 'audio/wav' });
}
