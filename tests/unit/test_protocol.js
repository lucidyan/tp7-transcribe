// Unit tests for js/lib/protocol.js — Packet parsing
// =====================================================

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parsePacket } from '../../js/lib/protocol.js';
import { CMD, PKT, TE_CMD, SYSEX, TRACK_EVT } from '../../js/lib/constants.js';
import { midi7bitPack, encodeInlineMsbLE32, wrapMidiMessage } from '../../js/lib/midi.js';

// --- Helpers: build BLE MIDI packets matching the mock format ---

function uint32ToLE(val) {
    return [val & 0xFF, (val >> 8) & 0xFF, (val >> 16) & 0xFF, (val >> 24) & 0xFF];
}

let _rid = 0;
function nextRid() {
    _rid = (_rid + 1) & 0x3FFF;
    return _rid;
}

/** Build product-specific SysEx command */
function buildCmd(cmdByte, rid, args = []) {
    const msg = new Uint8Array(SYSEX.CMD_HEADER_SIZE + args.length + 1);
    msg[0] = SYSEX.START;
    msg[1] = SYSEX.MFG_1;
    msg[2] = SYSEX.MFG_2;
    msg[3] = SYSEX.MFG_3;
    msg[4] = SYSEX.DEVICE;
    msg[5] = SYSEX.PROTO_1;
    msg[6] = SYSEX.PROTO_2;
    msg[7] = rid & SYSEX.MAX_7BIT;
    msg[8] = TE_CMD.PRODUCT_SPECIFIC;
    msg[9] = (rid >> 7) & SYSEX.MAX_7BIT;
    msg[10] = cmdByte;
    for (let i = 0; i < args.length; i++) msg[SYSEX.CMD_HEADER_SIZE + i] = args[i];
    msg[msg.length - 1] = SYSEX.END;
    return msg;
}

/** Build product-specific SysEx with MSB indicator */
function buildCmdWithMsb(cmdByte, rid, msb, args = []) {
    const msg = new Uint8Array(SYSEX.CMD_HEADER_SIZE + args.length + 1);
    msg[0] = SYSEX.START;
    msg[1] = SYSEX.MFG_1;
    msg[2] = SYSEX.MFG_2;
    msg[3] = SYSEX.MFG_3;
    msg[4] = SYSEX.DEVICE;
    msg[5] = SYSEX.PROTO_1;
    msg[6] = SYSEX.PROTO_2;
    msg[7] = rid & SYSEX.MAX_7BIT;
    msg[8] = TE_CMD.PRODUCT_SPECIFIC;
    msg[9] = msb & SYSEX.MAX_7BIT;
    msg[10] = cmdByte;
    for (let i = 0; i < args.length; i++) msg[SYSEX.CMD_HEADER_SIZE + i] = args[i];
    msg[msg.length - 1] = SYSEX.END;
    return msg;
}

/** Wrap SysEx in BLE MIDI packet frame */
function frameMidi(sysex) {
    const ts = 0;
    const packet = new Uint8Array(1 + 2 + (sysex.length - 1) + 1 + 1);
    let idx = 0;
    packet[idx++] = PKT.MIDI;
    packet[idx++] = ((ts >> 7) & 0x3F) | 0x80;
    packet[idx++] = (ts & 0x7F) | 0x80;
    for (let i = 0; i < sysex.length - 1; i++) packet[idx++] = sysex[i];
    packet[idx++] = (ts & 0x7E) | 0x80;
    packet[idx++] = sysex[sysex.length - 1];
    return packet;
}

