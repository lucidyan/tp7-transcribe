// Application State
// ==================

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
 *   transport: 'ble'|'usb'|null,
 *   bleDevice: BluetoothDevice|null,
 *   characteristic: BluetoothRemoteGATTCharacteristic|MIDIOutput|null,
 *   usbInput: MIDIInput|null,
 *   usbOutput: MIDIOutput|null,
 *   sessionActive: boolean,
 *   revision: number,
 *   pathBytes: number[]|null,
 *   currentFilename: string|null,
 *   words: Word[],
 *   timelineWords: Word[],
 *   transcriptionText: string,
 *   lastWavBlob: Blob|null,
 *   tp7Playing: boolean,
 *   tp7Recording: boolean,
 *   tp7Mode: string|null,
 *   tp7FileDuration: number,
 *   tp7NumFrames: number,
 *   tp7SampleRate: number,
 *   tp7CurrentPosition: number,
 *   sliderDragging: boolean,
 *   transferredFilename: string|null,
 *   transferredSamples: number[]|null
 * }}
 */
export const state = {
    // Transport: 'ble' | 'usb' | null
    transport: null,

    // BLE
    bleDevice: null,
    characteristic: null,

    // USB MIDI (Web MIDI API)
    usbInput: null,
    usbOutput: null,

    sessionActive: false,
    connectionGeneration: 0,
    selectionPending: false,
    revision: 0,
    transfer: null,
    resume: null,
    selection: null,
    selectedTake: null,
    transferredTake: null,
    transcriptKey: null,
    recorderSerial: null,
    controls: null,
    batching: false,
    transcribing: false,
    pathBytes: null,
    currentFilename: null,

    // Transcription
    words: [],              // drives text spans (segments preferred)
    timelineWords: [],      // drives timeline markers (word-level when available)
    transcriptionText: '',
    lastWavBlob: null,

    // TP-7 state
    tp7Playing: false,
    tp7Recording: false,
    tp7Mode: null,
    tp7FileDuration: 0,
    tp7NumFrames: 0,
    tp7SampleRate: 0,
    tp7NumTracks: 0,
    tp7RecordDate: null,
    tp7CurrentPosition: 0,
    tp7DeviceMuted: false,
    previewEnabled: false,
    sliderDragging: false,

    // Transfer state
    transferredFilename: null,
    transferredSamples: null
};
