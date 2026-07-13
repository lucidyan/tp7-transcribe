// MIDI Encoding/Decoding Utilities
// =================================

import { MIDI, SYSEX, BLE_TS, BLE_MIDI, PKT, TE_CMD } from './constants.js';

/**
 * Unpack MIDI 7-bit encoded data (standard SysEx encoding)
 * Every 8 bytes: [MSB indicator] + [7 data bytes]
 * MSB bit N indicates data byte N needs high bit restored
 * @param {number[]} packed - Packed bytes from SysEx
 * @returns {number[]} Unpacked bytes with high bits restored
 */
export function midi7bitUnpack(packed) {
    const unpacked = [];
    let i = 0;
    while (i < packed.length) {
        const msb = packed[i++];
        for (let bitPos = 0; bitPos < MIDI.GROUP_SIZE && i < packed.length; bitPos++) {
            let dataByte = packed[i++];
            if (msb & (1 << bitPos)) {
                dataByte |= MIDI.HIGH_BIT;
            }
            unpacked.push(dataByte);
        }
    }
    return unpacked;
}

/**
 * Pack bytes using MIDI 7-bit encoding (for sending)
 * Every 7 bytes of input becomes 8 bytes: [MSB] + [7 data bytes with bit 7 stripped]
 * @param {number[]} bytes - Raw bytes to pack
 * @returns {number[]} Packed bytes for SysEx transmission
 */
