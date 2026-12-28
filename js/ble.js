// BLE Connection and TP-7 Communication
// ======================================

import { TE_CUSTOM_SERVICE, TE_CHARACTERISTIC, CMD, PKT } from './lib/constants.js';
import {
    frame, cmd, cmdWithMsb, greeting, nextRid,
    encodeInlineMsbLE32, loadFileArgs
} from './lib/midi.js';
import { parsePacket } from './lib/protocol.js';
import { elements, log, debugLog, formatTime, sleep, updateAudioToggles } from './ui.js';
import { state } from './state.js';
import { describeTake, registerSeenFile, loadTranscriptions } from './storage.js';
import { displaySavedTranscription, showStreaming } from './transcribe.js';

const DURATION_ESTIMATE_PADDING_SEC = 60;
const DELAY_AFTER_CONNECT_MS = 300;
const DELAY_SESSION_INIT_MS = 2000;
const DELAY_STOP_BEFORE_SEEK_MS = 100;
const RECONNECT_DELAY_MS = 2000;
const MAX_RECONNECT_ATTEMPTS = 5;

/**
 * Android's Bluetooth stack fails a GATT operation now and then, most often the first one after connecting,
 * with "GATT operation failed for unknown reason" (a NetworkError). The same call a moment later succeeds.
 * iOS and desktop do not show this, and other errors are not retried.
 */
async function gattRetry(operation, what) {
    for (let attempt = 1; ; attempt++) {
        try {
            return await operation();
        } catch (err) {
            // Chromium names this one NotSupportedError, so the message is checked too.
            if ((err?.name !== 'NetworkError' && !/unknown reason/.test(err?.message)) || attempt === 3) throw err;
            log(`Bluetooth ${what} failed (${err.message}), retrying`);
            await sleep(250 * attempt);
        }
    }
}

const SUBSCRIBE_TIMEOUT_MS = 1500; // a subscription that works answers within about 20 ms
const SUBSCRIBE_ATTEMPTS = 8;

/**
 * Connect and subscribe. On Android 17 (Brave, Chromium 159) the browser discovers services twice after
 * connecting and then, most of the time, never reports that the subscription went through, although the
 * phone's log shows the TP-7 accepted it: startNotifications() hangs or fails, nothing can be sent, and
 * the TP-7 hangs up some seconds later. Which way it goes is decided anew on every connection (measured
 * on a Pixel 7 Pro: the fifth one worked), so a subscription that stays silent is cut short and the
 * connection made again. The disconnect handler is off meanwhile: these drops are part of connecting.
 */
async function openPort(device) {
    device.removeEventListener('gattserverdisconnected', onDisconnected);
    try {
        for (let attempt = 1; ; attempt++) {
            const server = await gattRetry(() => device.gatt.connect(), 'connect');
            const service = await gattRetry(() => server.getPrimaryService(TE_CUSTOM_SERVICE), 'service lookup');
            const characteristic = await gattRetry(() => service.getCharacteristic(TE_CHARACTERISTIC), 'characteristic lookup');
            const subscribed = await Promise.race([
                characteristic.startNotifications().then(() => true, () => false),
                sleep(SUBSCRIBE_TIMEOUT_MS).then(() => false)]);
            if (subscribed && device.gatt.connected) return characteristic;
            if (attempt === SUBSCRIBE_ATTEMPTS) throw new Error('TP-7 did not confirm the Bluetooth subscription. Turn Bluetooth off and on and try again.');
            log(`Bluetooth subscription got no answer, connecting again (${attempt}/${SUBSCRIBE_ATTEMPTS - 1})`);
            device.gatt.disconnect();
            await sleep(500);
        }
    } finally {
        device.addEventListener('gattserverdisconnected', onDisconnected);
    }
}

// Characteristics that refused a write without response on this page.
const needsResponse = new WeakSet();

/**
 * Apple's Bluetooth stack accepts a "write without response" on any writable characteristic. Android refuses
 * it ("GATT operation failed for unknown reason") unless the characteristic declares that kind of write.
 * So: go by what the characteristic declares, and if a write without response is still refused, switch this
 * characteristic to writes with response for good.
 */
async function gattWrite(port, packet) {
    const declared = port.properties;
    const withResponse = needsResponse.has(port) || (declared && !declared.writeWithoutResponse && declared.write);
    if (withResponse) return port.writeValueWithResponse(packet);
    try {
        return await port.writeValueWithoutResponse(packet);
    } catch (err) {
        if (err?.name !== 'NetworkError' || !port.writeValueWithResponse) throw err;
        needsResponse.add(port);
        log('Bluetooth write without response refused, switching to writes with response');
        return port.writeValueWithResponse(packet);
    }
}

