// Unit tests for js/lib/adpcm.js — ADPCM decoding and WAV creation
// ==================================================================

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { decodeADPCM, decodeAdpcmBlock, createWavBlob } from '../../js/lib/adpcm.js';
import { PKT } from '../../js/lib/constants.js';

// Golden vectors captured by running the device's OWN native decoder
// (reference output) on real + synthetic ADPCM blocks.
// These lock our JS decoder to byte-for-byte parity with the original.
const golden = JSON.parse(readFileSync(new URL('./fixtures/adpcm_golden.json', import.meta.url), 'utf8'));

// Build a logical AUDIO_DATA message: [4-byte LE offset][predictor int16 BE][stepIndex][data...]
function message(offset, predictorBE, stepIndex, data) {
    return new Uint8Array([
        offset & 0xFF, (offset >> 8) & 0xFF, (offset >> 16) & 0xFF, (offset >> 24) & 0xFF,
        (predictorBE >> 8) & 0xFF, predictorBE & 0xFF, stepIndex, ...data
    ]);
}

describe('decodeAdpcmBlock — byte-identical to the device native decode', () => {
    for (const [name, vec] of Object.entries(golden)) {
        it(`matches native output for "${name}" (${vec.pcm.length} samples)`, () => {
            const out = [];
            decodeAdpcmBlock(vec.block, 0, out);
            assert.deepEqual(out, vec.pcm);
        });
    }
});

describe('decodeADPCM — logical-message reassembly + normalization', () => {
    it('USB: decodes an audio_block, stripping the 4-byte offset (2 samples per byte)', () => {
        const samples = decodeADPCM([{ type: 'audio_block', payload: message(250, 0, 0, [0x11, 0x11, 0x11]) }]);
        assert.equal(samples.length, 6); // 3 data bytes × 2 nibbles
    });

    it('USB: the offset bytes are purely stripped (do not affect audio)', () => {
        const data = [0x35, 0x82, 0x14, 0x77, 0x09];
        const a = decodeADPCM([{ type: 'audio_block', payload: message(0, 0x0102, 5, data) }]);
        const b = decodeADPCM([{ type: 'audio_block', payload: message(987654, 0x0102, 5, data) }]);
        assert.deepEqual(a, b);
    });

    it('reads the predictor big-endian (0x7FFF clamps to a constant; LE -129 would vary)', () => {
        // BE predictor 32767 + positive deltas stays clamped → constant signal → DC-removed to all 0.
        const samples = decodeADPCM([{ type: 'audio_block', payload: message(0, 0x7FFF, 0, new Array(12).fill(0x77)) }]);
        assert.ok(samples.every(s => s === 0), 'big-endian predictor should give a constant (clamped) signal');
    });

    it('resets codec state per block (two USB blocks decode independently)', () => {
        // Second block's offset = samples decoded so far (2 data bytes × 2 nibbles = 4).
        const samples = decodeADPCM([
            { type: 'audio_block', payload: message(0, 0, 0, [0x11, 0x22]) },
            { type: 'audio_block', payload: message(4, 0, 0, [0x33, 0x44]) }
        ]);
        assert.equal(samples.length, 8);
    });

    it('returns an Int16Array (typed pipeline, no plain-array copies)', () => {
        const samples = decodeADPCM([{ type: 'audio_block', payload: message(0, 0, 0, [0x11, 0x11]) }]);
        assert.ok(samples instanceof Int16Array);
    });

    it('anchors on the first block offset (transfers need not start at sample 0)', () => {
        const samples = decodeADPCM([
            { type: 'audio_block', payload: message(1000, 0, 0, [0x11, 0x22]) },
            { type: 'audio_block', payload: message(1004, 0, 0, [0x33, 0x44]) }
        ]);
        assert.equal(samples.length, 8);
    });

    it('throws on a sample-offset gap (lost block must not silently shift audio)', () => {
        assert.throws(() => decodeADPCM([
            { type: 'audio_block', payload: message(0, 0, 0, [0x11, 0x22]) },
            // First block produced 4 samples, but this one claims offset 12 → a block was lost.
            { type: 'audio_block', payload: message(12, 0, 0, [0x33, 0x44]) }
        ]), /gap/i);
    });

    it('BLE: a message split across DATA_FIRST + DATA_CONT decodes identically to one USB block', () => {
        const msg = message(0, 0x0102, 5, [0x35, 0x82, 0x14, 0x77, 0x09]);
        const usb = decodeADPCM([{ type: 'audio_block', payload: msg }]);
        const ble = decodeADPCM([
            { type: PKT.DATA_FIRST, payload: msg.slice(0, 6) },
            { type: PKT.DATA_CONT, payload: msg.slice(6) }
        ]);
        assert.deepEqual(ble, usb);
    });

    it('BLE: each new DATA_FIRST starts a fresh block', () => {
        const samples = decodeADPCM([
            { type: PKT.DATA_FIRST, payload: message(0, 0, 0, [0x11, 0x22]) },
            { type: PKT.DATA_FIRST, payload: message(4, 0, 0, [0x33, 0x44]) }
        ]);
        assert.equal(samples.length, 8);
    });

    it('ignores a DATA_CONT with no preceding DATA_FIRST', () => {
        const samples = decodeADPCM([{ type: PKT.DATA_CONT, payload: new Uint8Array([1, 2, 3, 4, 5, 6, 7]) }]);
        assert.equal(samples.length, 0);
    });

    it('returns empty when there are no audio packets', () => {
        assert.equal(decodeADPCM([{ type: 'track_event' }]).length, 0);
    });

    it('normalizes to a target RMS near 2000', () => {
        const samples = decodeADPCM([{ type: 'audio_block', payload: message(0, 0, 7, new Array(100).fill(0x12)) }]);
        const rms = Math.sqrt(samples.reduce((sum, s) => sum + s * s, 0) / samples.length);
        assert.ok(rms > 1000 && rms < 3000, `RMS ${rms} should be near 2000`);
    });

    it('clamps samples to int16 range', () => {
        const samples = decodeADPCM([{ type: 'audio_block', payload: message(0, 0, 7, new Array(50).fill(0x77)) }]);
        for (const s of samples) {
            assert.ok(s >= -32768 && s <= 32767, `sample ${s} out of int16 range`);
        }
    });
});

