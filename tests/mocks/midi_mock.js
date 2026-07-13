// Web MIDI Mock for TP-7 Transcriber Tests
// ========================================
// Replaces navigator.requestMIDIAccess before app modules load.
// Exposes window.__midiMock for USB MIDI transport tests.

(function () {
  'use strict';

  const TE_CMD = { GREETING: 0x01, PRODUCT_SPECIFIC: 0x7F };
  const CMD = {
    START_SESSION: 0x40, STOP_SESSION: 0x41, SESSION_ACTIVE: 0x42,
    ENTER_FILE_TRANSFER: 0x43, QUIT_FILE_TRANSFER: 0x44, FILE_TRANSFER_ACTIVE: 0x45,
    REQUEST_AUDIO: 0x46, AUDIO_DATA: 0x47, ABORT_AUDIO: 0x48, AUDIO_COMPLETE: 0x49,
    LOAD_FILE: 0x4A, TRACK_EVENT: 0x4B, SET_POSITION: 0x4C, POSITION_EVENT: 0x4D,
    PLAYBACK_STATE: 0x4E, RECORDING_STATE: 0x4F,
    START_PLAYBACK: 0x50, STOP_PLAYBACK: 0x51
  };
  const SYSEX = {
    START: 0xF0, END: 0xF7,
    MFG_1: 0x00, MFG_2: 0x20, MFG_3: 0x76,
    DEVICE: 0x19, PROTO_1: 0x40, PROTO_2: 0x60,
    MAX_7BIT: 0x7F, CMD_HEADER_SIZE: 11
  };
  const TRACK_EVT = { FAT_YEAR_OFFSET: 1980 };

  const allWrites = [];
  let accessShouldFail = false;
  let noPorts = false;
  let inputMessageHandler = null;
  let customTransferData = null;
  let _rid = 0;

  function nextRid() {
    _rid = (_rid + 1) & 0x3FFF;
    return _rid;
  }

  function midi7bitPack(bytes) {
    const result = [];
    for (let i = 0; i < bytes.length; i += 7) {
      let msb = 0;
      const chunk = [];
      for (let j = 0; j < 7 && (i + j) < bytes.length; j++) {
        const b = bytes[i + j];
        if (b & 0x80) msb |= (1 << j);
        chunk.push(b & 0x7F);
      }
      result.push(msb, ...chunk);
    }
    return result;
  }

  function uint32ToLE(val) {
    return [val & 0xFF, (val >> 8) & 0xFF, (val >> 16) & 0xFF, (val >> 24) & 0xFF];
  }

  function sendMidiMessage(data) {
    if (!inputMessageHandler) return;
    inputMessageHandler({ data: new Uint8Array(data) });
  }

  function buildPackedCommandSysex(unpacked) {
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
    return sysex;
  }

  function sendTrackEvent(folder, filename, sampleRate, numFrames, numTracks, dateStr) {
    sampleRate = sampleRate || 48000;
    numFrames = numFrames || 480000;
    numTracks = numTracks || 1;
    const date = dateStr ? new Date(dateStr) : new Date(2026, 1, 5, 17, 49, 50);
    const enc = new TextEncoder();
    const unpacked = [CMD.TRACK_EVENT];
    unpacked.push(...uint32ToLE(sampleRate));
    unpacked.push(...uint32ToLE(numFrames));
    unpacked.push(numTracks);
    unpacked.push(date.getFullYear() - TRACK_EVT.FAT_YEAR_OFFSET);
    unpacked.push(date.getMonth(), date.getDate(), date.getHours(), date.getMinutes(), date.getSeconds());
    unpacked.push(...enc.encode(folder), 0x00, ...enc.encode(filename), 0x00);
    sendMidiMessage(buildPackedCommandSysex(unpacked));
  }

  function sendAudioData(payload) {
    sendMidiMessage(buildPackedCommandSysex([CMD.AUDIO_DATA, ...payload]));
  }

  /** Send mock USB MIDI transfer data.
   *
   * Over USB each AUDIO_DATA SysEx carries one complete logical message:
   *   [4-byte LE sample offset][predictor int16 BIG-ENDIAN][stepIndex][nibbles...]
   * The parser (protocol.js parseAudioData) unpacks the SysEx and emits an
   * 'audio_block' packet with the raw message bytes above.
   */
  function sendMockTransferData() {
    if (customTransferData) {
      for (const payload of customTransferData) sendAudioData(payload);
      return;
    }

    // Each sendAudioData call wraps payload as AUDIO_DATA SysEx.
    // Payload = [offset LE32][predictor BE int16][stepIndex][nibbles]
    const offsetLE32 = [0x00, 0x00, 0x00, 0x00];
    const predictorBE = [0x00, 0x01]; // predictor=1, big-endian
    const stepIndex = [0x07];
    const adpcmData = new Array(200).fill(0x11);
    sendAudioData([...offsetLE32, ...predictorBE, ...stepIndex, ...adpcmData]);
    for (let i = 0; i < 20; i++) {
      const offset = uint32ToLE((i + 1) * 400); // sequential offsets
      sendAudioData([...offset, ...predictorBE, ...stepIndex, ...new Array(200).fill(0x11)]);
    }

    // Real device signals end-of-transfer with AUDIO_COMPLETE after the last
    // audio packet. Not sent for customTransferData: those tests exercise the
    // stall-detection path and control exactly what arrives.
    sendMidiMessage(buildPackedCommandSysex([CMD.AUDIO_COMPLETE]));
  }

  const input = {
    id: 'tp7-input',
    name: 'TP-7 MIDI',
    type: 'input',
    get onmidimessage() { return inputMessageHandler; },
    set onmidimessage(cb) { inputMessageHandler = cb; }
  };

  const output = {
    id: 'tp7-output',
    name: 'TP-7 MIDI',
    type: 'output',
    send(data) {
      const arr = Array.from(data);
      allWrites.push(arr);
      const hasRequestAudio = arr.some((b, i) =>
        b === CMD.REQUEST_AUDIO && i >= 10 && arr[i - 2] === TE_CMD.PRODUCT_SPECIFIC
      );
      if (hasRequestAudio) setTimeout(sendMockTransferData, 10);

      const loadFileIdx = arr.findIndex((b, i) =>
        b === CMD.LOAD_FILE && i >= 10 && arr[i - 2] === TE_CMD.PRODUCT_SPECIFIC
      );
      if (loadFileIdx >= 0) {
        setTimeout(() => {
          const argsStart = loadFileIdx + 1;
          const argsEnd = arr.indexOf(SYSEX.END, argsStart);
          const rawArgs = arr.slice(argsStart, argsEnd >= 0 ? argsEnd : arr.length);
          const decoded = new TextDecoder().decode(new Uint8Array(rawArgs));
          const parts = decoded.split('\0').filter(Boolean);
          if (parts.length >= 2) sendTrackEvent(parts[0], parts[1], 48000, 480000, 1);
        }, 50);
      }
    }
  };

  function makeAccess() {
    if (noPorts) {
      return { inputs: new Map(), outputs: new Map() };
    }
    return {
      inputs: new Map([[input.id, input]]),
      outputs: new Map([[output.id, output]])
    };
  }

  Object.defineProperty(navigator, 'requestMIDIAccess', {
    value: function requestMIDIAccess() {
      if (accessShouldFail) return Promise.reject(new Error('SysEx permission denied'));
      return Promise.resolve(makeAccess());
    },
    writable: true,
    configurable: true
  });

  window.__midiMock = {
    allWrites,
    sendTrackEvent,
    sendAudioData,
    resetWrites() { allWrites.length = 0; },
    resetState() {
      allWrites.length = 0;
      accessShouldFail = false;
      noPorts = false;
      inputMessageHandler = null;
      customTransferData = null;
    },
    set accessShouldFail(v) { accessShouldFail = v; },
    set noPorts(v) { noPorts = v; },
    set customTransferData(v) { customTransferData = v; },
    get inputHandlerAttached() { return !!inputMessageHandler; }
  };
})();
