// BLE Connection and TP-7 Communication
// ======================================

import { TE_CUSTOM_SERVICE, TE_CHARACTERISTIC, CMD, PKT, TE_CMD, SYSEX, BLE_MIDI, ADPCM, TRACK_EVT } from './constants.js';
import {
    midi7bitUnpack, readUint32LE, frame, cmd, cmdWithMsb, greeting, nextRid,
    isProductCmd, isDataByte, readFirstDataByte, collectDataBytes,
    decodeInlineMsbLE32, encodeInlineMsbLE32, extractDataBytes, isSysexHeader,
    loadFileArgs
} from './midi.js';
import { elements, log, debugLog, formatTime, sleep } from './ui.js';
import { state } from './state.js';
import { registerSeenFile } from './storage.js';

const LOG_INITIAL_PACKETS = 3;
const PROGRESS_LOG_INTERVAL = 200;
const DURATION_ESTIMATE_PADDING_SEC = 60;
const BYTES_PER_KB = 1024;
const MAX_PROGRESS_PCT = 99;
const PROGRESS_DOTS_CYCLE = 3;
const DELAY_AFTER_CONNECT_MS = 300;
const DELAY_AFTER_GREETING_MS = 150;
const DELAY_SESSION_INIT_MS = 2000;
const DELAY_STOP_BEFORE_SEEK_MS = 100;
const RECONNECT_DELAY_MS = 2000;
const MAX_RECONNECT_ATTEMPTS = 5;

/**
 * Send BLE packet with debug logging
 * @param {Uint8Array} packet - Framed BLE MIDI packet
 * @param {string} [label] - Optional label for debug
 */
async function bleSend(packet, label) {
    debugLog('TX', packet, label);
    await state.characteristic.writeValueWithoutResponse(packet);
}

// Preview sync functions - will be set by main.js
let onPreviewPlay = null;
let onPreviewPause = null;
let onPreviewSeek = null;
let onPreviewReset = null;
let onPositionUpdate = null;

export function setPreviewCallbacks(play, pause, seek, reset, position) {
    onPreviewPlay = play;
    onPreviewPause = pause;
    onPreviewSeek = seek;
    onPreviewReset = reset;
    onPositionUpdate = position;
}




/**
 * Handle incoming BLE notification
 * @param {Event} event - BLE characteristic value changed event
 */
export function handleNotification(event) {
    const data = new Uint8Array(event.target.value.buffer);
    const pktType = data[0];
    const payload = data.slice(1);

    // Debug log all incoming packets (skip DATA_CONT to avoid flooding)
    if (pktType !== PKT.DATA_CONT) {
        debugLog('RX', data);
    }

    if (pktType === PKT.DATA_FIRST) {
        state.packets.push({ type: PKT.DATA_FIRST, payload });
        if (state.packets.length <= LOG_INITIAL_PACKETS) log(`DATA_FIRST: ${payload.length}b`);

    } else if (pktType === PKT.DATA_CONT) {
        state.packets.push({ type: PKT.DATA_CONT, payload });
        if (state.packets.length % PROGRESS_LOG_INTERVAL === 0) logTransferProgress();

    } else if (pktType === PKT.MIDI) {
        handleMidiPacket(data);
    }
}

/** Log transfer progress every 200 packets */
function logTransferProgress() {
    const totalBytes = state.packets.reduce((sum, p) => sum + p.payload.length, 0);
    const kb = Math.round(totalBytes / BYTES_PER_KB);
    const estTotal = state.tp7FileDuration > 0 ? Math.round(state.tp7FileDuration * ADPCM.BYTES_PER_SEC) : 0;
    const pct = estTotal > 0 ? Math.min(MAX_PROGRESS_PCT, Math.round(totalBytes / estTotal * 100)) : 0;
    const pctStr = pct > 0 ? `${pct}% ` : '';
    const dots = '.'.repeat((Math.floor(state.packets.length / PROGRESS_LOG_INTERVAL) % PROGRESS_DOTS_CYCLE) + 1);
    elements.transferBtn.textContent = `${pctStr}${kb}KB${dots}`;
    log(`Transfer: ${pctStr}(${kb}KB)`);
}

