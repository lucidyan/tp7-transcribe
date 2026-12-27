// TP-7 Packet Parser — Pure protocol logic, zero DOM dependencies
// ================================================================

import { CMD, PKT, TE_CMD, SYSEX, BLE_MIDI, TRACK_EVT } from './constants.js';
import {
    midi7bitUnpack, readUint32LE, extractDataBytes, isSysexHeader
} from './midi.js';

/**
 * Parse a raw BLE notification into a structured event.
 * Returns null if the packet doesn't contain a recognized event.
 *
 * @param {Uint8Array} data - Raw BLE notification bytes
 * @returns {{ type: string }|null}
 */
export function parsePacket(data) {
    const pktType = data[0];
    const payload = data.slice(1);

    if (pktType === PKT.DATA_FIRST) {
        return { type: 'data_first', payload };
    }
    if (pktType === PKT.DATA_CONT || pktType === PKT.DATA_LAST) {
        return { type: 'data_cont', payload };
    }
    if (pktType === PKT.MIDI) {
        return parseMidiPacket(data);
    }
    return null;
}

/**
 * Decode a complete, terminated UTF-8 path.
 * @param {number[]} bytes
 * @returns {string[]|null}
 */
function decodePath(bytes) {
    if (bytes.at(-1) !== 0) return null;
    try {
        const parts = new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(bytes))
            .slice(0, -1).split('\0');
        return parts.length >= 2 && parts.every(p => p && !/[\x00-\x1f\x7f]/u.test(p)) ? parts : null;
    } catch { return null; }
}

function parseMidiPacket(data) {
    const base = BLE_MIDI.HEADER_SIZE;
    if (!isSysexHeader(data, base) || data[base + 4] !== SYSEX.DEVICE ||
        data[base + 5] !== SYSEX.PROTO_1 || data.at(-1) !== SYSEX.END) return null;
    const flags = data[base + 6];
    const reply = (flags & 0x40) === 0;
    const rid = flags & 0x20 ? ((flags & 31) << 7) | data[base + 7] : null;
    const outer = data[base + 8];
    const start = base + (reply ? 10 : 9);
    if (data.length <= start || (outer !== TE_CMD.PRODUCT_SPECIFIC && outer !== TE_CMD.GREETING)) return null;
    const status = reply ? data[base + 9] : null;
    if (reply && status > 3) return null;
    // BLE can insert a timestamp before F7. USB supplies the same envelope without it.
    const packed = extractDataBytes(data, start);
    if (packed.length % 8 === 1) return null;
    const bytes = midi7bitUnpack(packed);
    let event;
    if (reply && (status || !bytes.length)) event = { type: 'ack' };
    else if (outer === TE_CMD.PRODUCT_SPECIFIC) event = productEvent(bytes);
    else if (reply) event = greetingEvent(bytes);
    return event ? { ...event, reply, rid, outer, status } : null;
}

function productEvent(bytes) {
    const command = bytes[0];
    if (command === CMD.TRACK_EVENT) return trackEvent(bytes);
    if (command === CMD.AUDIO_DATA) return { type: 'audio_block', payload: Uint8Array.from(bytes.slice(1)) };
    if (command === CMD.AUDIO_COMPLETE && bytes.length <= 2) {
        return { type: 'audio_complete', aborted: bytes[1] === 1 };
    }
    if (command === CMD.POSITION_EVENT && bytes.length === 5) {
        const ms = readUint32LE(bytes, 1);
        return { type: 'position', ms, seconds: ms / 1000 };
    }
    if (bytes.length !== 2 || bytes[1] > 1) return null;
    const enabled = bytes[1] === 1;
    switch (command) {
        case CMD.PLAYBACK_STATE: return { type: 'playback_state', playing: enabled };
        case CMD.RECORDING_STATE: return { type: 'recording_state', recording: enabled };
        case CMD.SESSION_ACTIVE: return { type: 'session_active', active: enabled };
        case CMD.FILE_TRANSFER_ACTIVE: return { type: 'file_transfer', active: enabled };
        default: return null;
    }
}

function trackEvent(unpacked) {
    if (unpacked.length < TRACK_EVT.MIN_SIZE) return null;
    const sampleRate = readUint32LE(unpacked, TRACK_EVT.SAMPLE_RATE);
    const numFrames = readUint32LE(unpacked, TRACK_EVT.NUM_FRAMES);
    const numTracks = unpacked[TRACK_EVT.NUM_TRACKS];
    const duration = sampleRate > 0 ? numFrames / sampleRate : 0;

    const d = TRACK_EVT.DATE;
    const date = new Date(
        TRACK_EVT.FAT_YEAR_OFFSET + unpacked[d], unpacked[d + 1], unpacked[d + 2],
        unpacked[d + 3], unpacked[d + 4], unpacked[d + 5]
    );

    const parts = decodePath(unpacked.slice(TRACK_EVT.MIN_SIZE));
    if (!parts || !Number.isFinite(date.getTime())) return null;
    const filename = parts.pop();
    const folder = parts.join('/');
    const pathBytes = Array.from(new TextEncoder().encode(folder + '\0' + filename + '\0'));

    return {
        type: 'track_event',
        sampleRate,
        numFrames,
        numTracks,
        duration,
        date,
        dateBytes: unpacked.slice(d, d + 6),
        folder,
        filename,
        pathBytes
    };
}

function greetingEvent(bytes) {
    const text = new TextDecoder().decode(Uint8Array.from(bytes)).replace(/\0+$/, '');
    const info = {};
    for (const pair of text.split(';')) {
        const separator = pair.indexOf(':');
        if (separator > 0) info[pair.slice(0, separator).trim()] = pair.slice(separator + 1).trim();
    }
    return Object.keys(info).length ? { type: 'greeting', info } : null;
}

// Direct payload decoders also accept the command-byte index used by callers
// inspecting a single BLE packet. The session path always validates its envelope.
function productAt(data, cmdIdx, command) {
    if (cmdIdx < 1 || data[cmdIdx] !== command || data[cmdIdx - 1] >= 128) return null;
    return productEvent(midi7bitUnpack(extractDataBytes(data, cmdIdx - 1)));
}

export function parseTrackEvent(data, cmdIdx) {
    return productAt(data, cmdIdx, CMD.TRACK_EVENT);
}

export function parseAudioData(data, cmdIdx) {
    return productAt(data, cmdIdx, CMD.AUDIO_DATA);
}

export function parsePositionEvent(data, cmdIdx) {
    return productAt(data, cmdIdx, CMD.POSITION_EVENT);
}

export function parseGreetingResponse(data) {
    const event = parseMidiPacket(data);
    return event?.type === 'greeting' ? event : null;
}