describe('createWavBlob', () => {
    // In Node.js, Blob is available since v18 but may not have arrayBuffer
    // We test the function can be called and returns correct structure

    it('creates a Blob with audio/wav type', () => {
        const samples = [0, 100, -100, 32767, -32768];
        const blob = createWavBlob(samples, 16000);
        assert.equal(blob.type, 'audio/wav');
    });

    it('has correct size (44-byte header + 2 bytes per sample)', () => {
        const samples = [0, 100, -100];
        const blob = createWavBlob(samples, 16000);
        assert.equal(blob.size, 44 + samples.length * 2);
    });

    it('defaults to 16000 sample rate', () => {
        const blob = createWavBlob([0]);
        assert.equal(blob.size, 44 + 2);
    });

    it('handles empty samples', () => {
        const blob = createWavBlob([], 16000);
        assert.equal(blob.size, 44);
    });

    it('WAV header contains RIFF and WAVE markers', async () => {
        const samples = [100, -100];
        const blob = createWavBlob(samples, 16000);
        const buf = await blob.arrayBuffer();
        const view = new DataView(buf);
        // RIFF at offset 0
        const riff = String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3));
        assert.equal(riff, 'RIFF');
        // WAVE at offset 8
        const wave = String.fromCharCode(view.getUint8(8), view.getUint8(9), view.getUint8(10), view.getUint8(11));
        assert.equal(wave, 'WAVE');
    });

    it('WAV header has correct sample rate', async () => {
        const blob = createWavBlob([0], 44100);
        const buf = await blob.arrayBuffer();
        const view = new DataView(buf);
        assert.equal(view.getUint32(24, true), 44100);
    });

    it('WAV samples are written correctly', async () => {
        const samples = [1234, -5678];
        const blob = createWavBlob(samples, 16000);
        const buf = await blob.arrayBuffer();
        const view = new DataView(buf);
        assert.equal(view.getInt16(44, true), 1234);
        assert.equal(view.getInt16(46, true), -5678);
    });
});