/**
 * Send BLE packet with debug logging
 * @param {Uint8Array} packet - Framed BLE MIDI packet
 * @param {string} [label] - Optional label for debug
 */
async function bleSend(packet, label, beforeSend) {
    const port = state.characteristic;
    const generation = state.connectionGeneration;
    const op = writes.then(() => {
        if (!port || port !== state.characteristic || generation !== state.connectionGeneration) {
            throw new Error('Bluetooth port changed');
        }
        if (beforeSend) beforeSend();
        debugLog('TX', packet, label);
        return gattRetry(() => gattWrite(port, packet), label || 'write');
    });
    writes = op.catch(() => {});
    await op;
}

/**
 * Send a SysEx message over the active transport.
 * BLE wraps it in a BLE-MIDI packet frame; USB MIDI sends the raw SysEx.
 * @param {Uint8Array} sysex - Complete SysEx message (F0..F7)
 * @param {string} [label] - Optional label for debug
 */
export async function sendSysex(sysex, label, beforeSend) {
    if (state.transport === 'usb') {
        if (beforeSend) beforeSend();
        debugLog('TX', sysex, label);
        state.usbOutput.send(Array.from(sysex));
        return;
    }
    await bleSend(frame(sysex), label, beforeSend);
}

let writes = Promise.resolve();
const pending = new Map();

// register the transaction before sendSysex because a USB sender can reply synchronously.
export function requestReply(payload, label, matches, timeout = 3500, followup = null) {
    const port = state.characteristic;
    const rid = (payload[6] & 31) << 7 | payload[7];
    if (!port || pending.has(rid)) {
        return Promise.reject(Object.assign(new Error(label + ' cannot start'), {sent: false}));
    }
    return new Promise((resolve, reject) => {
        let sent = false;
        let acknowledged = false;
        let observed = null;
        const timer = setTimeout(() => finish(null, new Error(label + ' was not confirmed')), timeout);
        function finish(result, error) {
            if (!pending.delete(rid)) return;
            clearTimeout(timer);
            if (error) {
                error.sent = sent;
                reject(error);
            } else resolve(result);
        }
        const request = {
            port, outer: payload[8],
            cancel() { finish(null, new Error(label + ' connection ended')); },
            reply(event) {
                if (!sent) return false;
                if (event.status) {
                    const error = new Error(label + ' refused (status ' + event.status + ')');
                    error.status = event.status;
                    finish(null, error);
                    return false;
                }
                if (!matches(event)) return false;
                acknowledged = true;
                if (!followup || observed) finish(observed || event);
                return true;
            },
            observe(event) {
                if (sent && followup && followup(event)) {
                    observed = event;
                    if (acknowledged) finish(event);
                }
            }
        };
        pending.set(rid, request);
        sendSysex(payload, label, () => {
            if (pending.get(rid) !== request) throw new Error(label + ' already expired');
            sent = true;
        }).catch(error => {
            if (pending.get(rid) === request) finish(null, error);
        });
    });
}

function cancelRequests() {
    for (const request of pending.values()) request.cancel();
}

export async function startSession() {
    state.sessionActive = false;
    state.connectionGeneration++;
    const ack = await requestReply(cmd(CMD.START_SESSION, nextRid()), 'START_SESSION',
        event => event.type === 'session_active');
    if (!ack.active) throw new Error('TP-7 session inactive');
}

function sendGreeting(label) {
    return requestReply(greeting(nextRid()), label, event => event.type === 'greeting');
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
    elements.transportSelect.disabled = !available;
    elements.connectBtn.disabled = !available;
    elements.connectBtn.classList.toggle('hidden', !available);
}


/**
 * Handle incoming BLE notification
 * Delegates parsing to lib/protocol.js, applies results to DOM/state here.
 * @param {Event} event - BLE characteristic value changed event
 */