/**
 * Route incoming MIDI packet to the appropriate handler
 * MIDI packets contain product-specific commands wrapped in 0x7F
 */
function handleMidiPacket(data) {
    // Scan for command byte inside the packet (skip BLE header, leave tail margin)
    for (let i = BLE_MIDI.HEADER_SIZE; i < data.length - BLE_MIDI.MIN_CMD_TAIL; i++) {
        const command = data[i];

        if (command === CMD.TRACK_EVENT && isProductCmd(data, i)) {
            handleTrackEvent(data, i);
            return;
        }
        if (command === CMD.POSITION_EVENT && isProductCmd(data, i)) {
            handlePositionEvent(data, i);
            return;
        }
        if (command === CMD.PLAYBACK_STATE && isProductCmd(data, i)) {
            const val = readFirstDataByte(data, i);
            if (val !== null) {
                state.tp7Playing = (val === 1);
                elements.tp7PlayBtn.textContent = state.tp7Playing ? '⏸' : '▶';
                log(`TP-7: ${state.tp7Playing ? 'Playing' : 'Stopped'}`);
                if (state.tp7Playing) {
                    if (onPreviewPlay) onPreviewPlay();
                } else {
                    if (onPreviewPause) onPreviewPause();
                }
            }
            return;
        }
        if (command === CMD.SESSION_ACTIVE && isProductCmd(data, i)) {
            const val = readFirstDataByte(data, i);
            if (val !== null) log(`Session: ${val === 1 ? 'active' : 'inactive'}`);
            return;
        }
        if (command === CMD.RECORDING_STATE && isProductCmd(data, i)) {
            const val = readFirstDataByte(data, i);
            if (val !== null) {
                state.tp7Recording = (val === 1);
                log(`Recording: ${state.tp7Recording ? 'yes' : 'no'}`);
                elements.tp7RecBtn.classList.toggle('active', state.tp7Recording);
                if (state.tp7Recording) {
                    // Reset player state for new recording
                    if (state.tp7Playing) {
                        state.tp7Playing = false;
                        elements.tp7PlayBtn.textContent = '▶';
                        if (onPreviewPause) onPreviewPause();
                    }
                    state.tp7CurrentPosition = 0;
                    state.tp7FileDuration = 0;
                    elements.tp7Current.textContent = '0:00';
                    elements.tp7Duration.textContent = 'REC';
                    elements.tp7Seek.value = 0;
                    elements.tp7Seek.disabled = true;
                    elements.tp7StopBtn.disabled = true;
                } else {
                    elements.tp7Seek.disabled = false;
                    elements.tp7StopBtn.disabled = false;
                }
            }
            return;
        }
        if (command === CMD.AUDIO_COMPLETE) {
            log('Audio transfer complete signal received');
            return;
        }
    }

    // Check for GREETING response (top-level TE command, not wrapped in 0x7F)
    handleGreetingResponse(data);
}

