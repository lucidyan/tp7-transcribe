// BLE Mock for TP-7 Transcriber Tests
// =====================================
// Replaces navigator.bluetooth before app modules load.
// Exposes window.__bleMock for test control.

(function () {
  'use strict';

  // --- Protocol constants (mirrored from js/constants.js) ---
  const TE_CUSTOM_SERVICE = 'cc12911c-ce96-4100-9db2-35b1b534d5cf';
  const TE_CHARACTERISTIC = '36a339c2-991a-486a-acfe-c840b39ae499';

  const TE_CMD = { GREETING: 0x01, PRODUCT_SPECIFIC: 0x7F };
  const CMD = {
    START_SESSION: 0x40, STOP_SESSION: 0x41, SESSION_ACTIVE: 0x42,
    ENTER_FILE_TRANSFER: 0x43, QUIT_FILE_TRANSFER: 0x44, FILE_TRANSFER_ACTIVE: 0x45,
    REQUEST_AUDIO: 0x46, AUDIO_DATA: 0x47, ABORT_AUDIO: 0x48, AUDIO_COMPLETE: 0x49,
    LOAD_FILE: 0x4A, TRACK_EVENT: 0x4B, SET_POSITION: 0x4C, POSITION_EVENT: 0x4D,
    PLAYBACK_STATE: 0x4E, RECORDING_STATE: 0x4F,
    START_PLAYBACK: 0x50, STOP_PLAYBACK: 0x51
  };
  const PKT = { MIDI: 0x01, DATA_FIRST: 0x02, DATA_CONT: 0x03 };
  const SYSEX = {
    START: 0xF0, END: 0xF7,
    MFG_1: 0x00, MFG_2: 0x20, MFG_3: 0x76,
    DEVICE: 0x19, PROTO_1: 0x40, PROTO_2: 0x60,
    MAX_7BIT: 0x7F, CMD_HEADER_SIZE: 11
  };
  const TRACK_EVT = {
    MIN_SIZE: 16, SAMPLE_RATE: 1, NUM_FRAMES: 5, NUM_TRACKS: 9, DATE: 10,
    FAT_YEAR_OFFSET: 1980
  };

  // --- MIDI helpers ---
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

  function encodeInlineMsbLE32(ms) {
    let msb = 0;
    const args = [];
    for (let i = 0; i < 4; i++) {
      const b = (ms >> (i * 8)) & 0xFF;
      if (b & 0x80) msb |= (1 << (i + 1));
      args.push(b & 0x7F);
    }
    return { msb, args };
  }

  let _rid = 0;
  function nextRid() {
    _rid = (_rid + 1) & 0x3FFF;
    return _rid;
  }

  /** Build a SysEx command frame like the app does */
  function buildCmd(cmdByte, rid, args) {
    args = args || [];
    const msg = new Uint8Array(SYSEX.CMD_HEADER_SIZE + args.length + 1);
    msg[0] = SYSEX.START;
    msg[1] = SYSEX.MFG_1;
    msg[2] = SYSEX.MFG_2;
    msg[3] = SYSEX.MFG_3;
    msg[4] = SYSEX.DEVICE;
    msg[5] = SYSEX.PROTO_1;
    msg[6] = SYSEX.PROTO_2;
    msg[7] = rid & SYSEX.MAX_7BIT;
    msg[8] = TE_CMD.PRODUCT_SPECIFIC;
    msg[9] = (rid >> 7) & SYSEX.MAX_7BIT;
    msg[10] = cmdByte;
    for (let i = 0; i < args.length; i++) msg[SYSEX.CMD_HEADER_SIZE + i] = args[i];
    msg[msg.length - 1] = SYSEX.END;
    return msg;
  }

  function buildCmdWithMsb(cmdByte, rid, msb, args) {
    args = args || [];
    const msg = new Uint8Array(SYSEX.CMD_HEADER_SIZE + args.length + 1);
    msg[0] = SYSEX.START;
    msg[1] = SYSEX.MFG_1;
    msg[2] = SYSEX.MFG_2;
    msg[3] = SYSEX.MFG_3;
    msg[4] = SYSEX.DEVICE;
    msg[5] = SYSEX.PROTO_1;
    msg[6] = SYSEX.PROTO_2;
    msg[7] = rid & SYSEX.MAX_7BIT;
    msg[8] = TE_CMD.PRODUCT_SPECIFIC;
    msg[9] = msb & SYSEX.MAX_7BIT;
    msg[10] = cmdByte;
    for (let i = 0; i < args.length; i++) msg[SYSEX.CMD_HEADER_SIZE + i] = args[i];
    msg[msg.length - 1] = SYSEX.END;
    return msg;
  }

  /** Wrap SysEx in BLE MIDI packet (PKT.MIDI header) */
  function frameMidi(sysex) {
    const ts = Date.now() & 0x1FFF;
    const packet = new Uint8Array(1 + 2 + (sysex.length - 1) + 1 + 1);
    let idx = 0;
    packet[idx++] = PKT.MIDI;
    packet[idx++] = ((ts >> 7) & 0x3F) | 0x80;
    packet[idx++] = (ts & 0x7F) | 0x80;
    for (let i = 0; i < sysex.length - 1; i++) packet[idx++] = sysex[i];
    packet[idx++] = (ts & 0x7E) | 0x80;
    packet[idx++] = sysex[sysex.length - 1]; // F7
    return packet;
  }

  // --- Mock BLE state ---
  let notificationCallback = null;
  let disconnectCallback = null;
  const allWrites = [];
  let requestDeviceShouldFail = false;
  let reconnectFailCount = 0; // number of reconnect attempts that should fail
  let reconnectAttempts = 0;
  let customTransferData = null; // Set to array of {type, payload} to override default

  /** Send a raw notification to the app's BLE handler */
  function sendNotification(bytes) {
    if (!notificationCallback) return;
    const buffer = new ArrayBuffer(bytes.length);
    const view = new DataView(buffer);
    for (let i = 0; i < bytes.length; i++) view.setUint8(i, bytes[i]);
    mockCharacteristic.value = view;
    notificationCallback({ target: mockCharacteristic });
  }

  // --- Public API for tests ---

  /**
   * Build and send a TRACK_EVENT notification.
   * @param {string} folder - e.g. "recordings"
   * @param {string} filename - e.g. "2026-02-05_174950_000.wav"
   * @param {number} sampleRate - e.g. 48000
   * @param {number} numFrames - total frames
   * @param {number} numTracks - number of tracks (1-6)
   * @param {string} [dateStr] - ISO date string, default "2026-02-05T17:49:50"
   */
  let trackDuration = 10;
  let confirmSession = true;
  let confirmLoad = true;
  let greetingDelay = 0;
  let greetingText = 'product:TP-7;sw_version:1.1.11';
  let openDelay = 0;
  let openStatus = 0;
  function respond(request, bytes, status = 0) {
    const start = 3; // packet type and two timestamps precede F0
    const wire = new Uint8Array([...request.slice(start, start + 6),
      request[start + 6] & 0x3f, request[start + 7], request[start + 8], status,
      ...midi7bitPack(bytes), SYSEX.END]);
    sendNotification(Array.from(frameMidi(wire)));
  }

  function sendTrackEvent(folder, filename, sampleRate, numFrames, numTracks, dateStr) {
    sampleRate = sampleRate || 48000;
    numFrames = numFrames || 480000;
    numTracks = numTracks || 1;
    trackDuration = numFrames / sampleRate;
    const date = dateStr ? new Date(dateStr) : new Date(2026, 1, 5, 17, 49, 50);

    // Build the unpacked payload that midi7bitUnpack should produce:
    // [CMD] [sampleRate LE32] [numFrames LE32] [numTracks] [date 6b] [folder\0filename\0]
    const unpacked = [CMD.TRACK_EVENT];
    unpacked.push(...uint32ToLE(sampleRate));
    unpacked.push(...uint32ToLE(numFrames));
    unpacked.push(numTracks);
    unpacked.push(date.getFullYear() - TRACK_EVT.FAT_YEAR_OFFSET);
    unpacked.push(date.getMonth());
    unpacked.push(date.getDate());
    unpacked.push(date.getHours());
    unpacked.push(date.getMinutes());
    unpacked.push(date.getSeconds());
    const enc = new TextEncoder();
    unpacked.push(...enc.encode(folder), 0x00, ...enc.encode(filename), 0x00);

    // Pack using MIDI 7-bit encoding
    const packed = midi7bitPack(unpacked);

    // The app's handleTrackEvent does:
    //   msbIdx = cmdIdx - 1  (byte before TRACK_EVENT in the BLE packet)
    //   packed = extractDataBytes(data, msbIdx)  (all bytes < 0x80 from msbIdx to F7)
    //   unpacked = midi7bitUnpack(packed)
    //
    // In a BLE MIDI packet with SysEx, the structure after the 3-byte BLE header is:
    //   F0 MFG(3) DEV PROTO(2) RID_LO 0x7F RID_HI CMD ...data... TS F7
    //
    // The app scans for CMD.TRACK_EVENT and checks data[i-2] === 0x7F.
    // Then it extracts from msbIdx = i-1 (RID_HI position).
    //
    // So the bytes that extractDataBytes collects (< 0x80, from msbIdx to F7) are:
    //   [RID_HI, CMD=0x4B, ...packed_data_bytes...]
    //
    // After midi7bitUnpack, this must produce our unpacked payload.
    // That means [RID_HI, CMD, ...packed_data...] must be the 7-bit packed form.
    //
    // The packed stream from midi7bitPack already includes MSB indicator bytes.
    // We need: the region [msbIdx..F7) = packed
    // So: RID_HI position = packed[0] (first MSB indicator byte)
    //     CMD position = packed[1] (first data byte, should be 0x4B)
    //     ... rest of packed follows

    const rid = nextRid();

    // Build SysEx: header(8) + 0x7F + packed_data + F7
    // Position 8 = 0x7F (product specific wrapper)
    // Position 9 = packed[0] (first MSB indicator — this is also the "msbIdx" position)
    // Position 10 = packed[1] (should be CMD.TRACK_EVENT = 0x4B with high bit stripped)
    // ... the rest of packed continues at position 11+

    const headerLen = 9; // F0 + MFG(3) + DEV + PROTO(2) + RID_LO + 0x7F
    const sysex = new Uint8Array(headerLen + packed.length + 1); // +1 for F7
    sysex[0] = SYSEX.START;
    sysex[1] = SYSEX.MFG_1;
    sysex[2] = SYSEX.MFG_2;
    sysex[3] = SYSEX.MFG_3;
    sysex[4] = SYSEX.DEVICE;
    sysex[5] = SYSEX.PROTO_1;
    sysex[6] = SYSEX.PROTO_2;
    sysex[7] = rid & SYSEX.MAX_7BIT;
    sysex[8] = TE_CMD.PRODUCT_SPECIFIC; // 0x7F

    // Packed data starts at position 9
    for (let i = 0; i < packed.length; i++) sysex[headerLen + i] = packed[i];
    sysex[sysex.length - 1] = SYSEX.END;

    sendNotification(Array.from(frameMidi(sysex)));
  }

  /**
   * Send a POSITION_EVENT (current playback position in ms).
   * Uses inline MSB LE32 encoding.
   */
  function sendPositionEvent(ms) {
    const { msb, args } = encodeInlineMsbLE32(ms);
    const rid = nextRid();
    const sysex = buildCmdWithMsb(CMD.POSITION_EVENT, rid, msb, args);
    sendNotification(Array.from(frameMidi(sysex)));
  }

  /** Send PLAYBACK_STATE: 1=playing, 0=stopped */
  function sendPlaybackState(playing) {
    const rid = nextRid();
    const sysex = buildCmd(CMD.PLAYBACK_STATE, rid, [playing ? 1 : 0]);
    sendNotification(Array.from(frameMidi(sysex)));
  }

  /** Send SESSION_ACTIVE: 1=active, 0=inactive */
  function sendSessionActive(active) {
    const rid = nextRid();
    const sysex = buildCmd(CMD.SESSION_ACTIVE, rid, [active ? 1 : 0]);
    sendNotification(Array.from(frameMidi(sysex)));
  }

  /** Send RECORDING_STATE: 1=recording, 0=stopped */
  function sendRecordingState(recording) {
    const rid = nextRid();
    const sysex = buildCmd(CMD.RECORDING_STATE, rid, [recording ? 1 : 0]);
    sendNotification(Array.from(frameMidi(sysex)));
  }

  /** Send a GREETING response (device info string, e.g. "product:TP-7;version:1.2.3") */
  function sendGreeting(infoStr) {
    const request = allWrites.findLast(packet => packet[3 + 8] === TE_CMD.GREETING);
    if (request) respond(request, new TextEncoder().encode(infoStr));
  }

  /** Trigger a BLE disconnection event */
  function triggerDisconnect() {
    if (disconnectCallback) disconnectCallback();
  }

  // --- Mock characteristic ---
  const mockCharacteristic = {
    startNotifications() { return Promise.resolve(); },
    addEventListener(event, cb) {
      if (event === 'characteristicvaluechanged') notificationCallback = cb;
    },
    removeEventListener() {},
    writeValueWithoutResponse(bytes) {
      const arr = Array.from(new Uint8Array(bytes.buffer || bytes));
      allWrites.push(arr);

      const index = arr.indexOf(SYSEX.START, 3) + 8;
      if (arr[index] === TE_CMD.GREETING) {
        setTimeout(() => respond(arr, new TextEncoder().encode(greetingText)), greetingDelay);
      }
      if (arr[index] === TE_CMD.PRODUCT_SPECIFIC) {
        const packed = arr.slice(index + 1, arr.lastIndexOf(SYSEX.END)).filter(n => n < 128);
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
      return Promise.resolve();
    }
  };

  /** Send mock audio transfer data (valid ADPCM that decodes to ~1s of audio).
   *
   * Wire format per logical AUDIO_DATA message (matches js/lib/adpcm.js decodeADPCM):
   *   [4-byte LE offset in ms][predictor int16 BIG-ENDIAN][stepIndex][nibbles...]
   *
   * Over BLE the message is fragmented: DATA_FIRST carries the start, DATA_CONT
   * continues. The decoder reassembles the fragments into one logical message, then
   * decodes the independent ADPCM block starting at byte 4 (after the offset).
   */
  function sendMockTransferData(request) {
    if (customTransferData) {
      for (const pkt of customTransferData) {
        sendNotification([pkt.type, ...pkt.payload]);
      }
      return;
    }

    const data = new DataView(Uint8Array.from(request.slice(1)).buffer);
    const start = data.getUint32(0, true);
    const length = data.getUint32(4, true) || trackDuration - start;
    for (let i = 0; i < Math.floor(length * 4); i++) {
      const block = [...uint32ToLE(start * 1000 + i * 250), 0, 1, 7, ...new Array(2000).fill(0x11)];
      for (let j = 0; j < block.length; j += 200) {
        sendNotification([j ? PKT.DATA_CONT : PKT.DATA_FIRST, ...block.slice(j, j + 200)]);
      }
    }

    // Real device signals end-of-transfer with AUDIO_COMPLETE after the last
    // audio packet. Not sent for customTransferData: those tests exercise the
    // stall-detection path and control exactly what arrives.
    sendNotification(Array.from(frameMidi(buildCmd(CMD.AUDIO_COMPLETE, nextRid()))));
  }

  // --- Mock GATT chain ---
  const mockService = {
    getCharacteristic(uuid) {
      if (uuid === TE_CHARACTERISTIC) return Promise.resolve(mockCharacteristic);
      return Promise.reject(new Error('Unknown characteristic'));
    }
  };

  const mockServer = {
    connected: true,
    getPrimaryService(uuid) {
      if (uuid === TE_CUSTOM_SERVICE) return Promise.resolve(mockService);
      return Promise.reject(new Error('Unknown service'));
    },
    connect() {
      reconnectAttempts++;
      if (reconnectFailCount > 0 && reconnectAttempts <= reconnectFailCount) {
        return Promise.reject(new Error('Connection failed (mock)'));
      }
      mockServer.connected = true;
      return Promise.resolve(mockServer);
    },
    disconnect() {
      mockServer.connected = false;
      if (disconnectCallback) disconnectCallback();
    }
  };

  const mockDevice = {
    name: 'TP-7',
    gatt: mockServer,
    addEventListener(event, cb) {
      if (event === 'gattserverdisconnected') disconnectCallback = cb;
    },
    removeEventListener() {}
  };

  // --- Mock navigator.bluetooth ---
  const mockBluetooth = {
    requestDevice(options) {
      if (requestDeviceShouldFail) {
        return Promise.reject(new Error('User cancelled BLE scan'));
      }
      return Promise.resolve(mockDevice);
    },
    getAvailability() { return Promise.resolve(true); }
  };

  // Replace navigator.bluetooth
  Object.defineProperty(navigator, 'bluetooth', {
    value: mockBluetooth,
    writable: true,
    configurable: true
  });

  // --- Fast test helper: bypass real transfer ---
  const testHelper = {
    /**
     * Simulate a completed transfer by setting state directly.
     * Avoids BLE transfer polling and ADPCM decode.
     */
    simulateTransferComplete() {
      // Access app state through module scope - we'll inject via evaluate
      // This function sets the minimum state needed for transcription to work
      const samples = new Array(16000).fill(0); // 1 second of silence at 16kHz

      // Build a minimal WAV blob
      const dataSize = samples.length * 2;
      const buffer = new ArrayBuffer(44 + dataSize);
      const view = new DataView(buffer);
      const writeStr = (off, str) => { for (let i = 0; i < str.length; i++) view.setUint8(off + i, str.charCodeAt(i)); };
      writeStr(0, 'RIFF');
      view.setUint32(4, 36 + dataSize, true);
      writeStr(8, 'WAVE');
      writeStr(12, 'fmt ');
      view.setUint32(16, 16, true);
      view.setUint16(20, 1, true);
      view.setUint16(22, 1, true);
      view.setUint32(24, 16000, true);
      view.setUint32(28, 32000, true);
      view.setUint16(32, 2, true);
      view.setUint16(34, 16, true);
      writeStr(36, 'data');
      view.setUint32(40, dataSize, true);
      for (let i = 0; i < samples.length; i++) view.setInt16(44 + i * 2, samples[i], true);
      const blob = new Blob([buffer], { type: 'audio/wav' });

      return { samples, blob };
    }
  };

  // --- Expose API on window ---
  window.__bleMock = {
    sendTrackEvent,
    sendPositionEvent,
    sendPlaybackState,
    sendSessionActive,
    complete() { sendNotification(Array.from(frameMidi(buildCmd(CMD.AUDIO_COMPLETE, nextRid())))); },
    sendRecordingState,
    sendGreeting,
    sendNotification,
    triggerDisconnect,
    allWrites,
    respond,
    set greetingDelay(value) { greetingDelay = value; },
    set greetingText(value) { greetingText = value; },
    set openDelay(value) { openDelay = value; },
    set openStatus(value) { openStatus = value; },
    set confirmSession(value) { confirmSession = value; },
    set confirmLoad(value) { confirmLoad = value; },
    get notificationCallback() { return notificationCallback; },
    set requestDeviceShouldFail(v) { requestDeviceShouldFail = v; },
    set reconnectFailCount(v) { reconnectFailCount = v; reconnectAttempts = 0; },
    get reconnectAttempts() { return reconnectAttempts; },
    set customTransferData(v) { customTransferData = v; },
    resetWrites() { allWrites.length = 0; },
    resetState() {
      allWrites.length = 0;
      notificationCallback = null;
      disconnectCallback = null;
      requestDeviceShouldFail = false;
      reconnectFailCount = 0;
      reconnectAttempts = 0;
      customTransferData = null;
      mockServer.connected = true;
    }
  };

  window.__testHelper = testHelper;
  window.__bleMockDevice = mockDevice;
  window.__bleMockCharacteristic = mockCharacteristic;

})();
