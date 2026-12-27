// Unit tests for js/lib/midi.js — MIDI 7-bit encoding/decoding
// =============================================================

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
    midi7bitPack, midi7bitUnpack, readUint32LE, uint32ToLE,
    encode7bitLE, encodeInlineMsbLE32, decodeInlineMsbLE32,
    isDataByte, isProductCmd, readFirstDataByte, collectDataBytes,
    extractDataBytes, isSysexHeader, loadFileArgs
} from '../../js/lib/midi.js';
import { SYSEX, TE_CMD } from '../../js/lib/constants.js';

describe('midi7bitPack / midi7bitUnpack', () => {
    it('round-trips simple data (no high bits)', () => {
        const data = [0x00, 0x01, 0x7F, 0x3A, 0x55, 0x20, 0x10];
        assert.deepEqual(midi7bitUnpack(midi7bitPack(data)), data);
    });

    it('round-trips data with high bits set', () => {
        const data = [0x80, 0xFF, 0xA5, 0xC0, 0x00, 0x7F, 0xFE];
        assert.deepEqual(midi7bitUnpack(midi7bitPack(data)), data);
    });

    it('round-trips partial group (less than 7 bytes)', () => {
        const data = [0x42, 0x83, 0xFF];
        assert.deepEqual(midi7bitUnpack(midi7bitPack(data)), data);
    });

    it('round-trips across multiple groups', () => {
        const data = [];
        for (let i = 0; i < 20; i++) data.push(i * 13 & 0xFF);
        assert.deepEqual(midi7bitUnpack(midi7bitPack(data)), data);
    });

    it('handles empty input', () => {
        assert.deepEqual(midi7bitPack([]), []);
        assert.deepEqual(midi7bitUnpack([]), []);
    });

    it('handles single byte', () => {
        const data = [0x42];
        assert.deepEqual(midi7bitUnpack(midi7bitPack(data)), data);
    });

    it('handles single byte with high bit', () => {
        const data = [0xFF];
        assert.deepEqual(midi7bitUnpack(midi7bitPack(data)), data);
    });

    it('pack produces correct MSB indicator', () => {
        // Byte 0 has high bit → MSB bit 0 set = 0x01
        const packed = midi7bitPack([0x80]);
        assert.equal(packed[0], 0x01); // MSB indicator
        assert.equal(packed[1], 0x00); // 0x80 with high bit stripped
    });

    it('unpack restores high bits correctly', () => {
        // MSB=0x01 means byte 0 gets high bit back
        const unpacked = midi7bitUnpack([0x01, 0x00]);
        assert.deepEqual(unpacked, [0x80]);
    });

    it('round-trips all-zero data', () => {
        const data = [0, 0, 0, 0, 0, 0, 0];
        assert.deepEqual(midi7bitUnpack(midi7bitPack(data)), data);
    });

    it('round-trips all-0xFF data', () => {
        const data = [0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF];
        assert.deepEqual(midi7bitUnpack(midi7bitPack(data)), data);
    });
});

describe('readUint32LE / uint32ToLE', () => {
    it('round-trips zero', () => {
        const bytes = uint32ToLE(0);
        assert.equal(readUint32LE(bytes, 0), 0);
    });

    it('round-trips 48000 (typical sample rate)', () => {
        const val = 48000;
        const bytes = uint32ToLE(val);
        assert.equal(readUint32LE(bytes, 0), val);
    });

    it('round-trips max uint32', () => {
        const val = 0xFFFFFFFF;
        const bytes = uint32ToLE(val);
        assert.equal(readUint32LE(bytes, 0), val);
    });

    it('reads from offset', () => {
        const bytes = [0x00, 0x00, ...uint32ToLE(12345)];
        assert.equal(readUint32LE(bytes, 2), 12345);
    });
});

describe('encode7bitLE', () => {
    it('encodes zero', () => {
        const result = encode7bitLE(0);
        assert.deepEqual(result, [0, 0, 0, 0]);
    });

    it('encodes small value', () => {
        const result = encode7bitLE(500);
        // 500 = 0b111110100
        // byte0: 500 & 0x7F = 0b1110100 = 116
        // byte1: (500>>7) & 0x7F = 0b11 = 3
        assert.equal(result[0], 116);
        assert.equal(result[1], 3);
        assert.equal(result[2], 0);
        assert.equal(result[3], 0);
    });
});

describe('encodeInlineMsbLE32 / decodeInlineMsbLE32', () => {
    it('round-trips zero', () => {
        const { msb, args } = encodeInlineMsbLE32(0);
        assert.equal(decodeInlineMsbLE32(msb, args), 0);
    });

    it('round-trips 5230ms', () => {
        const { msb, args } = encodeInlineMsbLE32(5230);
        assert.equal(decodeInlineMsbLE32(msb, args), 5230);
    });

    it('round-trips value with high bytes', () => {
        const val = 300000; // ~5 minutes
        const { msb, args } = encodeInlineMsbLE32(val);
        assert.equal(decodeInlineMsbLE32(msb, args), val);
    });

    it('round-trips all bytes with high bit set', () => {
        // 0x80808080 has high bit in every byte
        const val = 0x80808080 >>> 0;
        const { msb, args } = encodeInlineMsbLE32(val);
        assert.equal(decodeInlineMsbLE32(msb, args) >>> 0, val);
    });
});

