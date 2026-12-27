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

  let trackDuration = 10;
  let confirmSession = true;
  let confirmLoad = true;
  let openDelay = 0;
  let openStatus = 0;
  function respond(request, bytes, status = 0) {
    const start = request.indexOf(SYSEX.START);
    const wire = new Uint8Array([...request.slice(start, start + 6),
      request[start + 6] & 0x3f, request[start + 7], request[start + 8], status,
      ...midi7bitPack(bytes), SYSEX.END]);
    sendMidiMessage(wire);
  }

  function sendTrackEvent(folder, filename, sampleRate, numFrames, numTracks, dateStr) {
    sampleRate = sampleRate || 48000;
    numFrames = numFrames || 480000;
    numTracks = numTracks || 1;
    trackDuration = numFrames / sampleRate;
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
  function sendMockTransferData(request) {
    if (customTransferData) {
      for (const payload of customTransferData) sendAudioData(payload);
      return;
    }

    const data = new DataView(Uint8Array.from(request.slice(1)).buffer);
    const start = data.getUint32(0, true);
    const length = data.getUint32(4, true) || trackDuration - start;
    for (let i = 0; i < Math.floor(length * 4); i++) {
      const block = [...uint32ToLE(start * 1000 + i * 250), 0, 1, 7, ...new Array(2000).fill(0x11)];
      sendAudioData(block);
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
      const index = arr.indexOf(SYSEX.START) + 8;
      if (arr[index] === TE_CMD.GREETING) {
        respond(arr, new TextEncoder().encode('product:TP-7;sw_version:1.1.11'));
      }
      if (arr[index] === TE_CMD.PRODUCT_SPECIFIC) {
        const packed = arr.slice(index + 1, arr.indexOf(SYSEX.END)).filter(n => n < 128);
        const raw = [];
        for (let i = 0; i < packed.length; i++) {
          if (i % 8 === 0) continue;
          const flags = packed[i - (i % 8)];
          raw.push(packed[i] | (((flags >> (i % 8 - 1)) & 1) << 7));
        }
        if (raw[0] === CMD.START_SESSION && confirmSession) {
          setTimeout(() => respond(arr, [CMD.SESSION_ACTIVE, 1]), 5);
        }
        if (raw[0] === CMD.ENTER_FILE_TRANSFER) {
          setTimeout(() => respond(arr, openStatus ? [] : [CMD.FILE_TRANSFER_ACTIVE, 1], openStatus), openDelay);
        }
        if (raw[0] === CMD.SET_POSITION) respond(arr, []);
        if (raw[0] === CMD.STOP_PLAYBACK) respond(arr, [CMD.PLAYBACK_STATE, 0]);
        if (raw[0] === CMD.START_PLAYBACK) respond(arr, [CMD.PLAYBACK_STATE, 1]);
        if (raw[0] === CMD.QUIT_FILE_TRANSFER) respond(arr, [CMD.FILE_TRANSFER_ACTIVE, 0]);
        if (raw[0] === CMD.ABORT_AUDIO) respond(arr, [CMD.AUDIO_COMPLETE, 1]);
        if (raw[0] === CMD.REQUEST_AUDIO && raw.length === 9) {
          respond(arr, []);
          setTimeout(() => sendMockTransferData(raw), 10);
        }
        if (raw[0] === CMD.LOAD_FILE && raw.length >= 5 && confirmLoad) {
          respond(arr, []);
          const [folder, file] = new TextDecoder().decode(Uint8Array.from(raw.slice(1))).split('\0');
          if (folder && file) setTimeout(() => sendTrackEvent(folder, file, 48000, 480000, 1), 50);
        }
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
    respond,
    set openDelay(value) { openDelay = value; },
    set openStatus(value) { openStatus = value; },
    set confirmSession(value) { confirmSession = value; },
    set confirmLoad(value) { confirmLoad = value; },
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