/** Build TRACK_EVENT BLE MIDI packet */
function buildTrackEventPacket(folder, filename, sampleRate, numFrames, numTracks, date) {
    sampleRate = sampleRate || 48000;
    numFrames = numFrames || 480000;
    numTracks = numTracks || 1;
    date = date || new Date(2026, 1, 5, 17, 49, 50);

    const unpacked = [CMD.TRACK_EVENT];
    unpacked.push(...uint32ToLE(sampleRate));
    unpacked.push(...uint32ToLE(numFrames));
    unpacked.push(numTracks);
    unpacked.push(date.getFullYear() - TRACK_EVT.FAT_YEAR_OFFSET);
    unpacked.push(date.getMonth());
    unpacked.push(date.getDate());
    unpacked.push(date.getHours());
    unpacked.push(date.getMinutes());
    unpacked.push(date.getSeconds());
    const enc = new TextEncoder();
    unpacked.push(...enc.encode(folder), 0x00, ...enc.encode(filename), 0x00);

    const packed = midi7bitPack(unpacked);
    const rid = nextRid();
    const headerLen = 9;
    const sysex = new Uint8Array(headerLen + packed.length + 1);
    sysex[0] = SYSEX.START;
    sysex[1] = SYSEX.MFG_1;
    sysex[2] = SYSEX.MFG_2;
    sysex[3] = SYSEX.MFG_3;
    sysex[4] = SYSEX.DEVICE;
    sysex[5] = SYSEX.PROTO_1;
    sysex[6] = SYSEX.PROTO_2;
    sysex[7] = rid & SYSEX.MAX_7BIT;
    sysex[8] = TE_CMD.PRODUCT_SPECIFIC;
    for (let i = 0; i < packed.length; i++) sysex[headerLen + i] = packed[i];
    sysex[sysex.length - 1] = SYSEX.END;

    return frameMidi(sysex);
}

/** Build GREETING SysEx response */
function buildGreetingPacket(infoStr) {
    const rid = nextRid();
    const enc = new TextEncoder();
    const infoBytes = enc.encode(infoStr);
    const sysex = new Uint8Array([0xf0, 0, 0x20, 0x76, 0x19, 0x40,
        0x20 | (rid >> 7 & 31), rid & 127, TE_CMD.GREETING, 0, ...midi7bitPack(infoBytes), 0xf7]);
    return frameMidi(sysex);
}

// --- Tests ---

describe('parsePacket — DATA_FIRST/DATA_CONT', () => {
    it('parses DATA_FIRST packet', () => {
        const data = new Uint8Array([PKT.DATA_FIRST, 0x01, 0x02, 0x03]);
        const evt = parsePacket(data);
        assert.equal(evt.type, 'data_first');
        assert.deepEqual(Array.from(evt.payload), [0x01, 0x02, 0x03]);
    });

    it('parses DATA_CONT packet', () => {
        const data = new Uint8Array([PKT.DATA_CONT, 0xAA, 0xBB]);
        const evt = parsePacket(data);
        assert.equal(evt.type, 'data_cont');
        assert.deepEqual(Array.from(evt.payload), [0xAA, 0xBB]);
    });

    it('returns null for unknown packet type', () => {
        const data = new Uint8Array([0xFF, 0x00]);
        assert.equal(parsePacket(data), null);
    });
});

describe('parsePacket — PLAYBACK_STATE', () => {
    it('parses playing=true', () => {
        const sysex = buildCmd(CMD.PLAYBACK_STATE, nextRid(), [0x01]);
        const packet = frameMidi(sysex);
        const evt = parsePacket(packet);
        assert.equal(evt.type, 'playback_state');
        assert.equal(evt.playing, true);
    });

    it('parses playing=false', () => {
        const sysex = buildCmd(CMD.PLAYBACK_STATE, nextRid(), [0x00]);
        const packet = frameMidi(sysex);
        const evt = parsePacket(packet);
        assert.equal(evt.type, 'playback_state');
        assert.equal(evt.playing, false);
    });
});

describe('parsePacket — SESSION_ACTIVE', () => {
    it('parses active=true', () => {
        const sysex = buildCmd(CMD.SESSION_ACTIVE, nextRid(), [0x01]);
        const packet = frameMidi(sysex);
        const evt = parsePacket(packet);
        assert.equal(evt.type, 'session_active');
        assert.equal(evt.active, true);
    });

    it('parses active=false', () => {
        const sysex = buildCmd(CMD.SESSION_ACTIVE, nextRid(), [0x00]);
        const packet = frameMidi(sysex);
        const evt = parsePacket(packet);
        assert.equal(evt.type, 'session_active');
        assert.equal(evt.active, false);
    });
});

