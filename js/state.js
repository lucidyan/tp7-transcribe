// Application State
// ==================

/**
 * @typedef {Object} Packet
 * @property {number} type - Packet type
 * @property {Uint8Array} payload - Packet data
 */

/**
 * @typedef {Object} Word
 * @property {string} text - Word text (ElevenLabs)
 * @property {string} [word] - Word text (OpenAI)
 * @property {number} start - Start time in seconds
 * @property {number} end - End time in seconds
 */

/**
 * Application state object
 * @type {{
 *   bleDevice: BluetoothDevice|null,
 *   characteristic: BluetoothRemoteGATTCharacteristic|null,
 *   packets: Packet[],
 *   pathBytes: number[]|null,
 *   currentFilename: string|null,
 *   words: Word[],
 *   transcriptionText: string,
 *   lastWavBlob: Blob|null,
 *   tp7Playing: boolean,
 *   tp7Recording: boolean,
 *   tp7Mode: string|null,
 *   tp7FirmwareVersion: string|null,
 *   tp7FileDuration: number,
 *   tp7NumFrames: number,
 *   tp7SampleRate: number,
 *   tp7CurrentPosition: number,
 *   sliderDragging: boolean,
 *   transferredFilename: string|null,
 *   transferredSamples: number[]|null,
 *   pendingSamples: number[]|null
 * }}
 */
export const state = {
    // BLE
    bleDevice: null,
    characteristic: null,
    packets: [],
    pathBytes: null,
    currentFilename: null,

    // Transcription
    words: [],
    transcriptionText: '',
    lastWavBlob: null,

    // TP-7 state
    tp7Playing: false,
    tp7Recording: false,
    tp7Mode: null,
    tp7FirmwareVersion: null,
    tp7FileDuration: 0,
    tp7NumFrames: 0,
    tp7SampleRate: 0,
    tp7NumTracks: 0,
    tp7RecordDate: null,
    tp7CurrentPosition: 0,
    sliderDragging: false,

    // Transfer state
    transferredFilename: null,
    transferredSamples: null,
    pendingSamples: null
};

/**
 * Reset packets for new transfer
 */
export function resetPackets() {
    state.packets = [];
}