export function handleNotification(event) {
    if (event.target !== state.characteristic) return;
    const view = event.target.value;
    handleIncoming(new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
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

    if (evt.reply) {
        const request = pending.get(evt.rid);
        if (!request || request.port !== state.characteristic || request.outer !== evt.outer ||
            !request.reply(evt)) return;
    } else {
        // Only the reply to START_SESSION can open a session.
        if (evt.type === 'session_active' && evt.active) return;
        for (const request of pending.values()) {
            if (request.port === state.characteristic) request.observe(evt);
        }
    }
    if (['audio_block', 'data_first', 'data_cont', 'audio_complete'].includes(evt.type) &&
        !state.transfer?.receiving) return;
    switch (evt.type) {
        case 'data_first':
        case 'data_cont':
        case 'audio_block': {
            const job = state.transfer;
            if (job.error || job.done || job.port !== state.characteristic) break;
            try {
                job.stream.receive(evt);
                job.last = Date.now();
            } catch (err) {
                job.error = err;
            }
            break;
        }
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
            state.sessionActive = evt.active;
            if (!evt.active) {
                state.connectionGeneration++;
                elements.statusEl.classList.remove('connected');
                elements.statusText.textContent = 'Session inactive';
                state.pathBytes = null;
                state.resume = state.selection = null;
                state.revision++;
                cancelRequests();
            }
            updateButtonStates();
            log(`Session: ${evt.active ? 'active' : 'inactive'}`);
            break;
        case 'recording_state':
            applyRecordingState(evt);
            break;
        case 'audio_complete':
            state.transfer.done = true;
            log('Audio transfer complete signal received');
            break;
        case 'greeting':
            applyGreeting(evt);
            break;
    }
}

/** Stop and release the previous local audio before starting a new transfer. */
export function resetPreviewAudio() {
    state.tp7Playing = false;
    elements.tp7PlayBtn.textContent = '▶';
    state.previewEnabled = false;
    state.tp7DeviceMuted = false;
    if (onPreviewReset) onPreviewReset();
}

export function clearSelection() {
    resetTrackState();
    state.revision++;
    state.selectedTake = state.currentFilename = state.pathBytes = state.selection = state.resume = null;
    state.tp7CurrentPosition = state.tp7FileDuration = state.tp7NumFrames = 0;
    state.tp7SampleRate = state.tp7NumTracks = 0;
    state.tp7RecordDate = null;
    elements.tp7Current.textContent = '0:00';
    elements.tp7Duration.textContent = '--:--';
    elements.tp7Seek.value = 0;
    elements.filenameEl.textContent = 'No file selected';
    elements.trackMetaEl.textContent = '';
    document.dispatchEvent(new CustomEvent('tp7-selection'));
}

/** Apply parsed TRACK_EVENT to state and DOM */
function applyTrackEvent(evt) {
    state.tp7SampleRate = evt.sampleRate;
    state.tp7NumFrames = evt.numFrames;
    state.tp7NumTracks = evt.numTracks;
    state.tp7FileDuration = evt.duration;
    state.tp7RecordDate = evt.date;

    elements.tp7Duration.textContent = state.tp7FileDuration > 0 ? formatTime(state.tp7FileDuration) : '--:--';
    updateTrackMeta();

    state.pathBytes = evt.pathBytes.length ? evt.pathBytes : null;
    const recorder = state.recorderSerial ||
        (state.transport === 'ble' && state.bleDevice?.id ? 'ble:' + state.bleDevice.id : null) ||
        (state.transport === 'usb' && state.usbOutput?.id ? 'usb:' + state.usbOutput.id : null);
    const take = describeTake(evt, recorder);
    const { filename, key } = take;
    if (key !== state.selection) {
        state.selection = key;
        state.revision++;
        state.resume = null;
        if (state.currentFilename) resetTrackState();
        // Coming back to a take whose audio was already transferred: it is still here, no second transfer.
        const kept = parked.get(key);
        if (kept) {
            parked.delete(key);
            Object.assign(state, kept);
            elements.downloadBtn.disabled = false;
            log('Transferred audio is still here');
        }
        state.tp7CurrentPosition = 0;
        elements.tp7Seek.value = 0;
        elements.tp7Current.textContent = formatTime(0);
        state.sliderDragging = false;
        document.dispatchEvent(new CustomEvent('tp7-selection'));
    }
    state.selectedTake = take;
    state.currentFilename = filename;
    registerSeenFile(filename, take);
    log(`File: ${filename}`, 'success');
    elements.filenameEl.textContent = filename;
    elements.trackSection.classList.remove('hidden');
    updateButtonStates();

    // Auto-load saved transcription if available + refresh file list highlight
    const revision = state.revision;
    loadTranscriptions().then(all => {
        if (state.selection !== key || state.revision !== revision) return;
        // A transcription of this take still running shows its own text so far, not the saved one it will replace.
        if (!showStreaming(key) && all[key]?.text && !state.transcriptKey) {
            displaySavedTranscription(all[key], key);
            log(`Loaded saved transcription`);
        }
        if (onFileListRefresh) onFileListRefresh();
    });
}

// Audio of the last few takes left behind, by take key, so that stepping away and back does not lose it.
// shortcut: three takes in memory, raise or move to IndexedDB if people hop between more.
const parked = new Map();

/** Reset state when user switches to a different track on TP-7 */
function resetTrackState() {
    if (state.transferredTake && state.transferredSamples && state.lastWavBlob) {
        parked.set(state.transferredTake.key, {
            transferredSamples: state.transferredSamples, transferredFilename: state.transferredFilename,
            transferredTake: state.transferredTake, lastWavBlob: state.lastWavBlob, downloadName: state.downloadName
        });
        if (parked.size > 3) parked.delete(parked.keys().next().value);
    }
    state.transferredSamples = null;
    state.transferredFilename = state.transferredTake = state.transcriptKey = null;
    state.lastWavBlob = null;
    state.words = [];
    state.timelineWords = [];
    state.transcriptionText = '';
    state.downloadName = null;
    elements.downloadBtn.disabled = true;
    state.previewEnabled = false;
    state.tp7DeviceMuted = false;
    updateAudioToggles();
    if (elements.resultSection) elements.resultSection.classList.add('hidden');
    elements.transcriptionEl?.replaceChildren();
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
    if (evt.recording) state.revision++;
    log(`Recording: ${state.tp7Recording ? 'yes' : 'no'}`);
    elements.tp7Rec.hidden = !state.tp7Recording;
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
        state.tp7FileDuration = state.tp7SampleRate ? state.tp7NumFrames / state.tp7SampleRate : 0;
        elements.tp7Duration.textContent = formatTime(state.tp7FileDuration);
    }
    updateButtonStates();
}