describe('isDataByte', () => {
    it('returns true for bytes < 0x80', () => {
        assert.equal(isDataByte(0x00), true);
        assert.equal(isDataByte(0x7F), true);
        assert.equal(isDataByte(0x42), true);
    });

    it('returns false for bytes >= 0x80', () => {
        assert.equal(isDataByte(0x80), false);
        assert.equal(isDataByte(0xFF), false);
        assert.equal(isDataByte(0xF0), false);
    });
});

describe('isProductCmd', () => {
    it('returns true when 0x7F is at i-2 and i >= 5', () => {
        const data = new Uint8Array([0x01, 0x80, 0x80, 0xF0, 0x00, 0x7F, 0x00, 0x4B]);
        assert.equal(isProductCmd(data, 7), true);
    });

    it('returns false when i < 5', () => {
        const data = new Uint8Array([0x7F, 0x00, 0x4B, 0x00, 0x00]);
        assert.equal(isProductCmd(data, 2), false);
    });
});

describe('readFirstDataByte', () => {
    it('reads first data byte after index', () => {
        const data = new Uint8Array([0x00, 0x4E, 0x80, 0x01, 0xF7]);
        assert.equal(readFirstDataByte(data, 1), 0x01); // skips 0x80 (status byte)
    });

    it('returns null when no data byte found before F7', () => {
        const data = new Uint8Array([0x00, 0x4E, 0x80, 0xF7]);
        assert.equal(readFirstDataByte(data, 1), null);
    });
});

describe('collectDataBytes', () => {
    it('collects N data bytes', () => {
        const data = new Uint8Array([0x00, 0x4D, 0x80, 0x01, 0x02, 0x03, 0x04, 0xF7]);
        const bytes = collectDataBytes(data, 1, 4);
        assert.deepEqual(bytes, [0x01, 0x02, 0x03, 0x04]);
    });

    it('skips status bytes', () => {
        const data = new Uint8Array([0x00, 0x4D, 0x80, 0x01, 0x80, 0x02, 0x03, 0x04, 0xF7]);
        const bytes = collectDataBytes(data, 1, 4);
        assert.deepEqual(bytes, [0x01, 0x02, 0x03, 0x04]);
    });

    it('returns partial if packet ends early', () => {
        const data = new Uint8Array([0x00, 0x4D, 0x01, 0x02, 0xF7]);
        const bytes = collectDataBytes(data, 1, 4);
        assert.deepEqual(bytes, [0x01, 0x02]);
    });
});

describe('extractDataBytes', () => {
    it('extracts all data bytes until F7', () => {
        const data = new Uint8Array([0xF0, 0x01, 0x02, 0x80, 0x03, 0xF7]);
        const bytes = extractDataBytes(data, 1);
        assert.deepEqual(bytes, [0x01, 0x02, 0x03]); // skips 0x80, stops at F7
    });

    it('returns empty for no data bytes', () => {
        const data = new Uint8Array([0xF0, 0x80, 0xF7]);
        assert.deepEqual(extractDataBytes(data, 1), []);
    });
});

describe('loadFileArgs', () => {
    it('encodes folder and filename with null terminators', () => {
        const expected = [
            ...[...'recordings'].map(c => c.charCodeAt(0)), 0x00,
            ...[...'a.wav'].map(c => c.charCodeAt(0)), 0x00
        ];
        assert.deepEqual(loadFileArgs('recordings', 'a.wav'), expected);
    });

    it('produces only 7-bit-safe bytes for ASCII names', () => {
        const args = loadFileArgs('library', '2026-02-05_174950_000.wav');
        assert.ok(args.every(b => b < 0x80));
    });

    it('preserves UTF-8 and exact normalization', () => {
        const name = 'Пример 🎙.wav';
        const raw = loadFileArgs('library/日本語', name);
        assert.equal(new TextDecoder().decode(Uint8Array.from(raw)), 'library/日本語\0' + name + '\0');
        assert.notDeepEqual(loadFileArgs('library', 'café'), loadFileArgs('library', 'cafe\u0301'));
    });

    it('rejects invalid boundaries and overlong fields', () => {
        for (const name of ['a\0b', 'a/b', '\ud800', 'я'.repeat(64)]) {
            assert.throws(() => loadFileArgs('library', name));
        }
    });
});

describe('isSysexHeader', () => {
    it('matches TE SysEx header', () => {
        const data = new Uint8Array([SYSEX.START, SYSEX.MFG_1, SYSEX.MFG_2, SYSEX.MFG_3]);
        assert.equal(isSysexHeader(data, 0), true);
    });

    it('rejects wrong manufacturer', () => {
        const data = new Uint8Array([SYSEX.START, 0x01, 0x02, 0x03]);
        assert.equal(isSysexHeader(data, 0), false);
    });
});
