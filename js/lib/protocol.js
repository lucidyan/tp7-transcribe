// TP-7 Packet Parser — Pure protocol logic, zero DOM dependencies
// ================================================================

import { CMD, PKT, TE_CMD, SYSEX, BLE_MIDI, TRACK_EVT } from './constants.js';
import {
    midi7bitUnpack, readUint32LE, isProductCmd, isDataByte,
    readFirstDataByte, collectDataBytes, decodeInlineMsbLE32,
    extractDataBytes, isSysexHeader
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
 * Route incoming MIDI packet to the appropriate sub-parser.
 * @param {Uint8Array} data
 * @returns {{ type: string }|null}
 */
function parseMidiPacket(data) {
    for (let i = BLE_MIDI.HEADER_SIZE; i < data.length - 1; i++) {
        const command = data[i];

        if (command === CMD.TRACK_EVENT && isProductCmd(data, i)) {
            return parseTrackEvent(data, i);
        }
        if (command === CMD.POSITION_EVENT && isProductCmd(data, i)) {
            return parsePositionEvent(data, i);
        }
        if (command === CMD.PLAYBACK_STATE && isProductCmd(data, i)) {
            const val = readFirstDataByte(data, i);
            if (val !== null) {
                return { type: 'playback_state', playing: val === 1 };
            }
            return null;
        }
        if (command === CMD.SESSION_ACTIVE && isProductCmd(data, i)) {
            const val = readFirstDataByte(data, i);
            if (val !== null) {
                return { type: 'session_active', active: val === 1 };
            }
            return null;
        }
        if (command === CMD.RECORDING_STATE && isProductCmd(data, i)) {
            const val = readFirstDataByte(data, i);
            if (val !== null) {
                return { type: 'recording_state', recording: val === 1 };
            }
            return null;
        }
        if (command === CMD.AUDIO_DATA && isProductCmd(data, i)) {
            return parseAudioData(data, i);
        }
        if (command === CMD.AUDIO_COMPLETE && isProductCmd(data, i)) {
            return { type: 'audio_complete' };
        }
    }

    // Check for GREETING response (top-level TE command, not wrapped in 0x7F)
    return parseGreetingResponse(data);
}

/**
 * Parse TRACK_EVENT payload from a MIDI packet.
 * @param {Uint8Array} data - Raw BLE packet
 * @param {number} cmdIdx - Index of the TRACK_EVENT command byte
 * @returns {{ type: 'track_event', sampleRate: number, numFrames: number, numTracks: number, duration: number, date: Date, folder: string, filename: string, pathBytes: number[] }|null}
 */
export function parseTrackEvent(data, cmdIdx) {
    const msbIdx = cmdIdx - 1;
    if (!isDataByte(data[msbIdx])) return null;

    const packed = extractDataBytes(data, msbIdx);
    const unpacked = midi7bitUnpack(packed);
    if (unpacked.length < TRACK_EVT.MIN_SIZE || unpacked[0] !== CMD.TRACK_EVENT) return null;

    const sampleRate = readUint32LE(unpacked, TRACK_EVT.SAMPLE_RATE);
    const numFrames = readUint32LE(unpacked, TRACK_EVT.NUM_FRAMES);
    const numTracks = unpacked[TRACK_EVT.NUM_TRACKS];
    const duration = sampleRate > 0 ? numFrames / sampleRate : 0;

    const d = TRACK_EVT.DATE;
    const date = new Date(
        TRACK_EVT.FAT_YEAR_OFFSET + unpacked[d], unpacked[d + 1], unpacked[d + 2],
        unpacked[d + 3], unpacked[d + 4], unpacked[d + 5]
    );

    // Folder + filename from unpacked bytes
    const pathParts = new TextDecoder()
        .decode(new Uint8Array(unpacked.slice(TRACK_EVT.MIN_SIZE)))
        .split('\0').filter(Boolean);
    if (pathParts.length < 2) return null;

    const folder = pathParts[0];
    const filename = pathParts[pathParts.length - 1];

    // Raw path bytes for file transfer (7-bit encoding intact)
    const rawBytes = extractDataBytes(data, cmdIdx + 1, false);
    const rawStr = new TextDecoder().decode(new Uint8Array(rawBytes));
    const folderStart = rawStr.indexOf(folder.slice(0, 5));
    const pathBytes = folderStart >= 0 ? rawBytes.slice(folderStart) : rawBytes;

    return {
        type: 'track_event',
        sampleRate,
        numFrames,
        numTracks,
        duration,
        date,
        folder,
        filename,
        pathBytes
    };
}

/**
 * Parse an AUDIO_DATA (0x47) SysEx packet into an audio data packet.
 *
 * Over BLE, audio arrives as raw 0x02/0x03 (DATA_FIRST/CONT) packets that form one
 * continuous ADPCM stream. Over USB MIDI everything is SysEx (<0x80), so the device
 * wraps each audio chunk as AUDIO_DATA with the bytes group-packed (Format 1) — same
 * encoding as TRACK_EVENT. Each AUDIO_DATA message is a SELF-CONTAINED ADPCM block:
 * a 4-byte little-endian sample offset followed by an independent DVI/IMA ADPCM block
 * (its own predictor/step header). Emit it as an 'audio_block' so decodeADPCM() can
 * reset codec state per block — matching the device's native per-block decode.
 * @param {Uint8Array} data
 * @param {number} cmdIdx - Index of the AUDIO_DATA command byte
 * @returns {{ type: 'audio_block', payload: Uint8Array }|null}
 */
export function parseAudioData(data, cmdIdx) {
    const msbIdx = cmdIdx - 1;
    if (!isDataByte(data[msbIdx])) return null;
    const unpacked = midi7bitUnpack(extractDataBytes(data, msbIdx));
    if (unpacked[0] !== CMD.AUDIO_DATA) return null;
    return { type: 'audio_block', payload: new Uint8Array(unpacked.slice(1)) };
}

/**
 * Parse POSITION_EVENT payload.
 * @param {Uint8Array} data - Raw BLE packet
 * @param {number} cmdIdx - Index of the POSITION_EVENT command byte
 * @returns {{ type: 'position', ms: number, seconds: number }|null}
 */
export function parsePositionEvent(data, cmdIdx) {
    const msbByte = data[cmdIdx - 1];
    const posBytes = collectDataBytes(data, cmdIdx, 4);
    if (posBytes.length < 4) return null;

    const ms = decodeInlineMsbLE32(msbByte, posBytes);
    return { type: 'position', ms, seconds: ms / 1000 };
}

/**
 * Parse GREETING response from device info payload.
 * @param {Uint8Array} data - Raw BLE packet
 * @returns {{ type: 'greeting', info: Object }|null}
 */
export function parseGreetingResponse(data) {
    for (let i = BLE_MIDI.HEADER_SIZE; i < data.length - SYSEX.MIN_MSG_SIZE; i++) {
        if (isSysexHeader(data, i) && data[i + SYSEX.CMD_OFFSET] === TE_CMD.GREETING) {
            const infoBytes = extractDataBytes(data, i + SYSEX.GREETING_DATA_OFFSET)
                .filter(b => b !== 0);
            if (infoBytes.length === 0) break;

            const infoStr = new TextDecoder().decode(new Uint8Array(infoBytes));
            const info = {};
            infoStr.split(';').forEach(pair => {
                const [key, val] = pair.split(':');
                if (key && val) info[key.trim()] = val.trim();
            });

            return { type: 'greeting', info };
        }
    }
    return null;
}