describe('parsePacket — RECORDING_STATE', () => {
    it('parses recording=true', () => {
        const sysex = buildCmd(CMD.RECORDING_STATE, nextRid(), [0x01]);
        const packet = frameMidi(sysex);
        const evt = parsePacket(packet);
        assert.equal(evt.type, 'recording_state');
        assert.equal(evt.recording, true);
    });

    it('parses recording=false', () => {
        const sysex = buildCmd(CMD.RECORDING_STATE, nextRid(), [0x00]);
        const packet = frameMidi(sysex);
        const evt = parsePacket(packet);
        assert.equal(evt.type, 'recording_state');
        assert.equal(evt.recording, false);
    });
});

describe('parsePacket — AUDIO_COMPLETE', () => {
    it('parses audio complete', () => {
        const sysex = buildCmd(CMD.AUDIO_COMPLETE, nextRid());
        const packet = frameMidi(sysex);
        const evt = parsePacket(packet);
        assert.equal(evt.type, 'audio_complete');
    });
});

describe('parsePacket — POSITION_EVENT', () => {
    it('parses position 0ms', () => {
        const { msb, args } = encodeInlineMsbLE32(0);
        const sysex = buildCmdWithMsb(CMD.POSITION_EVENT, nextRid(), msb, args);
        const packet = frameMidi(sysex);
        const evt = parsePacket(packet);
        assert.equal(evt.type, 'position');
        assert.equal(evt.ms, 0);
        assert.equal(evt.seconds, 0);
    });

    it('parses position 5230ms', () => {
        const { msb, args } = encodeInlineMsbLE32(5230);
        const sysex = buildCmdWithMsb(CMD.POSITION_EVENT, nextRid(), msb, args);
        const packet = frameMidi(sysex);
        const evt = parsePacket(packet);
        assert.equal(evt.type, 'position');
        assert.equal(evt.ms, 5230);
        assert.ok(Math.abs(evt.seconds - 5.23) < 0.001);
    });

    it('parses position with high-bit bytes (300000ms)', () => {
        const { msb, args } = encodeInlineMsbLE32(300000);
        const sysex = buildCmdWithMsb(CMD.POSITION_EVENT, nextRid(), msb, args);
        const packet = frameMidi(sysex);
        const evt = parsePacket(packet);
        assert.equal(evt.type, 'position');
        assert.equal(evt.ms, 300000);
    });
});

describe('parsePacket — TRACK_EVENT', () => {
    it('parses track event with correct metadata', () => {
        const date = new Date(2026, 1, 5, 17, 49, 50);
        const packet = buildTrackEventPacket('recordings', '2026-02-05_174950_000.wav', 48000, 480000, 1, date);
        const evt = parsePacket(packet);

        assert.equal(evt.type, 'track_event');
        assert.equal(evt.sampleRate, 48000);
        assert.equal(evt.numFrames, 480000);
        assert.equal(evt.numTracks, 1);
        assert.equal(evt.duration, 10);
        assert.equal(evt.folder, 'recordings');
        assert.equal(evt.filename, '2026-02-05_174950_000.wav');
    });

    it('parses library folder correctly', () => {
        const packet = buildTrackEventPacket('library', 'sample.wav', 44100, 441000, 2);
        const evt = parsePacket(packet);
        assert.equal(evt.type, 'track_event');
        assert.equal(evt.folder, 'library');
        assert.equal(evt.filename, 'sample.wav');
        assert.equal(evt.sampleRate, 44100);
        assert.equal(evt.numTracks, 2);
    });

    it('calculates duration from frames/sample rate', () => {
        const packet = buildTrackEventPacket('recordings', 'test.wav', 16000, 160000, 1);
        const evt = parsePacket(packet);
        assert.equal(evt.duration, 10);
    });

    it('returns pathBytes for file transfer', () => {
        const packet = buildTrackEventPacket('recordings', 'test.wav');
        const evt = parsePacket(packet);
        assert.ok(evt.pathBytes.length > 0, 'should have pathBytes');
    });
});

describe('parsePacket — GREETING', () => {
    it('parses greeting with device info', () => {
        const infoStr = 'product:TP-7;sw_version:1.1.11;os_version:1.1.11;mode:record;sku:TP-7';
        const packet = buildGreetingPacket(infoStr);
        const evt = parsePacket(packet);

        assert.equal(evt.type, 'greeting');
        assert.equal(evt.info.product, 'TP-7');
        assert.equal(evt.info.sw_version, '1.1.11');
        assert.equal(evt.info.mode, 'record');
    });

    it('parses greeting with minimal info', () => {
        const packet = buildGreetingPacket('product:TP-7');
        const evt = parsePacket(packet);
        assert.equal(evt.type, 'greeting');
        assert.equal(evt.info.product, 'TP-7');
    });
});

