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
    if (pktType === PKT.DATA_CONT) {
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
    if (command >= 0x56 && command <= 0x59) {
        if (command === 0x58 && bytes.length === 44) {
            const free = readUint32LE(bytes, 4);
            const clusters = readUint32LE(bytes, 8) - 2;
            const sectors = bytes[12] | (bytes[13] << 8);
            const valid = bytes[3] > 0 && bytes[3] <= 3 && free <= clusters &&
                sectors > 0 && sectors <= 128 && (sectors & (sectors-1)) === 0;
            return { type: 'device_info', key: bytes[1],
                battery: bytes[2] <= 100 ? bytes[2] : null,
                freeBytes: valid ? free * sectors * 512 : null,
                loop: bytes[14], cues: bytes[15], loopFrame: readUint32LE(bytes, 16),
                tempo: readUint32LE(bytes, 20), inputs: readUint32LE(bytes, 24),
                playMode: bytes[28], memo: bytes[29], rate: bytes[30], bpm: bytes[31] + 40,
                modes: bytes.slice(32,35), gains: bytes.slice(35,38),
                through: bytes[38], compression: bytes[39],
                recording: !!bytes[40], armed: !!bytes[41], playing: !!bytes[42], midi: bytes[43] };
        }
        if (command === 0x59 && bytes.length === 8 && bytes[1] < bytes[2] && bytes[2] <= 128) {
            return { type: 'cue_point', index: bytes[1], count: bytes[2],
                note: bytes[3] < 128 ? bytes[3] : null, frame: readUint32LE(bytes, 4) };
        }
        if (command === 0x56 && bytes.length === 28) {
            return { type: 'control_status', op: bytes[1], result: bytes[2],
                mode: ['library','recordings','memo'][bytes[3]], selected: !!bytes[4],
                playing: !!bytes[5], recording: !!bytes[6], armed: !!bytes[7],
                index: readUint32LE(bytes, 8), count: readUint32LE(bytes, 12),
                mutes: bytes.slice(16, 22), levels: bytes.slice(22, 28) };
        }
        if (command === 0x57 && bytes.length >= 10) {
            const path = decodePath(bytes.slice(8));
            if (!path || path.length !== 2) return null;
            return { type: 'catalogue_entry', index: bytes[1] | (bytes[2] << 8),
                kind: bytes[3], stamp: readUint32LE(bytes, 4), filename: path[0], folder: path[1] };
        }
        return null;
    }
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
