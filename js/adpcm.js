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
const DATA_FIRST_HEADER_SIZE = 5;
const MAX_STEP_INDEX = 88;
const INT16_MIN = -32768;
const INT16_MAX = 32767;
const UINT16_SIGNED_THRESHOLD = 32768;
const ADPCM_HEADER_SIZE = 3; // 2 bytes predictor + 1 byte step index
const TARGET_RMS = 2000;

export function decodeADPCM(packets) {
    // Concatenate all audio payloads (DATA_FIRST has a 5-byte header to skip)
    const audioData = [];
    for (const pkt of packets) {
        const payloadStart = pkt.type === PKT.DATA_FIRST ? DATA_FIRST_HEADER_SIZE : 0;
        for (let i = payloadStart; i < pkt.payload.length; i++) {
            audioData.push(pkt.payload[i]);
        }
    }

    // Skip leading zero padding
    let offset = 0;
    while (offset < audioData.length && audioData[offset] === 0) offset++;

    // Read ADPCM header: initial predictor (signed int16 LE) + step index
    let predictor = audioData[offset] | (audioData[offset + 1] << 8);
    if (predictor >= UINT16_SIGNED_THRESHOLD) predictor -= 2 * UINT16_SIGNED_THRESHOLD;
    let stepIndex = Math.min(MAX_STEP_INDEX, Math.max(0, audioData[offset + 2]));
    let step = STEP_TABLE[stepIndex];

    // Decode 4-bit ADPCM nibbles (high nibble first per byte)
    const samples = [];
    for (let i = offset + ADPCM_HEADER_SIZE; i < audioData.length; i++) {
        const byte = audioData[i];
        const highNibble = (byte >> 4) & 0xF;
        const lowNibble = byte & 0xF;

        for (const nibble of [highNibble, lowNibble]) {
            stepIndex = Math.max(0, Math.min(MAX_STEP_INDEX, stepIndex + INDEX_TABLE[nibble]));
            let diff = step >> 3;
            if (nibble & 4) diff += step;
            if (nibble & 2) diff += step >> 1;
            if (nibble & 1) diff += step >> 2;
            const sign = (nibble & 8) ? -1 : 1;
            predictor = Math.max(INT16_MIN, Math.min(INT16_MAX, predictor + sign * diff));
            step = STEP_TABLE[stepIndex];
            samples.push(predictor);
        }
    }

    // Normalize: remove DC offset, then scale to target RMS
    const mean = samples.reduce((sum, s) => sum + s, 0) / samples.length;
    const centered = samples.map(s => s - mean);
    const rms = Math.sqrt(centered.reduce((sum, s) => sum + s * s, 0) / centered.length);
    const scale = TARGET_RMS / rms;
    return centered.map(s => Math.max(INT16_MIN, Math.min(INT16_MAX, Math.round(s * scale))));
}

/**
 * Create WAV blob from PCM samples
 * @param {number[]} samples - PCM samples (16-bit signed)
 * @param {number} [sampleRate=16000] - Sample rate in Hz
 * @returns {Blob} WAV audio blob
 */
const WAV_HEADER_SIZE = 44;
const PCM_FORMAT = 1;
const MONO = 1;
const BITS_PER_SAMPLE = 16;
const BYTES_PER_SAMPLE = BITS_PER_SAMPLE / 8;

export function createWavBlob(samples, sampleRate = 16000) {
    const dataSize = samples.length * BYTES_PER_SAMPLE;
    const buffer = new ArrayBuffer(WAV_HEADER_SIZE + dataSize);
    const view = new DataView(buffer);

    const writeString = (offset, str) => {
        for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
    };

    // RIFF header
    writeString(0, 'RIFF');
    view.setUint32(4, 36 + dataSize, true);       // file size - 8
    writeString(8, 'WAVE');

    // fmt chunk
    writeString(12, 'fmt ');
    view.setUint32(16, 16, true);                  // chunk size
    view.setUint16(20, PCM_FORMAT, true);           // audio format (PCM)
    view.setUint16(22, MONO, true);                 // channels
    view.setUint32(24, sampleRate, true);            // sample rate
    view.setUint32(28, sampleRate * BYTES_PER_SAMPLE, true); // byte rate
    view.setUint16(32, BYTES_PER_SAMPLE, true);     // block align
    view.setUint16(34, BITS_PER_SAMPLE, true);      // bits per sample

    // data chunk
    writeString(36, 'data');
    view.setUint32(40, dataSize, true);

    for (let i = 0; i < samples.length; i++) {
        view.setInt16(WAV_HEADER_SIZE + i * BYTES_PER_SAMPLE, samples[i], true);
    }

    return new Blob([buffer], { type: 'audio/wav' });
}
