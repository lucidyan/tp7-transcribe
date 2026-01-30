// Application State
// ==================

export const state = {
    // BLE
    bleDevice: null,
    characteristic: null,
    packets: [],
    pathBytes: null,
    currentFilename: null,

    // Audio
    audioContext: null,
    audioBuffer: null,
    sourceNode: null,
    isPlaying: false,
    startTime: 0,
    pausedAt: 0,
    words: [],
    transcriptionText: '',
    lastWavBlob: null,
    audioElement: null,

    // TP-7 state
    tp7Playing: false,
    tp7FileDuration: 0,
    tp7NumFrames: 0,
    tp7SampleRate: 0,
    tp7CurrentPosition: 0,
    sliderDragging: false,

    // Transfer state
    transferredFilename: null,
    transferredSamples: null,
    pendingSamples: null
};

// Reset packets for new transfer
export function resetPackets() {
    state.packets = [];
}
