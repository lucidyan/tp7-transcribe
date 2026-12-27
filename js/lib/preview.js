// The OS emits complete 250 ms blocks. ENTER chooses the pair. REQUEST
// takes whole seconds, so only whole seconds can be resumed unambiguously.
import { ADPCM } from './constants.js';
import { decodeAdpcmBlock, normalizeSamples } from './adpcm.js';
import { readUint32LE } from './midi.js';

export const BLOCK_SAMPLES = ADPCM.SAMPLE_RATE / 4;
const BLOCK_BYTES = 7 + BLOCK_SAMPLES / 2;

export function previewRange(rate, frames, start, duration) {
    if (![32000, 48000, 96000].includes(rate)) throw new Error('Unsupported preview rate. Use the original file.');
    if (![frames, start, duration].every(v => Number.isSafeInteger(v) && v >= 0) ||
        start * rate >= frames || duration * rate > 0xffffffff || frames > 0xffffffff) {
        throw new Error('Invalid preview range');
    }
    const remaining = frames - start * rate;
    if (duration && duration * rate > remaining) throw new Error('The selection exceeds the recording');
    const wanted = duration ? duration * rate : remaining;
    const blocks = Math.floor(wanted / (rate / 4));
    if (!blocks) throw new Error('Preview requires at least 250 ms');
    return { blocks, samples: blocks * BLOCK_SAMPLES, seconds: blocks / 4,
        tail: (wanted % (rate / 4)) / rate, start, duration };
}

export function previewStream(range, retained = []) {
    const parts = [...retained];
    let fragment = null;
    if (parts.length % 4 || parts.length >= range.blocks) throw new Error('Invalid resume offset');
    function accept(payload) {
        if (payload.length !== BLOCK_BYTES || payload[6] > 88) throw new Error('Malformed ADPCM block');
        const offset = readUint32LE(payload, 0);
        const expected = range.start * 1000 + parts.length * 250;
        if (offset !== expected || parts.length === range.blocks) {
            throw new Error(`Audio stream gap — expected ${expected} ms, received ${offset} ms`);
        }
        const samples = new Int16Array(BLOCK_SAMPLES);
        decodeAdpcmBlock(payload, 4, samples, 0);
        parts.push(samples);
    }
    return {
        get count() { return parts.length; },
        get complete() { return !fragment && parts.length === range.blocks; },
        checkpoint() {
            const full = parts.length - (parts.length % 4);
            return parts.slice(0, full === range.blocks ? full - 4 : full);
        },
        receive(evt) {
            if (evt.type === 'audio_block') {
                if (fragment) throw new Error('Transfer transport changed');
                accept(evt.payload);
                return;
            }
            if (evt.type === 'data_first') {
                // Raise the precise gap or format error for a block that never aligned.
                if (fragment?.length >= BLOCK_BYTES) accept(fragment.slice(-BLOCK_BYTES));
                if (fragment) throw new Error('Incomplete Bluetooth block');
                fragment = [];
            }
            if (!fragment) throw new Error('Missing first Bluetooth fragment');
            if (fragment.length + evt.payload.length > BLOCK_BYTES + 2) throw new Error('Oversize Bluetooth block');
            for (const b of evt.payload) fragment.push(b);
            // The OS hands the radio `sequence 47 offset block`. What the radio strips is
            // unverified on hardware, so accept the block once the tail lines up.
            const extra = fragment.length - BLOCK_BYTES;
            if (extra >= 0 && fragment[extra + 6] <= 88 &&
                readUint32LE(fragment, extra) === range.start * 1000 + parts.length * 250) {
                accept(fragment.slice(extra));
                fragment = null;
            }
        },
        finish(normalize) {
            if (!this.complete) throw new Error(`Incomplete audio — ${parts.length} of ${range.blocks} blocks`);
            const samples = new Int16Array(range.samples);
            for (const [i, part] of parts.entries()) samples.set(part, i * BLOCK_SAMPLES);
            return normalize ? normalizeSamples(samples) : samples;
        }
    };
}
