// BLE Connection and TP-7 Communication
// ======================================

import { TE_CUSTOM_SERVICE, TE_CHARACTERISTIC, CMD, PKT, SYSEX, MIDI, TE_CMD } from './constants.js';
import { midi7bitUnpack, readUint32LE, frame, cmd, cmdWithMsb, greeting } from './midi.js';
import { elements, log, debugLog, formatTime, sleep } from './ui.js';
import { state } from './state.js';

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
        state.packets.push({ type: PKT.DATA_FIRST, payload: payload });
        if (state.packets.length <= 3) {
            log(`DATA_FIRST: ${payload.length}b`);
        }
    } else if (pktType === PKT.DATA_CONT) {
        state.packets.push({ type: PKT.DATA_CONT, payload: payload });
        if (state.packets.length % 200 === 0) {
            const totalBytes = state.packets.reduce((sum, p) => sum + p.payload.length, 0);
            const kb = Math.round(totalBytes / 1024);
            const dots = '.'.repeat((Math.floor(state.packets.length / 200) % 3) + 1);
            const estTotal = state.tp7FileDuration > 0 ? Math.round(state.tp7FileDuration * 8000) : 0;
            const pct = estTotal > 0 ? Math.min(99, Math.round(totalBytes / estTotal * 100)) : 0;
            const pctStr = pct > 0 ? `${pct}% ` : '';
            elements.transferBtn.textContent = `${pctStr}${kb}KB${dots}`;
            log(`Transfer: ${pctStr}(${kb}KB)`);
        }
    } else if (pktType === PKT.MIDI) {
        for (let i = 3; i < data.length - 5; i++) {
            const evt = data[i];

            // TRACK_EVENT - file info
            // Verify this is actual command by checking 0x7F wrapper at i-2
            if (evt === CMD.TRACK_EVENT && i >= 5 && data[i-2] === TE_CMD.PRODUCT_SPECIFIC) {
                const msbPos = i - 1;
                if (msbPos >= 0 && data[msbPos] < MIDI.HIGH_BIT) {
                    const packed = [];
                    for (let j = msbPos; j < data.length && data[j] !== SYSEX.END; j++) {
                        if (data[j] < MIDI.HIGH_BIT) packed.push(data[j]);
                    }
                    const unpacked = midi7bitUnpack(packed);
                    if (unpacked.length >= 16 && unpacked[0] === CMD.TRACK_EVENT) {
                        state.tp7SampleRate = readUint32LE(unpacked, 1);
                        state.tp7NumFrames = readUint32LE(unpacked, 5);
                        state.tp7NumTracks = unpacked[9];
                        state.tp7FileDuration = state.tp7SampleRate > 0 ? state.tp7NumFrames / state.tp7SampleRate : 0;
                        // Parse date/time
                        const year = 1980 + unpacked[10];
                        const month = unpacked[11];
                        const day = unpacked[12];
                        const hour = unpacked[13];
                        const minute = unpacked[14];
                        const second = unpacked[15];
                        state.tp7RecordDate = new Date(year, month, day, hour, minute, second);
                        if (state.tp7FileDuration > 0) {
                            elements.tp7Duration.textContent = formatTime(state.tp7FileDuration);
                        }
                        // Update metadata display
                        updateTrackMeta();
                    }
                }
                const cleaned = [];
                for (let j = i + 1; j < data.length; j++) {
                    if (data[j] < MIDI.HIGH_BIT && data[j] !== SYSEX.END) {
                        cleaned.push(data[j]);
                    }
                }
                const str = new TextDecoder().decode(new Uint8Array(cleaned));
                const idx = str.indexOf('recor');
                if (idx >= 0) {
                    state.pathBytes = cleaned.slice(idx);
                    const cleanName = str.slice(idx).replace(/\0/g, '').replace('.wav', '');

                    // If track changed, reset transferred audio
                    if (state.currentFilename && state.currentFilename !== cleanName) {
                        state.transferredSamples = null;
                        state.transferredFilename = null;
                        state.lastWavBlob = null;
                        state.words = [];
                        if (elements.previewBtn) {
                            elements.previewBtn.disabled = true;
                            elements.previewBtn.textContent = '🔇';
                            elements.previewBtn.classList.remove('playing');
                        }
                        // Hide transcription if track changed
                        if (elements.resultSection) {
                            elements.resultSection.classList.add('hidden');
                        }
                        if (elements.tp7Words) {
                            elements.tp7Words.innerHTML = '';
                        }
                        // Stop and reset preview audio
                        if (onPreviewReset) onPreviewReset();
                        log('Track changed, preview reset');
                    }

                    state.currentFilename = cleanName;
                    log(`File: ${cleanName}`, 'success');
                    elements.filenameEl.textContent = cleanName;
                    elements.trackSection.classList.remove('hidden');
                    updateButtonStates();
                }
                break;
            }

            // POSITION_EVENT - playback position
            // Format: 7F [MSB] 4D [b0] [b1] [b2] [b3] - LE32 milliseconds with MSB unpacking
            if (evt === CMD.POSITION_EVENT && i >= 5 && data[i-2] === TE_CMD.PRODUCT_SPECIFIC) {
                const msb = data[i-1]; // MSB indicator byte
                // Collect 4 bytes after CMD.POSITION_EVENT (0x4D)
                const posBytes = [];
                for (let j = i + 1; j < data.length && data[j] !== SYSEX.END; j++) {
                    if (data[j] < MIDI.HIGH_BIT) {
                        posBytes.push(data[j]);
                        if (posBytes.length >= 4) break;
                    }
                }
                if (posBytes.length >= 4) {
                    // Apply MSB: bit1->b0, bit2->b1, bit3->b2, bit4->b3
                    const b0 = posBytes[0] | ((msb & 0x02) ? 0x80 : 0);
                    const b1 = posBytes[1] | ((msb & 0x04) ? 0x80 : 0);
                    const b2 = posBytes[2] | ((msb & 0x08) ? 0x80 : 0);
                    const b3 = posBytes[3] | ((msb & 0x10) ? 0x80 : 0);
                    // LE32 decode: little-endian milliseconds
                    const ms = b0 | (b1 << 8) | (b2 << 16) | (b3 << 24);
                    const seconds = ms / 1000;
                    state.tp7CurrentPosition = seconds;

                    if (state.tp7FileDuration <= 0 && seconds > 1) {
                        state.tp7FileDuration = seconds + 60;
                        elements.tp7Duration.textContent = '~' + formatTime(state.tp7FileDuration);
                    }

                    if (!state.sliderDragging) {
                        elements.tp7Current.textContent = formatTime(seconds);
                        if (state.tp7FileDuration > 0) {
                            elements.tp7Seek.value = Math.min(100, (seconds / state.tp7FileDuration) * 100);
                        }
                    }

                    // Update word highlighting
                    if (onPositionUpdate) onPositionUpdate(seconds);
                }
                break;
            }

            // PLAYBACK_STATE
            if (evt === CMD.PLAYBACK_STATE && i >= 5 && data[i-2] === TE_CMD.PRODUCT_SPECIFIC) {
                // Find the state value (skip timestamp bytes)
                for (let j = i + 1; j < data.length && data[j] !== SYSEX.END; j++) {
                    if (data[j] < MIDI.HIGH_BIT) {
                        state.tp7Playing = (data[j] === 1);
                        elements.tp7PlayBtn.textContent = state.tp7Playing ? '⏸' : '▶';
                        log(`TP-7: ${state.tp7Playing ? 'Playing' : 'Stopped'}`);
                        break;
                    }
                }
                break;
            }

            // SESSION_ACTIVE - session status response
            if (evt === CMD.SESSION_ACTIVE && i >= 5 && data[i-2] === TE_CMD.PRODUCT_SPECIFIC) {
                for (let j = i + 1; j < data.length && data[j] !== SYSEX.END; j++) {
                    if (data[j] < MIDI.HIGH_BIT) {
                        const active = (data[j] === 1);
                        log(`Session: ${active ? 'active' : 'inactive'}`);
                        break;
                    }
                }
                break;
            }

            // RECORDING_STATE - recording status (log only, no UI control)
            if (evt === CMD.RECORDING_STATE && i >= 5 && data[i-2] === TE_CMD.PRODUCT_SPECIFIC) {
                for (let j = i + 1; j < data.length && data[j] !== SYSEX.END; j++) {
                    if (data[j] < MIDI.HIGH_BIT) {
                        state.tp7Recording = (data[j] === 1);
                        log(`Recording: ${state.tp7Recording ? 'yes' : 'no'}`);
                        break;
                    }
                }
                break;
            }

            // AUDIO_COMPLETE - transfer complete signal
            if (evt === CMD.AUDIO_COMPLETE) {
                log('Audio transfer complete signal received');
                break;
            }
        }

        // Check for GREETING response (at position 8, not wrapped in 0x7F)
        // Format: F0 00 20 76 19 40 20 [rid] 01 00 00 [device_info...] F7
        for (let i = 3; i < data.length - 10; i++) {
            if (data[i] === SYSEX.START &&
                data[i+1] === SYSEX.MFG_1 &&
                data[i+2] === SYSEX.MFG_2 &&
                data[i+3] === SYSEX.MFG_3 &&
                data[i+8] === TE_CMD.GREETING) {
                // Extract device info string
                const infoBytes = [];
                for (let j = i + 11; j < data.length && data[j] !== SYSEX.END; j++) {
                    if (data[j] < MIDI.HIGH_BIT && data[j] !== 0) {
                        infoBytes.push(data[j]);
                    }
                }
                if (infoBytes.length > 0) {
                    const infoStr = new TextDecoder().decode(new Uint8Array(infoBytes));
                    // Parse key:value pairs
                    const info = {};
                    infoStr.split(';').forEach(pair => {
                        const [key, val] = pair.split(':');
                        if (key && val) info[key.trim()] = val.trim();
                    });
                    // Display device info (all except serial)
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
                break;
            }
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

        await sleep(300);

        // Send GREETING first (official app pattern)
        log('Sending greeting...');
        await bleSend(frame(greeting(1)), 'GREETING');

        await sleep(150);

        // Then START_SESSION
        log('Starting session...');
        await bleSend(frame(cmd(CMD.START_SESSION, 2)), 'START_SESSION');

        await sleep(2000);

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

/**
 * Handle BLE disconnection
 */
export function onDisconnected() {
    log('Disconnected');
    elements.statusEl.classList.remove('connected');
    elements.statusText.textContent = 'Disconnected';
    elements.connectBtn.classList.remove('hidden');
    elements.disconnectBtn.classList.add('hidden');
    elements.trackSection.classList.add('hidden');
    elements.transferBtn.disabled = true;
    elements.transcribeBtn.disabled = !state.transferredSamples;
    state.characteristic = null;
    state.tp7Playing = false;
    state.tp7Recording = false;
    state.tp7SampleRate = 0;
    state.tp7NumFrames = 0;
    state.tp7NumTracks = 0;
    state.tp7RecordDate = null;
    elements.tp7PlayBtn.textContent = '▶';
    if (elements.trackMetaEl) elements.trackMetaEl.textContent = '';
    if (elements.deviceInfoSection) elements.deviceInfoSection.classList.add('hidden');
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
    if (state.bleDevice && state.bleDevice.gatt.connected) {
        state.bleDevice.gatt.disconnect();
    }
}

/**
 * Start playback on TP-7
 */
export async function tp7Play() {
    if (!state.characteristic) return;
    log('TP-7: Play');
    await bleSend(frame(cmd(CMD.START_PLAYBACK, Date.now() & SYSEX.MAX_7BIT)), 'START_PLAYBACK');
    state.tp7Playing = true;
    elements.tp7PlayBtn.textContent = '⏸';
    if (onPreviewPlay) onPreviewPlay();
}

/**
 * Pause playback on TP-7
 */
export async function tp7Pause() {
    if (!state.characteristic) return;
    log('TP-7: Pause');
    await bleSend(frame(cmd(CMD.STOP_PLAYBACK, Date.now() & SYSEX.MAX_7BIT)), 'STOP_PLAYBACK');
    state.tp7Playing = false;
    elements.tp7PlayBtn.textContent = '▶';
    if (onPreviewPause) onPreviewPause();
}

/**
 * Stop playback and reset position on TP-7
 */
export async function tp7Stop() {
    if (!state.characteristic) return;
    log('TP-7: Stop');
    await bleSend(frame(cmd(CMD.STOP_PLAYBACK, Date.now() & SYSEX.MAX_7BIT)), 'STOP_PLAYBACK');
    state.tp7Playing = false;
    elements.tp7PlayBtn.textContent = '▶';
    if (onPreviewPause) onPreviewPause();

    await sleep(100);
    await tp7SeekTo(0);
    state.tp7CurrentPosition = 0;
    elements.tp7Current.textContent = '0:00';
    elements.tp7Seek.value = 0;
}

/**
 * Seek to position on TP-7
 * @param {number} seconds - Position in seconds
 */
export async function tp7SeekTo(seconds) {
    if (!state.characteristic) return;
    // Device expects LE32 milliseconds with MSB packing
    const ms = Math.floor(seconds * 1000);
    const b0 = ms & 0xFF;
    const b1 = (ms >> 8) & 0xFF;
    const b2 = (ms >> 16) & 0xFF;
    const b3 = (ms >> 24) & 0xFF;
    // Calculate MSB indicator: bit1=b0, bit2=b1, bit3=b2, bit4=b3
    let msb = 0;
    if (b0 >= 0x80) msb |= 0x02;
    if (b1 >= 0x80) msb |= 0x04;
    if (b2 >= 0x80) msb |= 0x08;
    if (b3 >= 0x80) msb |= 0x10;
    // Strip MSB from bytes for SysEx transmission
    const args = [b0 & 0x7F, b1 & 0x7F, b2 & 0x7F, b3 & 0x7F];
    log(`Seek: ${formatTime(seconds)}`);
    await bleSend(frame(cmdWithMsb(CMD.SET_POSITION, Date.now() & SYSEX.MAX_7BIT, msb, args)), 'SET_POSITION');

    state.tp7CurrentPosition = seconds;
    elements.tp7Current.textContent = formatTime(seconds);
    if (state.tp7FileDuration > 0) {
        elements.tp7Seek.value = (seconds / state.tp7FileDuration) * 100;
    }
    if (onPreviewSeek) onPreviewSeek(seconds);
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
    await bleSend(frame(cmd(CMD.START_SESSION, Date.now() & SYSEX.MAX_7BIT)), 'START_SESSION');

    await sleep(2000);

    if (state.pathBytes) {
        updateButtonStates();
        log('Refreshed', 'success');
    } else {
        log('No file detected', 'error');
    }
}