/** Apply parsed GREETING response to DOM */
function applyGreeting(evt) {
    const info = evt.info;
    if (!state.sessionActive && !state.selection && info.serial && !/^\*+$/.test(info.serial)) {
        state.recorderSerial = 'serial:' + info.serial;
    }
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
    updateButtonStates();
    if (elements.browserSection) elements.browserSection.classList.remove('hidden');
}

/**
 * Connect to TP-7 device via BLE
 */
export async function connect() {
    cancelReconnect();
    intentionalDisconnect = false;
    if (state.characteristic) return;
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
        const characteristic = await openPort(state.bleDevice);
        state.characteristic = characteristic;
        const can = characteristic.properties;
        if (can) log(`Bluetooth characteristic: write ${can.write}, write without response ${can.writeWithoutResponse}, notify ${can.notify}`);
        state.characteristic.removeEventListener('characteristicvaluechanged', handleNotification);
        state.characteristic.addEventListener('characteristicvaluechanged', handleNotification);

        await sleep(DELAY_AFTER_CONNECT_MS);

        // Send GREETING first (official app pattern)
        log('Sending greeting...');
        const port = state.characteristic;
        await sendGreeting('GREETING').catch(err => log(err.message));
        if (state.characteristic !== port || !port) return;

        // Then START_SESSION
        log('Starting session...');
        await startSession();

        // Handshake succeeded — only now show the connected UI
        applyConnectedUI(state.bleDevice.name);

        await sleep(DELAY_SESSION_INIT_MS);

        if (state.transport !== 'ble' || !state.sessionActive) return;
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
export function onDisconnected(evt) {
    if (evt?.target && (state.transport !== 'ble' || evt.target !== state.bleDevice)) return;
    state.sessionActive = false;
    state.connectionGeneration++;
    state.recorderSerial = null;
    state.selectionPending = false;
    writes = Promise.resolve();
    state.revision++;
    state.selection = null;
    state.resume = null;
    cancelRequests();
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
    elements.tp7Rec.hidden = true;
    if (onPreviewPause) onPreviewPause();
    if (elements.deviceInfoSection) elements.deviceInfoSection.classList.add('hidden');

    // Keep track section, metadata, and filename visible if we have transferred audio
    if (!state.transferredSamples) {
        elements.trackSection.classList.add('hidden');
        state.tp7SampleRate = 0;
        state.tp7NumFrames = 0;
        state.tp7NumTracks = 0;
        state.tp7RecordDate = null;
        if (elements.trackMetaEl) elements.trackMetaEl.textContent = '';
    }

    state.pathBytes = null;
    updateButtonStates();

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
                state.characteristic = await openPort(state.bleDevice);
                if (reconnectWasCancelled(token)) return;
                state.characteristic.removeEventListener('characteristicvaluechanged', handleNotification);
                state.characteristic.addEventListener('characteristicvaluechanged', handleNotification);

                await sleep(DELAY_AFTER_CONNECT_MS);
                if (reconnectWasCancelled(token)) return;
                await sendGreeting('GREETING').catch(err => log(err.message));
                if (reconnectWasCancelled(token)) return;
                await startSession();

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
    let line = parts.join(' · ');
    if (state.tp7NumFrames > 0 && state.tp7SampleRate > 0) {
        const mb = bytes => (bytes / 2**20).toFixed(1) + ' MB';
        // TRACK_EVENT has no bit depth. The recorder writes 24-bit, memos at 32 kHz are 16-bit.
        const width = state.tp7SampleRate === 32000 ? 2 : 3;
        const source = state.tp7NumFrames * state.tp7NumTracks * 2 * width;
        const preview = state.tp7FileDuration * 32000;
        line += `\nSource ${state.tp7SampleRate / 1000} kHz · ${width * 8}-bit · ≈ ${mb(source)}` +
            ` → download 16 kHz mono · ${mb(preview)}`;
    }
    elements.trackMetaEl.textContent = line;
}

/**
 * Update transfer/transcribe button states
 */
export function updateButtonStates() {
    const online = !!state.characteristic && state.sessionActive;
    const locked = !!state.transfer || state.selectionPending || state.tp7Recording;
    const local = !state.characteristic && !!state.transferredSamples;
    const browse = online && !locked;
    const canPlay = (local || online) && !locked && !state.batching;
    elements.transportSelect.disabled = !!state.characteristic || elements.connectBtn.classList.contains('hidden');
    for (const btn of [elements.tp7PlayBtn, elements.tp7StopBtn]) btn.disabled = !canPlay;
    for (const btn of [elements.tp7Seek,
                       ...document.querySelectorAll('[data-jump]')]) btn.disabled = !canPlay || (online && !state.pathBytes);
    if (elements.transcribeAllBtn && !state.batching) elements.transcribeAllBtn.disabled = !browse || !!state.transcribing;
    elements.transferBtn.disabled = !browse || !state.pathBytes || state.batching || state.transcribing;
    elements.transcribeBtn.disabled = locked || state.batching || !state.transferredSamples || !!state.transcribing;
    if (!state.transfer) {
        elements.transferBtn.textContent = state.transferredFilename && state.transferredFilename === state.currentFilename
            ? 'Transferred · Repeat' : 'Transfer';
    }
    updateAudioToggles();
    if (locked) {
        elements.previewBtn.disabled = true;
        elements.deviceMuteBtn.disabled = true;
    }
    document.dispatchEvent(new CustomEvent('tp7-controls'));
}

/** Block shortcuts and transcript clicks as well as the visible controls. */
function locked(needsTrack = false) {
    return state.selectionPending || state.tp7Recording || state.transfer || state.batching ||
        (state.characteristic && (!state.sessionActive || (needsTrack && !state.pathBytes)));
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
        sendGreeting('KEEPALIVE')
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

function requestPlayback(playing) {
    const code = playing ? CMD.START_PLAYBACK : CMD.STOP_PLAYBACK;
    const label = playing ? 'START_PLAYBACK' : 'STOP_PLAYBACK';
    return requestReply(cmd(code, nextRid()), label, e => e.type === 'playback_state');
}

/**
 * Start playback on TP-7 (or preview-only when disconnected)
 */
export async function tp7Play() {
    if (locked()) return;
    // When the player is muted we don't drive the device at all — it stays silent
    // and the browser preview is the sole player.
    if (state.characteristic && !state.tp7DeviceMuted) {
        await requestPlayback(true);
        return;
    }
    state.tp7Playing = true;
    elements.tp7PlayBtn.textContent = '⏸';
    if (onPreviewPlay) onPreviewPlay();
}

/**
 * Pause playback on TP-7 (or preview-only when disconnected)
 */
export async function tp7Pause() {
    if (locked()) return;
    if (state.characteristic && !state.tp7DeviceMuted) {
        await requestPlayback(false);
        return;
    }
    state.tp7Playing = false;
    elements.tp7PlayBtn.textContent = '▶';
    if (onPreviewPause) onPreviewPause();
}

/**
 * Stop playback and reset position on TP-7
 */
export async function tp7Stop() {
    const { characteristic, revision } = state;
    if (locked()) return;
    if (state.characteristic && !state.tp7DeviceMuted) {
        const reply = await requestPlayback(false);
        if (reply.playing) return;
        await sleep(DELAY_STOP_BEFORE_SEEK_MS);
        if (state.characteristic !== characteristic || state.revision !== revision || locked()) return;
        await tp7SeekTo(0);
        return;
    }
    state.tp7Playing = false;
    elements.tp7PlayBtn.textContent = '▶';
    if (onPreviewPause) onPreviewPause();
    state.tp7CurrentPosition = 0;
    elements.tp7Current.textContent = '0:00';
    elements.tp7Seek.value = 0;
    if (onPreviewSeek) onPreviewSeek(0);
}

let latestSeek = 0;

/**
 * Seek to position on TP-7
 * @param {number} seconds - Position in seconds
 */
export async function tp7SeekTo(seconds) {
    if (locked(true) || !Number.isFinite(seconds)) return;
    seconds = Math.max(0, Math.min(seconds, Math.max(0, state.tp7FileDuration - 0.001)));
    if (state.characteristic && !state.tp7DeviceMuted) {
        const { msb, args } = encodeInlineMsbLE32(Math.floor(seconds * 1000));
        log(`Seek: ${formatTime(seconds)}`);
        const request = ++latestSeek;
        const {characteristic, revision} = state;
        try {
            await requestReply(cmdWithMsb(CMD.SET_POSITION, nextRid(), msb, args), 'SET_POSITION',
                event => event.type === 'ack');
        } catch (error) {
            log(error.message, 'error');
            return false;
        }
        if (request !== latestSeek || state.characteristic !== characteristic || state.revision !== revision) return false;
    }

    state.tp7CurrentPosition = seconds;
    elements.tp7Current.textContent = formatTime(seconds);
    if (state.tp7FileDuration > 0) {
        elements.tp7Seek.value = (seconds / state.tp7FileDuration) * 100;
    }
    if (onPreviewSeek) onPreviewSeek(seconds);
    return true;
}

/**
 * Mute/unmute the TP-7's own playback (the "player").
 *
 * The stock six-track mask rejects muting every track and hasn't silenced normal
 * single-file playback, so we mute reliably instead: while muted we never drive
 * device playback (Play/Pause/Stop/Seek skip the device — see those functions and
 * applyPlaybackState/applyPositionEvent), and the browser preview is the player.
 * Muting mid-playback stops the device immediately so it goes silent.
 * @param {boolean} muted - true to silence the device, false to restore
 */
export async function tp7MuteDevice(muted) {
    const { characteristic, revision } = state;
    if (locked(true)) return;
    state.tp7DeviceMuted = muted;
    log(`TP-7 player ${muted ? 'muted' : 'unmuted'}`);
    updateAudioToggles();

    if (!state.characteristic) return;
    if (!state.tp7Playing) {
        if (!muted) await tp7SeekTo(state.tp7CurrentPosition);
        return;
    }

    if (muted) {
        // Keep the local preview running while the recorder stops.
        try {
            const reply = await requestPlayback(false);
            if (reply.playing) throw new Error('Recorder still playing');
        } catch (error) {
            if (state.characteristic === characteristic && state.revision === revision) {
                state.tp7DeviceMuted = false;
                updateAudioToggles();
            }
            throw error;
        }
    } else {
        if (!await tp7SeekTo(state.tp7CurrentPosition)) return;
        if (state.characteristic !== characteristic || state.revision !== revision || locked(true)) return;
        await requestPlayback(true);
    }
}

/**
 * Load a specific file on TP-7
 * @param {string} folder - Folder name ("recordings" or "library")
 * @param {string} filename - File name (e.g. "2026-02-05_174950_000.wav")
 */
export async function tp7LoadFile(folder, filename) {
    if (!state.characteristic || !state.sessionActive || state.tp7Recording ||
        state.transfer || state.selectionPending) return false;
    const wanted = folder + '/' + filename;
    if (state.currentFilename === wanted && state.pathBytes) return true;
    state.selectionPending = true;
    updateButtonStates();
    try {
        const bytes = cmd(CMD.LOAD_FILE, nextRid(), loadFileArgs(folder, filename));
        await requestReply(bytes, 'LOAD_FILE', e => e.type === 'ack', 3500, e => e.type === 'track_event' &&
            e.folder === folder && e.filename === filename);
        return state.currentFilename === wanted;
    } catch (err) {
        log('Load failed — ' + err.message, 'error');
        return false;
    } finally {
        state.selectionPending = false;
        updateButtonStates();
    }
}