describe('parsePacket — malformed packets', () => {
    it('returns null for empty MIDI packet', () => {
        const data = new Uint8Array([PKT.MIDI, 0x80, 0x80, 0xF7]);
        const evt = parsePacket(data);
        assert.equal(evt, null);
    });

    it('returns null for too-short packet', () => {
        const data = new Uint8Array([PKT.MIDI]);
        const evt = parsePacket(data);
        assert.equal(evt, null);
    });

    it('does not crash on random bytes', () => {
        const data = new Uint8Array(50);
        for (let i = 0; i < data.length; i++) data[i] = Math.floor(Math.random() * 256);
        data[0] = PKT.MIDI; // at least make it a MIDI packet type
        // Should not throw
        parsePacket(data);
    });
});

describe('wrapMidiMessage — USB MIDI adapter', () => {
    it('wrapped raw SysEx parses the same as a BLE-framed packet', () => {
        const sysex = buildCmd(CMD.PLAYBACK_STATE, nextRid(), [0x01]);
        const fromUsb = parsePacket(wrapMidiMessage(sysex));
        const fromBle = parsePacket(frameMidi(sysex));
        assert.deepEqual(fromUsb, fromBle);
        assert.equal(fromUsb.type, 'playback_state');
        assert.equal(fromUsb.playing, true);
    });

    it('greeting response survives the USB wrap', () => {
        const sysex = new Uint8Array([0xf0, 0, 0x20, 0x76, 0x19, 0x40, 0x20, 0,
            TE_CMD.GREETING, 0, ...midi7bitPack(new TextEncoder().encode('product:TP-7')), 0xf7]);
        const evt = parsePacket(wrapMidiMessage(sysex));
        assert.equal(evt.type, 'greeting');
        assert.equal(evt.info.product, 'TP-7');
    });

    it('parses an AUDIO_DATA (0x47) SysEx into a self-contained audio_block', () => {
        // Over USB the device wraps each audio chunk as AUDIO_DATA with the ADPCM
        // bytes group-packed (same Format-1 packing as TRACK_EVENT, command-first).
        // The payload is a 4-byte sample offset followed by one independent ADPCM block.
        const raw = [CMD.AUDIO_DATA, 10, 20, 200, 30, 0x80];
        const packed = midi7bitPack(raw);
        const sysex = new Uint8Array([
            SYSEX.START, SYSEX.MFG_1, SYSEX.MFG_2, SYSEX.MFG_3, SYSEX.DEVICE,
            SYSEX.PROTO_1, SYSEX.PROTO_2, 0x00, TE_CMD.PRODUCT_SPECIFIC, ...packed, SYSEX.END
        ]);
        const evt = parsePacket(wrapMidiMessage(sysex));
        assert.equal(evt.type, 'audio_block');
        assert.deepEqual([...evt.payload], [10, 20, 200, 30, 0x80]);
    });
});

describe('firmware reply envelopes', () => {
    for (const wrap of [wrapMidiMessage, frameMidi]) {
        it('parses the fixed session reply from the firmware encoder and a status-only refusal', () => {
            const accepted = [0xf0,0,0x20,0x76,0x19,0x40,0x20,2,0x7f,0,0,0x42,1,0xf7];
            const refused = [0xf0,0,0x20,0x76,0x19,0x40,0x21,2,0x7f,1,0xf7];
            assert.deepEqual(parsePacket(wrap(accepted)), {
                type: 'session_active', active: true, reply: true, rid: 2, outer: 127, status: 0
            });
            assert.deepEqual(parsePacket(wrap(refused)), {
                type: 'ack', reply: true, rid: 130, outer: 127, status: 1
            });
        });
    }
    it('keeps an untagged recorder event separate from replies', () => {
        const event = [0xf0,0,0x20,0x76,0x19,0x40,0x40,0,0x7f,0,0x4e,1,0xf7];
        assert.deepEqual(parsePacket(wrapMidiMessage(event)), {
            type: 'playback_state', playing: true, reply: false, rid: null, outer: 127, status: null
        });
    });
});
