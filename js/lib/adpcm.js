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
const OFFSET_HEADER_SIZE = 4;  // each logical AUDIO_DATA message starts with a 4-byte LE sample offset
const ADPCM_HEADER_SIZE = 3;   // block header: predictor int16 (big-endian) + step index byte
const MAX_STEP_INDEX = 88;
const INT16_MIN = -32768;
const INT16_MAX = 32767;
const UINT16_SIGNED_THRESHOLD = 32768;
const TARGET_RMS = 2000;

/**
 * Decode one self-contained DVI/IMA ADPCM block, appending samples to `out`.
 *
 * Layout is byte-for-byte the device's native decoder (reference output,
 * verified identical on hardware): a 3-byte header — predictor as a signed int16
 * BIG-ENDIAN, then the step index — followed by 4-bit nibbles, two samples per
 * byte, HIGH nibble first.
 * @param {Uint8Array|number[]} buf
 * @param {number} start - index of the block's predictor byte
 * @param {number[]} out - decoded samples are appended here
 */
export function decodeAdpcmBlock(buf, start, out) {
    let predictor = (buf[start] << 8) | buf[start + 1];   // big-endian, as the device encodes it
    if (predictor >= UINT16_SIGNED_THRESHOLD) predictor -= 2 * UINT16_SIGNED_THRESHOLD;
    let stepIndex = Math.min(MAX_STEP_INDEX, Math.max(0, buf[start + 2]));
    let step = STEP_TABLE[stepIndex];

    for (let i = start + ADPCM_HEADER_SIZE; i < buf.length; i++) {
        const byte = buf[i];
        const highNibble = (byte >> 4) & 0xF;
        const lowNibble = byte & 0xF;
        for (const nibble of [highNibble, lowNibble]) {
            stepIndex = Math.max(0, Math.min(MAX_STEP_INDEX, stepIndex + INDEX_TABLE[nibble]));
            let diff = step >> 3;
            if (nibble & 4) diff += step;
            if (nibble & 2) diff += step >> 1;
            if (nibble & 1) diff += step >> 2;
            predictor = Math.max(INT16_MIN, Math.min(INT16_MAX, predictor + (nibble & 8 ? -diff : diff)));
            step = STEP_TABLE[stepIndex];
            out.push(predictor);
        }
    }
}

/** Remove DC offset, then scale to TARGET_RMS. */
function normalizeSamples(samples) {
    if (samples.length === 0) return samples;
    const mean = samples.reduce((sum, s) => sum + s, 0) / samples.length;
    const centered = samples.map(s => s - mean);
    const rms = Math.sqrt(centered.reduce((sum, s) => sum + s * s, 0) / centered.length) || 1;
    const scale = TARGET_RMS / rms;
    return centered.map(s => Math.max(INT16_MIN, Math.min(INT16_MAX, Math.round(s * scale))));
}

/**
 * Decode received TP-7 audio packets to normalized 16-bit PCM samples.
 *
 * Transport-agnostic. The device sends a sequence of logical AUDIO_DATA messages,
 * each one `[4-byte sample offset][independent ADPCM block]`. The block carries its
 * own predictor/step header, so each is decoded with fresh codec state — matching the
 * device's native per-block decode. The transports differ only in framing:
 *   - USB MIDI: each message arrives as one AUDIO_DATA SysEx → an 'audio_block' packet.
 *   - BLE: a message is split across one DATA_FIRST (start) + N DATA_CONT (continue) packets.
 * @param {{type: string|number, payload: Uint8Array}[]} packets
 * @returns {number[]} Normalized PCM samples (16-bit signed)
 */
export function decodeADPCM(packets) {
    const samples = [];
    let current = null;
    const flush = () => {
        if (current && current.length >= OFFSET_HEADER_SIZE + ADPCM_HEADER_SIZE) {
            decodeAdpcmBlock(current, OFFSET_HEADER_SIZE, samples);
        }
        current = null;
    };

    for (const pkt of packets) {
        if (pkt.type === 'audio_block') {            // USB: one complete message per SysEx
            current = pkt.payload;
            flush();
        } else if (pkt.type === PKT.DATA_FIRST) {    // BLE: first fragment of a new message
            flush();
            current = [...pkt.payload];
        } else if (pkt.type === PKT.DATA_CONT && current) {  // BLE: continuation fragment
            for (const b of pkt.payload) current.push(b);
        }
    }
    flush();

    return normalizeSamples(samples);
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
