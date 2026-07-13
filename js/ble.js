// BLE Connection and TP-7 Communication
// ======================================

import { TE_CUSTOM_SERVICE, TE_CHARACTERISTIC, CMD, PKT, ADPCM } from './lib/constants.js';
import {
    frame, cmd, cmdWithMsb, greeting, nextRid,
    encodeInlineMsbLE32, loadFileArgs
} from './lib/midi.js';
import { parsePacket } from './lib/protocol.js';
import { elements, log, debugLog, formatTime, sleep, updateAudioToggles } from './ui.js';
import { state } from './state.js';
import { registerSeenFile, loadTranscriptions } from './storage.js';
import { displaySavedTranscription } from './transcribe.js';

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

/**
 * Send a SysEx message over the active transport.
 * BLE wraps it in a BLE-MIDI packet frame; USB MIDI sends the raw SysEx.
 * @param {Uint8Array} sysex - Complete SysEx message (F0..F7)
 * @param {string} [label] - Optional label for debug
 */
export async function sendSysex(sysex, label) {
    if (state.transport === 'usb') {
        debugLog('TX', sysex, label);
        state.usbOutput.send(Array.from(sysex));
        return;
    }
    await bleSend(frame(sysex), label);
}

// Preview sync functions - will be set by main.js
let onPreviewPlay = null;
let onPreviewPause = null;
let onPreviewSeek = null;
let onPreviewReset = null;
let onPositionUpdate = null;
let onFileListRefresh = null;
let intentionalDisconnect = false;
let reconnecting = false;
let reconnectToken = 0;

export function setFileListRefreshCallback(fn) { onFileListRefresh = fn; }

export function setPreviewCallbacks(play, pause, seek, reset, position) {
    onPreviewPlay = play;
    onPreviewPause = pause;
    onPreviewSeek = seek;
    onPreviewReset = reset;
    onPositionUpdate = position;
}

function cancelReconnect() {
    reconnectToken++;
}

function reconnectWasCancelled(token) {
    return token !== reconnectToken;
}

function setConnectButtonAvailable(available) {
    elements.connectBtn.disabled = !available;
    elements.connectBtn.classList.toggle('hidden', !available);
}




/**
 * Handle incoming BLE notification
 * Delegates parsing to lib/protocol.js, applies results to DOM/state here.
 * @param {Event} event - BLE characteristic value changed event
 */
export function handleNotification(event) {
    handleIncoming(new Uint8Array(event.target.value.buffer));
}

/**
 * Apply an incoming packet (BLE notification or USB MIDI message) to state/DOM.
 * Transport-agnostic: USB callers reshape raw SysEx via wrapMidiMessage() first.
 * @param {Uint8Array} data - Packet shaped like a BLE MIDI notification
 */
