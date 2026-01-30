// MIDI Encoding/Decoding Utilities
// =================================

import { MIDI, SYSEX, BLE_TS, PKT } from './constants.js';

// MIDI 7-bit unpacking (standard SysEx encoding)
// Every 8 bytes: [MSB indicator] + [7 data bytes]
// MSB bit N indicates data byte N needs high bit restored
export function midi7bitUnpack(packed) {
    const unpacked = [];
    let i = 0;
    while (i < packed.length) {
        const msb = packed[i++];
        for (let bitPos = 0; bitPos < 7 && i < packed.length; bitPos++) {
            let dataByte = packed[i++];
            if (msb & (1 << bitPos)) {
                dataByte |= MIDI.HIGH_BIT;
            }
            unpacked.push(dataByte);
        }
    }
    return unpacked;
}

// Pack bytes using MIDI 7-bit encoding (for sending)
// Every 7 bytes of input becomes 8 bytes: [MSB] + [7 data bytes with bit 7 stripped]
export function midi7bitPack(bytes) {
    const result = [];
    for (let i = 0; i < bytes.length; i += 7) {
        let msb = 0;
        const chunk = [];
        for (let j = 0; j < 7 && (i + j) < bytes.length; j++) {
            const b = bytes[i + j];
            if (b & MIDI.HIGH_BIT) {
                msb |= (1 << j);
            }
            chunk.push(b & MIDI.DATA_MASK);
        }
        result.push(msb, ...chunk);
    }
    return result;
}

// Read little-endian uint32 from byte array
export function readUint32LE(bytes, offset) {
    return (bytes[offset] |
            (bytes[offset + 1] << 8) |
            (bytes[offset + 2] << 16) |
            (bytes[offset + 3] << 24)) >>> 0;
}

// Convert uint32 to LE bytes
export function uint32ToLE(val) {
    return [val & MIDI.BYTE_MASK, (val >> 8) & MIDI.BYTE_MASK, (val >> 16) & MIDI.BYTE_MASK, (val >> 24) & MIDI.BYTE_MASK];
}

// Encode value as 7-bit LE (each byte uses only 7 bits, no MSB indicator byte)
// Used for SET_POSITION where position is in ticks (500 ticks = 1 second)
export function encode7bitLE(val) {
    return [
        val & MIDI.DATA_MASK,
        (val >> 7) & MIDI.DATA_MASK,
        (val >> 14) & MIDI.DATA_MASK,
        (val >> 21) & MIDI.DATA_MASK
    ];
}

// BLE MIDI framing - wraps SysEx in BLE MIDI packet
export function frame(sysex) {
    const ts = Date.now() & BLE_TS.MASK_13BIT;
    const packet = new Uint8Array(1 + 2 + (sysex.length - 1) + 1 + 1);
    let idx = 0;
    packet[idx++] = PKT.MIDI;
    packet[idx++] = ((ts >> 7) & BLE_TS.MASK_6BIT) | MIDI.HIGH_BIT;
    packet[idx++] = (ts & MIDI.DATA_MASK) | MIDI.HIGH_BIT;
    for (let i = 0; i < sysex.length - 1; i++) {
        packet[idx++] = sysex[i];
    }
    packet[idx++] = (ts & BLE_TS.MASK_7BIT_EVEN) | MIDI.HIGH_BIT;
    packet[idx++] = sysex[sysex.length - 1];
    return packet;
}

// Build TP-7 command SysEx message
export function cmd(cmdByte, rid, args = []) {
    const msg = new Uint8Array(11 + args.length + 1);
    msg[0] = SYSEX.START;
    msg[1] = SYSEX.MFG_1;
    msg[2] = SYSEX.MFG_2;
    msg[3] = SYSEX.MFG_3;
    msg[4] = SYSEX.DEVICE;
    msg[5] = SYSEX.PROTO_1;
    msg[6] = SYSEX.PROTO_2;
    msg[7] = rid & SYSEX.MAX_7BIT;
    msg[8] = SYSEX.MAX_7BIT;
    msg[9] = (rid >> 7) & SYSEX.MAX_7BIT;
    msg[10] = cmdByte;
    for (let i = 0; i < args.length; i++) {
        msg[11 + i] = args[i];
    }
    msg[msg.length - 1] = SYSEX.END;
    return msg;
}