/** Parse TRACK_EVENT: file metadata (sample rate, duration, date, filename) */
function handleTrackEvent(data, cmdIdx) {
    const msbIdx = cmdIdx - 1;
    if (!isDataByte(data[msbIdx])) return;

    const packed = extractDataBytes(data, msbIdx);
    const unpacked = midi7bitUnpack(packed);
    if (unpacked.length < TRACK_EVT.MIN_SIZE || unpacked[0] !== CMD.TRACK_EVENT) return;

    // Metadata
    state.tp7SampleRate = readUint32LE(unpacked, TRACK_EVT.SAMPLE_RATE);
    state.tp7NumFrames = readUint32LE(unpacked, TRACK_EVT.NUM_FRAMES);
    state.tp7NumTracks = unpacked[TRACK_EVT.NUM_TRACKS];
    state.tp7FileDuration = state.tp7SampleRate > 0 ? state.tp7NumFrames / state.tp7SampleRate : 0;

    const d = TRACK_EVT.DATE;
    state.tp7RecordDate = new Date(
        TRACK_EVT.FAT_YEAR_OFFSET + unpacked[d], unpacked[d + 1], unpacked[d + 2],
        unpacked[d + 3], unpacked[d + 4], unpacked[d + 5]
    );

    if (state.tp7FileDuration > 0) {
        elements.tp7Duration.textContent = formatTime(state.tp7FileDuration);
    }
    updateTrackMeta();

    // Folder + filename from unpacked bytes (no 7-bit encoding artifacts)
    const pathParts = new TextDecoder()
        .decode(new Uint8Array(unpacked.slice(TRACK_EVT.MIN_SIZE)))
        .split('\0').filter(Boolean);
    if (pathParts.length < 2) return;

    const folder = pathParts[0];
    const file = pathParts[pathParts.length - 1];

    // Detect mode from folder
    if (folder === 'recordings' || folder === 'library') {
        if (state.tp7Mode !== folder) {
            state.tp7Mode = folder;
            log(`Mode: ${folder}`);
        }
    }

    // Raw path bytes for file transfer (7-bit encoding intact)
    const rawBytes = extractDataBytes(data, cmdIdx + 1, false);
    const rawStr = new TextDecoder().decode(new Uint8Array(rawBytes));
    const folderStart = rawStr.indexOf(folder.slice(0, 5));
    if (folderStart >= 0) {
        state.pathBytes = rawBytes.slice(folderStart);
    }

    const filename = folder + '/' + file;

    if (state.currentFilename && state.currentFilename !== filename) {
        resetTrackState();
    }

    state.currentFilename = filename;
    registerSeenFile(filename, {
        date: state.tp7RecordDate?.toISOString() || null,
        duration: state.tp7FileDuration,
        sampleRate: state.tp7SampleRate,
        numTracks: state.tp7NumTracks
    });
    log(`File: ${filename}`, 'success');
    elements.filenameEl.textContent = filename;
    elements.trackSection.classList.remove('hidden');
    updateButtonStates();
}

/** Reset state when user switches to a different track on TP-7 */
function resetTrackState() {
    state.transferredSamples = null;
    state.transferredFilename = null;
    state.lastWavBlob = null;
    state.words = [];
    if (elements.previewBtn) {
        elements.previewBtn.disabled = true;
        elements.previewBtn.textContent = '🔇';
        elements.previewBtn.classList.remove('playing');
    }
    if (elements.resultSection) elements.resultSection.classList.add('hidden');
    if (elements.tp7Words) elements.tp7Words.innerHTML = '';
    if (onPreviewReset) onPreviewReset();
    log('Track changed, preview reset');
}

/** Parse POSITION_EVENT: current playback position in milliseconds */
function handlePositionEvent(data, cmdIdx) {
    const msbByte = data[cmdIdx - 1];
    const posBytes = collectDataBytes(data, cmdIdx, 4);
    if (posBytes.length < 4) return;

    const ms = decodeInlineMsbLE32(msbByte, posBytes);
    const seconds = ms / 1000;
    state.tp7CurrentPosition = seconds;

    if (state.tp7Recording) {
        // During recording, show live recording time
        elements.tp7Current.textContent = formatTime(seconds);
        return;
    }

    // Estimate duration if unknown (file was already playing when we connected)
    if (state.tp7FileDuration <= 0 && seconds > 1) {
        state.tp7FileDuration = seconds + DURATION_ESTIMATE_PADDING_SEC;
        elements.tp7Duration.textContent = '~' + formatTime(state.tp7FileDuration);
    }

    if (!state.sliderDragging) {
        elements.tp7Current.textContent = formatTime(seconds);
        if (state.tp7FileDuration > 0) {
            const pct = Math.min(100, (seconds / state.tp7FileDuration) * 100);
            elements.tp7Seek.value = pct;
        }
    }

    if (onPositionUpdate) onPositionUpdate(seconds);
}