export function handleIncoming(data) {
    const evt = parsePacket(data);

    // Debug log incoming packets, but skip audio data to avoid flooding
    // (BLE sends it as DATA_CONT; USB as AUDIO_DATA → parsed type 'audio_block').
    if (data[0] !== PKT.DATA_CONT && evt?.type !== 'audio_block') {
        debugLog('RX', data);
    }

    if (!evt) return;

    switch (evt.type) {
        case 'data_first':
            state.packets.push({ type: PKT.DATA_FIRST, payload: evt.payload });
            if (state.packets.length <= LOG_INITIAL_PACKETS) log(`DATA_FIRST: ${evt.payload.length}b`);
            break;
        case 'data_cont':
            state.packets.push({ type: PKT.DATA_CONT, payload: evt.payload });
            if (state.packets.length % PROGRESS_LOG_INTERVAL === 0) logTransferProgress();
            break;
        case 'audio_block':
            // USB MIDI: each AUDIO_DATA SysEx is a self-contained ADPCM block.
            state.packets.push({ type: 'audio_block', payload: evt.payload });
            if (state.packets.length % PROGRESS_LOG_INTERVAL === 0) logTransferProgress();
            break;
        case 'track_event':
            applyTrackEvent(evt);
            break;
        case 'position':
            applyPositionEvent(evt);
            break;
        case 'playback_state':
            applyPlaybackState(evt);
            break;
        case 'session_active':
            log(`Session: ${evt.active ? 'active' : 'inactive'}`);
            break;
        case 'recording_state':
            applyRecordingState(evt);
            break;
        case 'audio_complete':
            state.audioComplete = true;
            log('Audio transfer complete signal received');
            break;
        case 'greeting':
            applyGreeting(evt);
            break;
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

/** Apply parsed TRACK_EVENT to state and DOM */
function applyTrackEvent(evt) {
    state.tp7SampleRate = evt.sampleRate;
    state.tp7NumFrames = evt.numFrames;
    state.tp7NumTracks = evt.numTracks;
    state.tp7FileDuration = evt.duration;
    state.tp7RecordDate = evt.date;

    if (state.tp7FileDuration > 0) {
        elements.tp7Duration.textContent = formatTime(state.tp7FileDuration);
    }
    updateTrackMeta();

    // Detect mode from folder
    if (evt.folder === 'recordings' || evt.folder === 'library') {
        if (state.tp7Mode !== evt.folder) {
            state.tp7Mode = evt.folder;
            log(`Mode: ${evt.folder}`);
        }
    }

    if (evt.pathBytes.length > 0) {
        state.pathBytes = evt.pathBytes;
    }

    const filename = evt.folder + '/' + evt.filename;
    const isNewFile = state.currentFilename !== filename;

    if (state.currentFilename && isNewFile) {
        resetTrackState();
    }

    state.currentFilename = filename;
    if (isNewFile && evt.numTracks > 1) {
        log(`Note: this recording has ${evt.numTracks} tracks; only track 1 is transferred.`);
    }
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

    // Auto-load saved transcription if available + refresh file list highlight
    loadTranscriptions().then(all => {
        if (state.currentFilename !== filename) return;
        if (all[filename]?.text) {
            displaySavedTranscription(all[filename]);
            log(`Loaded saved transcription`);
        }
        if (onFileListRefresh) onFileListRefresh();
    });
}

/** Reset state when user switches to a different track on TP-7 */
function resetTrackState() {
    state.transferredSamples = null;
    state.transferredFilename = null;
    state.lastWavBlob = null;
    state.words = [];
    elements.downloadBtn.disabled = true;
    state.previewEnabled = false;
    state.tp7DeviceMuted = false;
    updateAudioToggles();
    if (elements.resultSection) elements.resultSection.classList.add('hidden');
    if (elements.tp7Words) elements.tp7Words.innerHTML = '';
    if (onPreviewReset) onPreviewReset();
    log('Track changed, preview reset');
}

/** Apply parsed POSITION_EVENT to state and DOM */
function applyPositionEvent(evt) {
    // Note: we do NOT bail when muted — position events carry the ring's scrub/hold,
    // which must still steer the browser preview (see preview-controller syncPosition).
    state.tp7CurrentPosition = evt.seconds;

    if (state.tp7Recording) {
        elements.tp7Current.textContent = formatTime(evt.seconds);
        return;
    }

    // Estimate duration if unknown (file was already playing when we connected)
    if (state.tp7FileDuration <= 0 && evt.seconds > 1) {
        state.tp7FileDuration = evt.seconds + DURATION_ESTIMATE_PADDING_SEC;
        elements.tp7Duration.textContent = '~' + formatTime(state.tp7FileDuration);
    }

    if (!state.sliderDragging) {
        elements.tp7Current.textContent = formatTime(evt.seconds);
        if (state.tp7FileDuration > 0) {
            const pct = Math.min(100, (evt.seconds / state.tp7FileDuration) * 100);
            elements.tp7Seek.value = pct;
        }
    }

    if (onPositionUpdate) onPositionUpdate(evt.seconds);
}

/** Apply parsed PLAYBACK_STATE to state and DOM */
function applyPlaybackState(evt) {
    // Muted: ignore the device's own play/stop (incl. our mute STOP) — preview is the player.
    if (state.tp7DeviceMuted) return;
    state.tp7Playing = evt.playing;
    elements.tp7PlayBtn.textContent = state.tp7Playing ? '⏸' : '▶';
    log(`TP-7: ${state.tp7Playing ? 'Playing' : 'Stopped'}`);
    if (state.tp7Playing) {
        if (onPreviewPlay) onPreviewPlay();
    } else {
        if (onPreviewPause) onPreviewPause();
    }
}

/** Apply parsed RECORDING_STATE to state and DOM */
function applyRecordingState(evt) {
    state.tp7Recording = evt.recording;
    log(`Recording: ${state.tp7Recording ? 'yes' : 'no'}`);
    elements.tp7RecBtn.classList.toggle('active', state.tp7Recording);
    if (state.tp7Recording) {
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

/** Apply parsed GREETING response to DOM */
function applyGreeting(evt) {
    const info = evt.info;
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
}


/**
 * Apply the "connected" UI state. Shared by BLE connect() and USB connectUsb().
 * @param {string} name - Device name to show in the status line
 * @param {string} transportLabel - Human-readable transport label
 */
export function applyConnectedUI(name, transportLabel = 'Bluetooth') {
    log(`Connected to ${name}`, 'success');
    elements.statusEl.classList.add('connected');
    elements.statusText.textContent = `Connected via ${transportLabel}: ${name}`;
    setConnectButtonAvailable(false);
    elements.connectBtn.disabled = false;
    elements.disconnectBtn.classList.remove('hidden');
    elements.trackSection.classList.remove('hidden');
    if (elements.transcribeAllBtn) elements.transcribeAllBtn.disabled = false;
    if (elements.browserSection) elements.browserSection.classList.remove('hidden');
}

/**
 * Connect to TP-7 device via BLE
 */
export async function connect() {
    cancelReconnect();
    intentionalDisconnect = false;
    state.transport = 'ble';
    setConnectButtonAvailable(false);
    try {
        log('Scanning for TP-7...');
        state.bleDevice = await navigator.bluetooth.requestDevice({
            filters: [{ namePrefix: 'TP-7' }],
            optionalServices: [TE_CUSTOM_SERVICE]
        });

        state.bleDevice.removeEventListener('gattserverdisconnected', onDisconnected);
        state.bleDevice.addEventListener('gattserverdisconnected', onDisconnected);

        log('Connecting...');
        const server = await state.bleDevice.gatt.connect();

        const service = await server.getPrimaryService(TE_CUSTOM_SERVICE);
        state.characteristic = await service.getCharacteristic(TE_CHARACTERISTIC);

        await state.characteristic.startNotifications();
        state.characteristic.removeEventListener('characteristicvaluechanged', handleNotification);
        state.characteristic.addEventListener('characteristicvaluechanged', handleNotification);

        await sleep(DELAY_AFTER_CONNECT_MS);

        // Send GREETING first (official app pattern)
        log('Sending greeting...');
        await bleSend(frame(greeting(nextRid())), 'GREETING');

        await sleep(DELAY_AFTER_GREETING_MS);

        // Then START_SESSION
        log('Starting session...');
        await bleSend(frame(cmd(CMD.START_SESSION, nextRid())), 'START_SESSION');

        // Handshake succeeded — only now show the connected UI
        applyConnectedUI(state.bleDevice.name);

        await sleep(DELAY_SESSION_INIT_MS);

        if (state.pathBytes) {
            updateButtonStates();
        } else {
            log('No file detected. Select a recording on TP-7.', 'error');
        }

    } catch (err) {
        console.error('Connect error:', err);
        log(`Error: ${err?.message || String(err)}`, 'error');
        // Tear down the half-open connection so status/buttons stay consistent
        // (onDisconnected resets the UI; intentional flag suppresses auto-reconnect).
        if (state.bleDevice?.gatt?.connected) {
            intentionalDisconnect = true;
            state.bleDevice.gatt.disconnect();
        }
        setConnectButtonAvailable(true);
    }
}

/**
 * Handle BLE disconnection
 */
export function onDisconnected() {
    log('Disconnected');
    elements.statusEl.classList.remove('connected');
    elements.statusText.textContent = 'Disconnected';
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

    state.pathBytes = null;

    // Auto-reconnect if disconnect was not intentional
    const shouldReconnect = state.transport === 'ble' && !intentionalDisconnect && state.bleDevice;
    setConnectButtonAvailable(!shouldReconnect);
    if (shouldReconnect && !reconnecting) {
        attemptReconnect();
    }
    intentionalDisconnect = false;
}

/**
 * Attempt to reconnect to previously paired device
 */
async function attemptReconnect() {
    if (reconnecting) return;
    reconnecting = true;
    const token = reconnectToken;
    setConnectButtonAvailable(false);
    try {
        for (let i = 1; i <= MAX_RECONNECT_ATTEMPTS; i++) {
            log(`Reconnecting (${i}/${MAX_RECONNECT_ATTEMPTS})...`);
            elements.statusText.textContent = `Reconnecting (${i}/${MAX_RECONNECT_ATTEMPTS})...`;
            await sleep(RECONNECT_DELAY_MS);

            if (reconnectWasCancelled(token) || !state.bleDevice || intentionalDisconnect) return;

            try {
                const server = await state.bleDevice.gatt.connect();
                if (reconnectWasCancelled(token)) return;
                const service = await server.getPrimaryService(TE_CUSTOM_SERVICE);
                state.characteristic = await service.getCharacteristic(TE_CHARACTERISTIC);

                await state.characteristic.startNotifications();
                if (reconnectWasCancelled(token)) return;
                state.characteristic.removeEventListener('characteristicvaluechanged', handleNotification);
                state.characteristic.addEventListener('characteristicvaluechanged', handleNotification);

                await sleep(DELAY_AFTER_CONNECT_MS);
                if (reconnectWasCancelled(token)) return;
                await bleSend(frame(greeting(nextRid())), 'GREETING');
                await sleep(DELAY_AFTER_GREETING_MS);
                if (reconnectWasCancelled(token)) return;
                await bleSend(frame(cmd(CMD.START_SESSION, nextRid())), 'START_SESSION');

                // Handshake succeeded — only now show the connected UI
                log(`Reconnected to ${state.bleDevice.name}`, 'success');
                applyConnectedUI(state.bleDevice.name, 'Bluetooth');

                await sleep(DELAY_SESSION_INIT_MS);
                if (reconnectWasCancelled(token)) return;

                if (state.pathBytes) updateButtonStates();
                return;
            } catch (err) {
                log(`Reconnect attempt ${i} failed: ${err.message}`, 'error');
            }
        }
        log('Auto-reconnect failed. Click Connect to retry.', 'error');
        elements.statusText.textContent = 'Disconnected';
        setConnectButtonAvailable(true);
    } finally {
        reconnecting = false;
    }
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
    if (state.transport === 'usb') {
        teardownUsb();
        onDisconnected();  // bleDevice is null in USB mode → no auto-reconnect, just UI reset
        return;
    }
    cancelReconnect();
    intentionalDisconnect = true;
    if (state.bleDevice && state.bleDevice.gatt.connected) {
        state.bleDevice.gatt.disconnect();
    } else {
        intentionalDisconnect = false;
    }
}

/** Tear down a USB MIDI session: stop the device session, close ports, clear state. */
function teardownUsb() {
    // Best-effort STOP_SESSION so the TP-7 leaves APP mode. On a physical unplug
    // the send fails — swallow it, the ports are already gone.
    if (state.usbOutput) {
        try {
            state.usbOutput.send(Array.from(cmd(CMD.STOP_SESSION, nextRid())));
        } catch { /* port already gone */ }
    }
    if (state.usbInput) state.usbInput.onmidimessage = null;
    try { state.usbInput?.close?.()?.catch?.(() => {}); } catch { /* ignore */ }
    try { state.usbOutput?.close?.()?.catch?.(() => {}); } catch { /* ignore */ }
    state.usbInput = null;
    state.usbOutput = null;
    state.characteristic = null;
    state.transport = null;
}

// --- Session keepalive ---
// The TP-7 drops an idle session (~30s). During long transcription API calls
// nothing is sent, so the device disconnects mid-flow. main.js wraps the API
// request in startSessionKeepalive()/stopSessionKeepalive().

const KEEPALIVE_INTERVAL_MS = 10000;
let keepaliveTimer = null;

/**
 * Start a periodic benign GREETING ping over the active transport so the
 * device session doesn't time out. Safe to call repeatedly (restarts the
 * timer). Send errors are logged, never thrown.
 */
export function startSessionKeepalive() {
    stopSessionKeepalive();
    keepaliveTimer = setInterval(() => {
        if (!state.characteristic) return;  // not connected — skip, keep the timer
        sendSysex(greeting(nextRid()), 'KEEPALIVE')
            .catch(err => log(`Keepalive send failed: ${err?.message || String(err)}`, 'error'));
    }, KEEPALIVE_INTERVAL_MS);
}

/** Stop the session keepalive started by startSessionKeepalive(). */
export function stopSessionKeepalive() {
    if (keepaliveTimer) {
        clearInterval(keepaliveTimer);
        keepaliveTimer = null;
    }
}

/**
 * Start playback on TP-7 (or preview-only when disconnected)
 */
export async function tp7Play() {
    // When the player is muted we don't drive the device at all — it stays silent
    // and the browser preview is the sole player.
    if (state.characteristic && !state.tp7DeviceMuted) {
        await sendSysex(cmd(CMD.START_PLAYBACK, nextRid()), 'START_PLAYBACK');
    }
    state.tp7Playing = true;
    elements.tp7PlayBtn.textContent = '⏸';
    if (onPreviewPlay) onPreviewPlay();
}

/**
 * Pause playback on TP-7 (or preview-only when disconnected)
 */
export async function tp7Pause() {
    if (state.characteristic && !state.tp7DeviceMuted) {
        await sendSysex(cmd(CMD.STOP_PLAYBACK, nextRid()), 'STOP_PLAYBACK');
    }
    state.tp7Playing = false;
    elements.tp7PlayBtn.textContent = '▶';
    if (onPreviewPause) onPreviewPause();
}

/**
 * Stop playback and reset position on TP-7
 */
export async function tp7Stop() {
    if (state.characteristic && !state.tp7DeviceMuted) {
        await sendSysex(cmd(CMD.STOP_PLAYBACK, nextRid()), 'STOP_PLAYBACK');
    }
    state.tp7Playing = false;
    elements.tp7PlayBtn.textContent = '▶';
    if (onPreviewPause) onPreviewPause();

    if (state.characteristic && !state.tp7DeviceMuted) {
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
    if (state.characteristic && !state.tp7DeviceMuted) {
        const { msb, args } = encodeInlineMsbLE32(Math.floor(seconds * 1000));
        log(`Seek: ${formatTime(seconds)}`);
        await sendSysex(cmdWithMsb(CMD.SET_POSITION, nextRid(), msb, args), 'SET_POSITION');
    }

    state.tp7CurrentPosition = seconds;
    elements.tp7Current.textContent = formatTime(seconds);
    if (state.tp7FileDuration > 0) {
        elements.tp7Seek.value = (seconds / state.tp7FileDuration) * 100;
    }
    if (onPreviewSeek) onPreviewSeek(seconds);
}

/**
 * Mute/unmute the TP-7's own playback (the "player").
 *
 * The MUTE_TRACKS command's payload is undocumented and doesn't silence normal
 * single-file playback, so we mute reliably instead: while muted we never drive
 * device playback (Play/Pause/Stop/Seek skip the device — see those functions and
 * applyPlaybackState/applyPositionEvent), and the browser preview is the player.
 * Muting mid-playback stops the device immediately so it goes silent.
 * @param {boolean} muted - true to silence the device, false to restore
 */
export async function tp7MuteDevice(muted) {
    state.tp7DeviceMuted = muted;
    log(`TP-7 player ${muted ? 'muted' : 'unmuted'}`);
    updateAudioToggles();

    if (!state.characteristic || !state.tp7Playing) return;

    if (muted) {
        // Silence the device now but keep our transport "playing" (preview continues).
        await sendSysex(cmd(CMD.STOP_PLAYBACK, nextRid()), 'STOP_PLAYBACK');
    } else {
        // Resume the device from wherever the preview is now.
        await tp7SeekTo(state.tp7CurrentPosition);
        await sendSysex(cmd(CMD.START_PLAYBACK, nextRid()), 'START_PLAYBACK');
    }
}

/**
 * Load a specific file on TP-7
 * @param {string} folder - Folder name ("recordings" or "library")
 * @param {string} filename - File name (e.g. "2026-02-05_174950_000.wav")
 */
export async function tp7LoadFile(folder, filename) {
    if (!state.characteristic) return;
    log(`Loading: ${folder}/${filename}`);
    try {
        await sendSysex(cmd(CMD.LOAD_FILE, nextRid(), loadFileArgs(folder, filename)), 'LOAD_FILE');
    } catch (err) {
        log(`Load failed: ${err?.message || String(err)}`, 'error');
    }
}
