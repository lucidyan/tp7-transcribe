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
 * @returns {Int16Array} Normalized PCM samples (16-bit signed)
 */
const OFFSET_HEADER_SIZE = 4;  // each logical AUDIO_DATA message starts with a 4-byte LE sample offset
const ADPCM_HEADER_SIZE = 3;   // block header: predictor int16 (big-endian) + step index byte
const MAX_STEP_INDEX = 88;
const INT16_MIN = -32768;
const INT16_MAX = 32767;
const UINT16_SIGNED_THRESHOLD = 32768;
const TARGET_RMS = 2000;
const INITIAL_SAMPLE_CAPACITY = 65536;  // 4s at 16kHz; grows by doubling

/**
 * Decode one self-contained DVI/IMA ADPCM block, appending samples to `out`.
 *
 * Layout is byte-for-byte the device's native decoder (reference output,
 * verified identical on hardware): a 3-byte header — predictor as a signed int16
 * BIG-ENDIAN, then the step index — followed by 4-bit nibbles, two samples per
 * byte, HIGH nibble first.
 * @param {Uint8Array|number[]} buf
 * @param {number} start - index of the block's predictor byte
 * @param {Int16Array|number[]} out - decoded samples are written here starting at outPos
 * @param {number} [outPos=0] - index in `out` to write the first sample
 * @returns {number} Index one past the last sample written (2 per data byte)
 */
export function decodeAdpcmBlock(buf, start, out, outPos = 0) {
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
            out[outPos++] = predictor;
        }
    }
    return outPos;
}

/** Remove DC offset, then scale to TARGET_RMS. Returns a new Int16Array. */
export function normalizeSamples(samples) {
    if (samples.length === 0) return samples;
    let sum = 0;
    for (let i = 0; i < samples.length; i++) sum += samples[i];
    const mean = sum / samples.length;
    let sumSq = 0;
    for (let i = 0; i < samples.length; i++) {
        const c = samples[i] - mean;
        sumSq += c * c;
    }
    const rms = Math.sqrt(sumSq / samples.length) || 1;
    const scale = TARGET_RMS / rms;
    const out = new Int16Array(samples.length);
    for (let i = 0; i < samples.length; i++) {
        out[i] = Math.max(INT16_MIN, Math.min(INT16_MAX, Math.round((samples[i] - mean) * scale)));
    }
    return out;
}

/**
 * Legacy sample-offset fixture decoder. For live TP-7 transfers use
 * previewStream in preview.js, which checks millisecond offsets and length.
 *
 * Transport-agnostic. The device sends a sequence of logical AUDIO_DATA messages,
 * each one `[4-byte sample offset][independent ADPCM block]`. The block carries its
 * own predictor/step header, so each is decoded with fresh codec state — matching the
 * device's native per-block decode. The transports differ only in framing:
 *   - USB MIDI: each message arrives as one AUDIO_DATA SysEx → an 'audio_block' packet.
 *   - BLE: a message is split across one DATA_FIRST (start) + N DATA_CONT (continue) packets.
 * Each message's 4-byte offset states which sample its block starts at; a mismatch
 * with the accumulated sample count means a block was lost in transit, and we throw
 * rather than silently shift all later audio (and word timestamps) earlier.
 * @param {{type: string|number, payload: Uint8Array}[]} packets
 * @returns {Int16Array} Normalized PCM samples (16-bit signed)
 * @throws {Error} If a block's sample offset reveals a gap in the stream
 */
export function decodeADPCM(packets) {
    let samples = new Int16Array(INITIAL_SAMPLE_CAPACITY);
    let count = 0;
    let expectedOffset = null;
    let current = null;
    const flush = () => {
        if (current && current.length >= OFFSET_HEADER_SIZE + ADPCM_HEADER_SIZE) {
            // 4-byte LE sample offset: where this block's samples belong in the stream.
            const offset = (current[0] | (current[1] << 8) | (current[2] << 16) | (current[3] << 24)) >>> 0;
            if (expectedOffset === null) expectedOffset = offset;  // anchor on the first block
            if (offset !== expectedOffset) {
                throw new Error(`Audio stream gap: block claims sample offset ${offset}, expected ${expectedOffset} — a transfer packet was lost`);
            }
            const blockSamples = (current.length - OFFSET_HEADER_SIZE - ADPCM_HEADER_SIZE) * 2;
            if (count + blockSamples > samples.length) {
                const grown = new Int16Array(Math.max(samples.length * 2, count + blockSamples));
                grown.set(samples);
                samples = grown;
            }
            count = decodeAdpcmBlock(current, OFFSET_HEADER_SIZE, samples, count);
            expectedOffset += blockSamples;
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

    return normalizeSamples(samples.subarray(0, count));
}

/**
 * Create WAV blob from PCM samples
 * @param {Int16Array|number[]} samples - PCM samples (16-bit signed)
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