/** Parse GREETING response: device info as semicolon-delimited key:value pairs */
function handleGreetingResponse(data) {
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

            const parts = [];
            if (info.product) parts.push(`product: ${info.product}`);
            if (info.sw_version) parts.push(`fw: ${info.sw_version}`);
            if (info.os_version && info.os_version !== info.sw_version) parts.push(`os: ${info.os_version}`);
            if (info.mode) parts.push(`mode: ${info.mode}`);
            if (info.sku) parts.push(`sku: ${info.sku}`);
            if (elements.deviceInfoEl && parts.length > 0) {
                elements.deviceInfoEl.textContent = parts.join(' · ');
                elements.deviceInfoSection.classList.remove('hidden');
            }
            break;
        }
    }
}


/**
 * Connect to TP-7 device via BLE
 */
export async function connect() {
    try {
        log('Scanning for TP-7...');
        state.bleDevice = await navigator.bluetooth.requestDevice({
            filters: [{ namePrefix: 'TP-7' }],
            optionalServices: [TE_CUSTOM_SERVICE]
        });

        state.bleDevice.addEventListener('gattserverdisconnected', onDisconnected);

        log('Connecting...');
        const server = await state.bleDevice.gatt.connect();

        const service = await server.getPrimaryService(TE_CUSTOM_SERVICE);
        state.characteristic = await service.getCharacteristic(TE_CHARACTERISTIC);

        await state.characteristic.startNotifications();
        state.characteristic.addEventListener('characteristicvaluechanged', handleNotification);

        log(`Connected to ${state.bleDevice.name}`, 'success');
        elements.statusEl.classList.add('connected');
        elements.statusText.textContent = `Connected: ${state.bleDevice.name}`;
        elements.connectBtn.classList.add('hidden');
        elements.disconnectBtn.classList.remove('hidden');
        elements.trackSection.classList.remove('hidden');
        if (elements.transcribeAllBtn) elements.transcribeAllBtn.disabled = false;
        if (elements.browserSection) elements.browserSection.classList.remove('hidden');

        await sleep(DELAY_AFTER_CONNECT_MS);

        // Send GREETING first (official app pattern)
        log('Sending greeting...');
        await bleSend(frame(greeting(nextRid())), 'GREETING');

        await sleep(DELAY_AFTER_GREETING_MS);

        // Then START_SESSION
        log('Starting session...');
        await bleSend(frame(cmd(CMD.START_SESSION, nextRid())), 'START_SESSION');

        await sleep(DELAY_SESSION_INIT_MS);

        if (state.pathBytes) {
            updateButtonStates();
        } else {
            log('No file detected. Select a recording on TP-7.', 'error');
        }

    } catch (err) {
        console.error('Connect error:', err);
        log(`Error: ${err?.message || String(err)}`, 'error');
    }
}

let intentionalDisconnect = false;

/**
 * Handle BLE disconnection
 */
export function onDisconnected() {
    log('Disconnected');
    elements.statusEl.classList.remove('connected');
    elements.statusText.textContent = 'Disconnected';
    elements.connectBtn.classList.remove('hidden');
    elements.disconnectBtn.classList.add('hidden');
    elements.transferBtn.disabled = true;
    elements.transcribeBtn.disabled = !state.transferredSamples;
    if (elements.transcribeAllBtn) elements.transcribeAllBtn.disabled = true;
    state.characteristic = null;
    state.tp7Playing = false;
    state.tp7Recording = false;
    elements.tp7PlayBtn.textContent = '▶';
    elements.tp7RecBtn.classList.remove('active');
    if (onPreviewPause) onPreviewPause();
    if (elements.deviceInfoSection) elements.deviceInfoSection.classList.add('hidden');

    // Keep track section, metadata, and filename visible if we have transferred audio
    if (!state.transferredSamples) {
        elements.trackSection.classList.add('hidden');
        state.tp7Mode = null;
        state.tp7SampleRate = 0;
        state.tp7NumFrames = 0;
        state.tp7NumTracks = 0;
        state.tp7RecordDate = null;
        if (elements.trackMetaEl) elements.trackMetaEl.textContent = '';
    }

    // Auto-reconnect if disconnect was not intentional
    if (!intentionalDisconnect && state.bleDevice) {
        attemptReconnect();
    }
    intentionalDisconnect = false;
}