export function midi7bitPack(bytes) {
    const result = [];
    for (let i = 0; i < bytes.length; i += MIDI.GROUP_SIZE) {
        let msb = 0;
        const chunk = [];
        for (let j = 0; j < MIDI.GROUP_SIZE && (i + j) < bytes.length; j++) {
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

/**
 * Read little-endian uint32 from byte array
 * @param {number[]} bytes - Byte array
 * @param {number} offset - Start offset
 * @returns {number} Unsigned 32-bit integer
 */
export function readUint32LE(bytes, offset) {
    return (bytes[offset] |
            (bytes[offset + 1] << 8) |
            (bytes[offset + 2] << 16) |
            (bytes[offset + 3] << 24)) >>> 0;
}

/**
 * Convert uint32 to little-endian bytes
 * @param {number} val - Value to convert
 * @returns {number[]} 4 bytes in LE order
 */
export function uint32ToLE(val) {
    return [val & MIDI.BYTE_MASK, (val >> 8) & MIDI.BYTE_MASK, (val >> 16) & MIDI.BYTE_MASK, (val >> 24) & MIDI.BYTE_MASK];
}

/**
 * Encode value as 7-bit LE (each byte uses only 7 bits, no MSB indicator)
 * Used for SET_POSITION where position is in ticks (500 ticks = 1 second)
 * @param {number} val - Value to encode
 * @returns {number[]} 4 bytes with 7-bit encoding
 */
export function encode7bitLE(val) {
    return [
        val & MIDI.DATA_MASK,
        (val >> 7) & MIDI.DATA_MASK,
        (val >> 14) & MIDI.DATA_MASK,
        (val >> 21) & MIDI.DATA_MASK
    ];
}

// --- Parsing helpers for incoming MIDI data ---

/**
 * Check if byte at position is a product-specific command (0x7F wrapper at i-2)
 * @param {Uint8Array} data - Raw BLE packet
 * @param {number} i - Index of the command byte
 * @returns {boolean}
 */
export function isProductCmd(data, i) {
    return i >= BLE_MIDI.MIN_PRODUCT_CMD_IDX && data[i - 2] === TE_CMD.PRODUCT_SPECIFIC;
}

/**
 * Check if a byte is valid MIDI data (bit 7 clear, < 0x80)
 * @param {number} b
 * @returns {boolean}
 */
export function isDataByte(b) {
    return b < MIDI.HIGH_BIT;
}

/**
 * Read the first valid data byte after a command byte
 * Used for simple status responses (PLAYBACK_STATE, SESSION_ACTIVE, etc.)
 * @param {Uint8Array} data - Raw packet
 * @param {number} afterIdx - Index to start searching after
 * @returns {number|null} First data byte value, or null if not found
 */
export function readFirstDataByte(data, afterIdx) {
    for (let j = afterIdx + 1; j < data.length && data[j] !== SYSEX.END; j++) {
        if (isDataByte(data[j])) return data[j];
    }
    return null;
}

/**
 * Collect N valid data bytes after a position in the packet
 * @param {Uint8Array} data - Raw packet
 * @param {number} afterIdx - Index to start searching after
 * @param {number} count - Number of bytes to collect
 * @returns {number[]} Collected bytes (may be shorter if packet ends)
 */
export function collectDataBytes(data, afterIdx, count) {
    const bytes = [];
    for (let j = afterIdx + 1; j < data.length && data[j] !== SYSEX.END; j++) {
        if (isDataByte(data[j])) {
            bytes.push(data[j]);
            if (bytes.length >= count) break;
        }
    }
    return bytes;
}

/**
 * Decode inline MSB-encoded LE32 milliseconds (Format 2)
 * Used for POSITION_EVENT and SET_POSITION
 * @param {number} msb - MSB indicator byte
 * @param {number[]} bytes - 4 data bytes (with high bits stripped)
 * @returns {number} Decoded milliseconds
 */
export function decodeInlineMsbLE32(msb, bytes) {
    // MSB bits start at bit 1 (bit 0 reserved): byte N uses bit (N + 1)
    let value = 0;
    for (let i = 0; i < 4; i++) {
        const restored = bytes[i] | ((msb & (1 << (i + 1))) ? MIDI.HIGH_BIT : 0);
        value |= (restored << (i * 8));
    }
    return value;
}

/**
 * Encode milliseconds as inline MSB-encoded LE32 (Format 2)
 * Returns { msb, args } ready for cmdWithMsb()
 * @param {number} ms - Milliseconds to encode
 * @returns {{ msb: number, args: number[] }}
 */
export function encodeInlineMsbLE32(ms) {
    // MSB bits start at bit 1 (bit 0 reserved): byte N uses bit (N + 1)
    let msb = 0;
    const args = [];
    for (let i = 0; i < 4; i++) {
        const b = (ms >> (i * 8)) & MIDI.BYTE_MASK;
        if (b & MIDI.HIGH_BIT) msb |= (1 << (i + 1));
        args.push(b & MIDI.DATA_MASK);
    }
    return { msb, args };
}

/**
 * Extract all valid data bytes from a range, skipping status/SysEx bytes
 * @param {Uint8Array} data - Raw packet
 * @param {number} fromIdx - Start index (inclusive)
 * @param {boolean} [excludeSysexEnd=true] - Also exclude 0xF7
 * @returns {number[]} Filtered data bytes
 */
export function extractDataBytes(data, fromIdx, excludeSysexEnd = true) {
    const result = [];
    for (let j = fromIdx; j < data.length; j++) {
        if (excludeSysexEnd && data[j] === SYSEX.END) break;
        if (isDataByte(data[j])) result.push(data[j]);
    }
    return result;
}

/**
 * Check if data matches the SysEx manufacturer header at given offset
 * @param {Uint8Array} data
 * @param {number} i - Offset to check
 * @returns {boolean}
 */
export function isSysexHeader(data, i) {
    return data[i] === SYSEX.START &&
           data[i + 1] === SYSEX.MFG_1 &&
           data[i + 2] === SYSEX.MFG_2 &&
           data[i + 3] === SYSEX.MFG_3;
}

// --- Request ID ---

/** Request ID counter (14-bit, wraps at 0x3FFF) */
let _rid = 0;

/**
 * Get next request ID for SysEx commands
 * @returns {number} 14-bit request ID
 */
export function nextRid() {
    _rid = (_rid + 1) & 0x3FFF;
    return _rid;
}

/**
 * Build REQUEST_AUDIO argument bytes
 * @param {number} track - Track number (0-5)
 * @param {number} [startSample=0] - First sample (LE32, 7-bit safe)
 * @param {number[]} [endSample] - Last sample as 4 bytes (default: all samples)
 * @returns {number[]} 9-byte argument array
 */
export function requestAudioArgs(track, startSample = 0, endSample) {
    const start = [
        startSample & MIDI.DATA_MASK,
        (startSample >> 7) & MIDI.DATA_MASK,
        (startSample >> 14) & MIDI.DATA_MASK,
        (startSample >> 21) & MIDI.DATA_MASK
    ];
    const end = endSample || [SYSEX.MAX_7BIT, SYSEX.MAX_7BIT, SYSEX.MAX_7BIT, SYSEX.MAX_7BIT];
    return [track, ...start, ...end];
}

/**
 * Build file transfer path argument (null-prefix + path bytes)
 * @param {number[]} pathBytes - File path bytes from TRACK_EVENT
 * @returns {number[]} Path argument with null separator prefix
 */
export function fileTransferPath(pathBytes) {
    return [0x00, ...pathBytes];
}

/**
 * Build LOAD_FILE argument bytes from folder and filename strings
 * @param {string} folder - Folder name (e.g. "recordings", "library")
 * @param {string} filename - File name (e.g. "2026-02-05_174950_000.wav")
 * @returns {number[]} Null-terminated folder + filename bytes
 * @throws {Error} If the name encodes to bytes >= 0x80 (illegal inside SysEx)
 */
export function loadFileArgs(folder, filename) {
    const enc = new TextEncoder();
    const args = [...enc.encode(folder), 0x00, ...enc.encode(filename), 0x00];
    if (args.some(b => b & MIDI.HIGH_BIT)) {
        throw new Error(`File name "${folder}/${filename}" is not 7-bit ASCII and cannot be sent over MIDI SysEx`);
    }
    return args;
}

/**
 * Wrap SysEx message in BLE MIDI packet frame
 * @param {Uint8Array} sysex - SysEx message to wrap
 * @returns {Uint8Array} BLE MIDI packet
 */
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

/**
 * Wrap a raw USB-MIDI SysEx message so parsePacket() can read it unchanged.
 * Web MIDI delivers SysEx as a clean [F0 ... F7] with no BLE-MIDI framing, but
 * parsePacket() expects a packet whose [0] is the PKT type and whose body starts
 * at BLE_MIDI.HEADER_SIZE. We prepend [PKT.MIDI, 0x80, 0x80] — the two 0x80s are
 * synthetic timestamp bytes the parser's scan skips (they sit before HEADER_SIZE
 * and are status bytes anyway).
 * @param {Uint8Array|number[]} midi - Raw MIDI message from a Web MIDI input
 * @returns {Uint8Array} Packet shaped like a BLE MIDI notification
 */
export function wrapMidiMessage(midi) {
    const wrapped = new Uint8Array(BLE_MIDI.HEADER_SIZE + midi.length);
    wrapped[0] = PKT.MIDI;
    wrapped[1] = MIDI.HIGH_BIT;
    wrapped[2] = MIDI.HIGH_BIT;
    wrapped.set(midi, BLE_MIDI.HEADER_SIZE);
    return wrapped;
}

/**
 * Build TP-7 product-specific command SysEx message
 * Uses TE_COMMAND_PRODUCT_SPECIFIC (0x7F) wrapper
 * @param {number} cmdByte - Command byte from CMD enum
 * @param {number} rid - Request ID
 * @param {number[]} [args=[]] - Optional command arguments
 * @returns {Uint8Array} Complete SysEx message
 */
export function cmd(cmdByte, rid, args = []) {
    const msg = new Uint8Array(SYSEX.CMD_HEADER_SIZE + args.length + 1);
    msg[0] = SYSEX.START;
    msg[1] = SYSEX.MFG_1;
    msg[2] = SYSEX.MFG_2;
    msg[3] = SYSEX.MFG_3;
    msg[4] = SYSEX.DEVICE;
    msg[5] = SYSEX.PROTO_1;
    msg[6] = SYSEX.PROTO_2;
    msg[7] = rid & SYSEX.MAX_7BIT;
    msg[8] = TE_CMD.PRODUCT_SPECIFIC;  // 0x7F - product specific wrapper
    msg[9] = (rid >> 7) & SYSEX.MAX_7BIT;
    msg[10] = cmdByte;
    for (let i = 0; i < args.length; i++) {
        msg[SYSEX.CMD_HEADER_SIZE + i] = args[i];
    }
    msg[msg.length - 1] = SYSEX.END;
    return msg;
}

/**
 * Build TP-7 SysEx command with MSB indicator for 7-bit encoding
 * Used for commands with args that may have bytes >= 128
 * @param {number} cmdByte - Command byte
 * @param {number} rid - Request ID
 * @param {number} msb - MSB indicator byte (bit1=arg0, bit2=arg1, etc)
 * @param {Array} args - Command arguments (with MSB already stripped)
 * @returns {Uint8Array} Complete SysEx message
 */
export function cmdWithMsb(cmdByte, rid, msb, args = []) {
    const msg = new Uint8Array(SYSEX.CMD_HEADER_SIZE + args.length + 1);
    msg[0] = SYSEX.START;
    msg[1] = SYSEX.MFG_1;
    msg[2] = SYSEX.MFG_2;
    msg[3] = SYSEX.MFG_3;
    msg[4] = SYSEX.DEVICE;
    msg[5] = SYSEX.PROTO_1;
    msg[6] = SYSEX.PROTO_2;
    msg[7] = rid & SYSEX.MAX_7BIT;
    msg[8] = TE_CMD.PRODUCT_SPECIFIC;  // 0x7F - product specific wrapper
    msg[9] = msb & SYSEX.MAX_7BIT;     // MSB indicator byte
    msg[10] = cmdByte;
    for (let i = 0; i < args.length; i++) {
        msg[SYSEX.CMD_HEADER_SIZE + i] = args[i];
    }
    msg[msg.length - 1] = SYSEX.END;
    return msg;
}

/**
 * Build TP-7 GREETING SysEx message
 * This is a top-level TE command (not product-specific)
 * Used as keepalive ping to maintain session
 * @param {number} rid - Request ID
 * @returns {Uint8Array} Complete SysEx message
 */
export function greeting(rid) {
    return new Uint8Array([
        SYSEX.START,
        SYSEX.MFG_1,
        SYSEX.MFG_2,
        SYSEX.MFG_3,
        SYSEX.DEVICE,
        SYSEX.PROTO_1,
        SYSEX.PROTO_2,
        rid & SYSEX.MAX_7BIT,
        TE_CMD.GREETING,  // 0x01 - direct greeting (not 0x7F wrapped)
        (rid >> 7) & SYSEX.MAX_7BIT,
        SYSEX.END
    ]);
}