/**
 * Attempt to reconnect to previously paired device
 */
async function attemptReconnect() {
    for (let i = 1; i <= MAX_RECONNECT_ATTEMPTS; i++) {
        log(`Reconnecting (${i}/${MAX_RECONNECT_ATTEMPTS})...`);
        elements.statusText.textContent = `Reconnecting (${i}/${MAX_RECONNECT_ATTEMPTS})...`;
        await sleep(RECONNECT_DELAY_MS);

        if (!state.bleDevice || intentionalDisconnect) return;

        try {
            const server = await state.bleDevice.gatt.connect();
            const service = await server.getPrimaryService(TE_CUSTOM_SERVICE);
            state.characteristic = await service.getCharacteristic(TE_CHARACTERISTIC);

            await state.characteristic.startNotifications();
            state.characteristic.addEventListener('characteristicvaluechanged', handleNotification);

            log(`Reconnected to ${state.bleDevice.name}`, 'success');
            elements.statusEl.classList.add('connected');
            elements.statusText.textContent = `Connected: ${state.bleDevice.name}`;
            elements.connectBtn.classList.add('hidden');
            elements.disconnectBtn.classList.remove('hidden');
            elements.trackSection.classList.remove('hidden');
            if (elements.transcribeAllBtn) elements.transcribeAllBtn.disabled = false;
            if (elements.browserSection) elements.browserSection.classList.remove('hidden');

            await sleep(DELAY_AFTER_CONNECT_MS);
            await bleSend(frame(greeting(nextRid())), 'GREETING');
            await sleep(DELAY_AFTER_GREETING_MS);
            await bleSend(frame(cmd(CMD.START_SESSION, nextRid())), 'START_SESSION');
            await sleep(DELAY_SESSION_INIT_MS);

            if (state.pathBytes) updateButtonStates();
            return;
        } catch (err) {
            log(`Reconnect attempt ${i} failed: ${err.message}`, 'error');
        }
    }
    log('Auto-reconnect failed. Click Connect to retry.', 'error');
    elements.statusText.textContent = 'Disconnected';
}

/**
 * Update track metadata display
 */
function updateTrackMeta() {
    if (!elements.trackMetaEl) return;
    const parts = [];
    if (state.tp7RecordDate) {
        const d = state.tp7RecordDate;
        const dateStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        const timeStr = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
        parts.push(`${dateStr} ${timeStr}`);
    }
    if (state.tp7NumTracks > 0) {
        parts.push(`${state.tp7NumTracks} track${state.tp7NumTracks > 1 ? 's' : ''}`);
    }
    if (state.tp7SampleRate > 0) {
        parts.push(`${state.tp7SampleRate / 1000}kHz`);
    }
    elements.trackMetaEl.textContent = parts.join(' · ');
}

/**
 * Update transfer/transcribe button states
 */
export function updateButtonStates() {
    const canTransfer = state.pathBytes && state.currentFilename !== state.transferredFilename;
    elements.transferBtn.disabled = !canTransfer;
    elements.transcribeBtn.disabled = !state.transferredSamples;

    if (canTransfer) {
        elements.transferBtn.textContent = 'Transfer';
    } else if (state.transferredFilename === state.currentFilename) {
        elements.transferBtn.textContent = 'Transferred';
    }
}

/**
 * Disconnect from TP-7 device
 */
export function disconnect() {
    intentionalDisconnect = true;
    if (state.bleDevice && state.bleDevice.gatt.connected) {
        state.bleDevice.gatt.disconnect();
    }
}

/**
 * Start playback on TP-7 (or preview-only when disconnected)
 */
export async function tp7Play() {
    if (state.characteristic) {
        await bleSend(frame(cmd(CMD.START_PLAYBACK, nextRid())), 'START_PLAYBACK');
    }
    state.tp7Playing = true;
    elements.tp7PlayBtn.textContent = '⏸';
    if (onPreviewPlay) onPreviewPlay();
}

/**
 * Pause playback on TP-7 (or preview-only when disconnected)
 */
export async function tp7Pause() {
    if (state.characteristic) {
        await bleSend(frame(cmd(CMD.STOP_PLAYBACK, nextRid())), 'STOP_PLAYBACK');
    }
    state.tp7Playing = false;
    elements.tp7PlayBtn.textContent = '▶';
    if (onPreviewPause) onPreviewPause();
}

/**
 * Stop playback and reset position on TP-7
 */
export async function tp7Stop() {
    if (state.characteristic) {
        await bleSend(frame(cmd(CMD.STOP_PLAYBACK, nextRid())), 'STOP_PLAYBACK');
    }
    state.tp7Playing = false;
    elements.tp7PlayBtn.textContent = '▶';
    if (onPreviewPause) onPreviewPause();

    if (state.characteristic) {
        await sleep(DELAY_STOP_BEFORE_SEEK_MS);
        await tp7SeekTo(0);
    }
    state.tp7CurrentPosition = 0;
    elements.tp7Current.textContent = '0:00';
    elements.tp7Seek.value = 0;
    if (onPreviewSeek) onPreviewSeek(0);
}

/**
 * Seek to position on TP-7
 * @param {number} seconds - Position in seconds
 */
export async function tp7SeekTo(seconds) {
    if (!state.characteristic) return;
    const { msb, args } = encodeInlineMsbLE32(Math.floor(seconds * 1000));
    log(`Seek: ${formatTime(seconds)}`);
    await bleSend(frame(cmdWithMsb(CMD.SET_POSITION, nextRid(), msb, args)), 'SET_POSITION');

    state.tp7CurrentPosition = seconds;
    elements.tp7Current.textContent = formatTime(seconds);
    if (state.tp7FileDuration > 0) {
        elements.tp7Seek.value = (seconds / state.tp7FileDuration) * 100;
    }
    if (onPreviewSeek) onPreviewSeek(seconds);
}

/**
 * Load a specific file on TP-7
 * @param {string} folder - Folder name ("recordings" or "library")
 * @param {string} filename - File name (e.g. "2026-02-05_174950_000.wav")
 */
export async function tp7LoadFile(folder, filename) {
    if (!state.characteristic) return;
    log(`Loading: ${folder}/${filename}`);
    await bleSend(frame(cmd(CMD.LOAD_FILE, nextRid(), loadFileArgs(folder, filename))), 'LOAD_FILE');
}

/**
 * Refresh track info from TP-7
 */
export async function refreshTrack() {
    if (!state.characteristic) return;

    state.pathBytes = null;
    state.currentFilename = null;
    elements.filenameEl.textContent = '-';
    state.tp7FileDuration = 0;
    state.tp7NumFrames = 0;
    state.tp7SampleRate = 0;
    state.tp7NumTracks = 0;
    state.tp7RecordDate = null;
    state.tp7CurrentPosition = 0;
    elements.tp7Duration.textContent = '--:--';
    elements.tp7Current.textContent = '0:00';
    elements.tp7Seek.value = 0;
    elements.transferBtn.disabled = true;
    if (elements.trackMetaEl) elements.trackMetaEl.textContent = '';

    log('Refreshing...');
    await bleSend(frame(cmd(CMD.START_SESSION, nextRid())), 'START_SESSION');

    await sleep(DELAY_SESSION_INIT_MS);

    if (state.pathBytes) {
        updateButtonStates();
        log('Refreshed', 'success');
    } else {
        log('No file detected', 'error');
    }
}
