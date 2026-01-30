// TP-7 Transcriber - BLE Audio Transfer + OpenAI Whisper
// =====================================================

// Build timestamp for debug (injected by serve.py for local dev)
// __BUILD_TIME_INJECT__

// TP-7 BLE UUIDs (from protocol documentation)
const TE_CUSTOM_SERVICE = 'cc12911c-ce96-4100-9db2-35b1b534d5cf';
const TE_CHARACTERISTIC = '36a339c2-991a-486a-acfe-c840b39ae499';

// TP-7 Protocol Commands
const CMD = {
    START_SESSION: 0x40,
    STOP_SESSION: 0x41,
    ENTER_FILE_TRANSFER: 0x43,
    QUIT_FILE_TRANSFER: 0x44,
    REQUEST_AUDIO: 0x46,
    TRACK_EVENT: 0x4B,
    SET_POSITION: 0x4C,
    POSITION_EVENT: 0x4D,
    PLAYBACK_STATE: 0x4E,
    START_PLAYBACK: 0x50,
    STOP_PLAYBACK: 0x51
};

// BLE MIDI Packet Types
const PKT = {
    MIDI: 0x01,
    DATA_FIRST: 0x02,
    DATA_CONT: 0x03
};

// SysEx Framing
const SYSEX = {
    START: 0xF0,
    END: 0xF7,
    // Teenage Engineering Manufacturer ID
    MFG_1: 0x00,
    MFG_2: 0x20,
    MFG_3: 0x76,
    // TP-7 Device
    DEVICE: 0x19,
    PROTO_1: 0x40,
    PROTO_2: 0x60,
    MAX_7BIT: 0x7F
};

// MIDI bit masks
const MIDI = {
    HIGH_BIT: 0x80,      // Bit 7 set - indicates status/timestamp byte
    DATA_MASK: 0x7F,     // 7-bit data mask
    BYTE_MASK: 0xFF      // Full byte mask
};

// BLE MIDI timestamp masks
const BLE_TS = {
    MASK_13BIT: 0x1FFF,  // 13-bit timestamp mask
    MASK_6BIT: 0x3F,     // High 6 bits
    MASK_7BIT_EVEN: 0x7E // Low 7 bits (even)
};

// ADPCM decoding tables
const INDEX_TABLE = [-1, -1, -1, -1, 2, 4, 6, 8, -1, -1, -1, -1, 2, 4, 6, 8];
const STEP_TABLE = [7,8,9,10,11,12,13,14,16,17,19,21,23,25,28,31,34,37,41,45,50,55,60,66,73,80,88,97,107,118,130,143,157,173,190,209,230,253,279,307,337,371,408,449,494,544,598,658,724,796,876,963,1060,1166,1282,1411,1552,1707,1878,2066,2272,2499,2749,3024,3327,3660,4026,4428,4871,5358,5894,6484,7132,7845,8630,9493,10442,11487,12635,13899,15289,16818,18500,20350,22385,24623,27086,29794,32767];

// MIDI 7-bit unpacking (standard SysEx encoding)
// Every 8 bytes: [MSB indicator] + [7 data bytes]
// MSB bit N indicates data byte N needs high bit restored
function midi7bitUnpack(packed) {
    const unpacked = [];
    let i = 0;
    while (i < packed.length) {
        const msb = packed[i++];
        for (let bitPos = 0; bitPos < 7 && i < packed.length; bitPos++) {
            let dataByte = packed[i++];
            if (msb & (1 << bitPos)) {
                dataByte |= MIDI.HIGH_BIT;
            }
            unpacked.push(dataByte);
        }
    }
    return unpacked;
}

// Read little-endian uint32 from byte array
function readUint32LE(bytes, offset) {
    return (bytes[offset] |
            (bytes[offset + 1] << 8) |
            (bytes[offset + 2] << 16) |
            (bytes[offset + 3] << 24)) >>> 0;
}

// Pack bytes using MIDI 7-bit encoding (for sending)
// Every 7 bytes of input becomes 8 bytes: [MSB] + [7 data bytes with bit 7 stripped]
function midi7bitPack(bytes) {
    const result = [];
    for (let i = 0; i < bytes.length; i += 7) {
        let msb = 0;
        const chunk = [];
        for (let j = 0; j < 7 && (i + j) < bytes.length; j++) {
            const b = bytes[i + j];
            if (b & MIDI.HIGH_BIT) {
                msb |= (1 << j);
            }
            chunk.push(b & MIDI.DATA_MASK);
        }
        result.push(msb, ...chunk);
    }
    return result;
}

// Convert uint32 to LE bytes
function uint32ToLE(val) {
    return [val & MIDI.BYTE_MASK, (val >> 8) & MIDI.BYTE_MASK, (val >> 16) & MIDI.BYTE_MASK, (val >> 24) & MIDI.BYTE_MASK];
}

// Encode value as 7-bit LE (each byte uses only 7 bits, no MSB indicator byte)
// Used for SET_POSITION where position is in ticks (500 ticks = 1 second)
function encode7bitLE(val) {
    return [
        val & MIDI.DATA_MASK,
        (val >> 7) & MIDI.DATA_MASK,
        (val >> 14) & MIDI.DATA_MASK,
        (val >> 21) & MIDI.DATA_MASK
    ];
}

// State
let bleDevice = null;
let characteristic = null;
let packets = [];
let pathBytes = null;
let currentFilename = null;
let audioContext = null;
let audioBuffer = null;
let sourceNode = null;
let isPlaying = false;
let startTime = 0;
let pausedAt = 0;
let words = [];
let transcriptionText = '';
let lastWavBlob = null;
let audioElement = null; // Fallback for iOS
let tp7Playing = false;
let tp7FileDuration = 0;
let tp7NumFrames = 0;
let tp7SampleRate = 0;
let tp7CurrentPosition = 0;
let sliderDragging = false; // Prevent position updates while dragging
let transferredFilename = null;
let transferredSamples = null;
let pendingSamples = null;

// DOM Elements
const connectBtn = document.getElementById('connect-btn');
const refreshBtn = document.getElementById('refresh-btn');
const disconnectBtn = document.getElementById('disconnect-btn');
const transferBtn = document.getElementById('transfer-btn');
const transcribeBtn = document.getElementById('transcribe-btn');
const statusEl = document.getElementById('status');
const statusText = document.getElementById('status-text');
const trackSection = document.getElementById('track-section');
const filenameEl = document.getElementById('filename');
const logEl = document.getElementById('log');
const progressFill = document.getElementById('progress-fill');
const resultSection = document.getElementById('result-section');
const transcriptionEl = document.getElementById('transcription');
const copyBtn = document.getElementById('copy-btn');
const downloadBtn = document.getElementById('download-btn');
const playBtn = document.getElementById('play-btn');
const stopBtn = document.getElementById('stop-btn');
const tp7PlayBtn = document.getElementById('tp7-play-btn');
const tp7StopBtn = document.getElementById('tp7-stop-btn');
const tp7PrevBtn = document.getElementById('tp7-prev-btn');
const tp7NextBtn = document.getElementById('tp7-next-btn');
const tp7Seek = document.getElementById('tp7-seek');
const tp7Current = document.getElementById('tp7-current');
const tp7Duration = document.getElementById('tp7-duration');
const currentTimeEl = document.getElementById('current-time');
const totalTimeEl = document.getElementById('total-time');
const timeline = document.getElementById('timeline');
const timelineProgress = document.getElementById('timeline-progress');
const timelineWords = document.getElementById('timeline-words');
const timelineCursor = document.getElementById('timeline-cursor');

// Check BLE support
if (!navigator.bluetooth) {
    document.getElementById('ble-warning').classList.remove('hidden');
}

// ═══════════════════════════════════════════════════════════════════
// BUILT-IN PROVIDERS (ElevenLabs first = default)
// ═══════════════════════════════════════════════════════════════════
const BUILTIN_PROVIDERS = {
    elevenlabs: {
        name: 'ElevenLabs Scribe',
        info: 'High-quality multilingual ASR. Models: scribe_v1, scribe_v2. Word timestamps, audio events. ~$0.40/hr.',
        endpoint: 'https://api.elevenlabs.io/v1/speech-to-text',
        keyHeader: 'xi-api-key',
        defaultParams: {
            model_id: 'scribe_v2',
            timestamps_granularity: 'word',
            tag_audio_events: true,
            num_speakers: 1,
            temperature: 0
        }
    },
    openai: {
        name: 'OpenAI Whisper',
        info: 'Models: whisper-1, gpt-4o-transcribe. Key format: Bearer sk-xxx. Max 25MB.',
        endpoint: 'https://api.openai.com/v1/audio/transcriptions',
        keyHeader: 'Authorization',
        defaultParams: {
            model: 'whisper-1',
            response_format: 'verbose_json',
            timestamp_granularities: 'word'
        }
    },
    groq: {
        name: 'Groq Whisper',
        info: 'Fastest inference. Models: whisper-large-v3-turbo. Free tier. Key: Bearer gsk_xxx',
        endpoint: 'https://api.groq.com/openai/v1/audio/transcriptions',
        keyHeader: 'Authorization',
        defaultParams: {
            model: 'whisper-large-v3-turbo',
            response_format: 'verbose_json'
        }
    }
};

// ═══════════════════════════════════════════════════════════════════
// ENCRYPTED KEY STORAGE (AES-GCM, auto key from origin)
// ═══════════════════════════════════════════════════════════════════
async function getCryptoKey() {
    const enc = new TextEncoder();
    const material = await crypto.subtle.importKey('raw', enc.encode(location.origin + ':tp7-keys'), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey(
        { name: 'PBKDF2', salt: enc.encode('tp7-salt-v1'), iterations: 100000, hash: 'SHA-256' },
        material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']
    );
}

async function encryptKey(plaintext) {
    const key = await getCryptoKey();
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(plaintext));
    return JSON.stringify({ iv: Array.from(iv), data: Array.from(new Uint8Array(encrypted)) });
}

async function decryptKey(stored) {
    if (!stored) return '';
    try {
        const { iv, data } = JSON.parse(stored);
        const key = await getCryptoKey();
        const decrypted = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: new Uint8Array(iv) }, key, new Uint8Array(data));
        return new TextDecoder().decode(decrypted);
    } catch {
        return '';
    }
}

async function saveApiKey(providerId, value) {
    if (!value) {
        localStorage.removeItem(`${providerId}_api_key_enc`);
        localStorage.removeItem(`${providerId}_api_key`); // cleanup old
        return;
    }
    const encrypted = await encryptKey(value);
    localStorage.setItem(`${providerId}_api_key_enc`, encrypted);
    localStorage.removeItem(`${providerId}_api_key`); // cleanup old plaintext
}

async function loadApiKey(providerId) {
    // Try encrypted first
    const enc = localStorage.getItem(`${providerId}_api_key_enc`);
    if (enc) return await decryptKey(enc);
    // Migrate old plaintext
    const old = localStorage.getItem(`${providerId}_api_key`);
    if (old) {
        await saveApiKey(providerId, old);
        return old;
    }
    return '';
}

// Provider elements
const settingsBlock = document.getElementById('settingsBlock');
const settingsToggle = document.getElementById('settingsToggle');
const providerSelect = document.getElementById('provider');
const providerInfoRow = document.getElementById('providerInfoRow');
const providerInfoEl = document.getElementById('providerInfo');
const endpointInput = document.getElementById('endpoint');
const keyHeaderInput = document.getElementById('keyHeader');
const apiKeyInput = document.getElementById('apiKey');
const paramsJson = document.getElementById('paramsJson');
const resetParamsBtn = document.getElementById('resetParams');
const addProviderBtn = document.getElementById('addProviderBtn');
const deleteProviderBtn = document.getElementById('deleteProviderBtn');
const addProviderModal = document.getElementById('addProviderModal');

// ═══════════════════════════════════════════════════════════════════
// PROVIDER MANAGEMENT
// ═══════════════════════════════════════════════════════════════════
function loadProviders() {
    const custom = JSON.parse(localStorage.getItem('custom_providers') || '{}');
    return { ...BUILTIN_PROVIDERS, ...custom };
}
let providers = loadProviders();

function saveCustomProviders() {
    const custom = {};
    for (const [id, config] of Object.entries(providers)) {
        if (!BUILTIN_PROVIDERS[id]) custom[id] = config;
    }
    localStorage.setItem('custom_providers', JSON.stringify(custom));
}

function renderProviderSelect() {
    const current = providerSelect.value;
    providerSelect.innerHTML = '';
    for (const [id, config] of Object.entries(providers)) {
        const opt = document.createElement('option');
        opt.value = id;
        opt.textContent = config.name;
        providerSelect.appendChild(opt);
    }
    if (providers[current]) providerSelect.value = current;
}

async function loadProviderSettings() {
    const id = providerSelect.value;
    const config = providers[id];
    if (!config) return;

    if (config.info) {
        providerInfoEl.textContent = config.info;
        providerInfoRow.style.display = 'block';
    } else {
        providerInfoRow.style.display = 'none';
    }

    endpointInput.value = localStorage.getItem(`${id}_endpoint`) || config.endpoint;
    keyHeaderInput.value = localStorage.getItem(`${id}_keyHeader`) || config.keyHeader;
    const key = await loadApiKey(id);
    apiKeyInput.value = key ? '••••••••' : '';
    apiKeyInput.dataset.hasKey = key ? 'true' : 'false';
    paramsJson.value = localStorage.getItem(`${id}_params`) || JSON.stringify(config.defaultParams, null, 2);
    deleteProviderBtn.style.display = BUILTIN_PROVIDERS[id] ? 'none' : 'inline-block';
}

function saveProviderSettings() {
    const id = providerSelect.value;
    localStorage.setItem(`${id}_endpoint`, endpointInput.value);
    localStorage.setItem(`${id}_keyHeader`, keyHeaderInput.value);
    localStorage.setItem(`${id}_params`, paramsJson.value);
}

// Settings toggle
settingsToggle.addEventListener('click', () => {
    settingsBlock.classList.toggle('collapsed');
});

// Provider events
providerSelect.addEventListener('change', async () => {
    localStorage.setItem('provider', providerSelect.value);
    await loadProviderSettings();
});

apiKeyInput.addEventListener('change', async () => {
    const val = apiKeyInput.value.trim();
    if (val && val !== '••••••••') {
        await saveApiKey(providerSelect.value, val);
        apiKeyInput.value = '••••••••';
        apiKeyInput.dataset.hasKey = 'true';
        log('API key saved (encrypted)', 'success');
    }
});

endpointInput.addEventListener('change', saveProviderSettings);
keyHeaderInput.addEventListener('change', saveProviderSettings);
paramsJson.addEventListener('change', saveProviderSettings);

resetParamsBtn.addEventListener('click', () => {
    const config = providers[providerSelect.value];
    if (config) {
        paramsJson.value = JSON.stringify(config.defaultParams, null, 2);
        saveProviderSettings();
    }
});

// Add provider modal
addProviderBtn.addEventListener('click', () => {
    ['newProviderId', 'newProviderName', 'newProviderInfo', 'newProviderEndpoint'].forEach(id =>
        document.getElementById(id).value = '');
    document.getElementById('newProviderKeyHeader').value = 'Authorization';
    document.getElementById('newProviderParams').value = '{}';
    addProviderModal.classList.add('active');
});

document.getElementById('cancelAddProvider').addEventListener('click', () =>
    addProviderModal.classList.remove('active'));

document.getElementById('confirmAddProvider').addEventListener('click', async () => {
    const id = document.getElementById('newProviderId').value.trim().toLowerCase().replace(/\s+/g, '_');
    const name = document.getElementById('newProviderName').value.trim();
    const info = document.getElementById('newProviderInfo').value.trim();
    const endpoint = document.getElementById('newProviderEndpoint').value.trim();
    const keyHeader = document.getElementById('newProviderKeyHeader').value.trim();
    let params;
    try { params = JSON.parse(document.getElementById('newProviderParams').value); }
    catch { log('Invalid JSON', 'error'); return; }

    if (!id || !name || !endpoint) { log('Fill required fields', 'error'); return; }
    if (providers[id]) { log('ID exists', 'error'); return; }

    providers[id] = { name, info: info || null, endpoint, keyHeader: keyHeader || 'Authorization', defaultParams: params };
    saveCustomProviders();
    renderProviderSelect();
    providerSelect.value = id;
    localStorage.setItem('provider', id);
    await loadProviderSettings();
    addProviderModal.classList.remove('active');
    log(`Added: ${name}`, 'success');
});

deleteProviderBtn.addEventListener('click', async () => {
    const id = providerSelect.value;
    if (BUILTIN_PROVIDERS[id]) { log('Cannot delete built-in', 'error'); return; }
    if (confirm(`Delete "${providers[id].name}"?`)) {
        delete providers[id];
        saveCustomProviders();
        ['_endpoint', '_keyHeader', '_api_key', '_api_key_enc', '_params'].forEach(s => localStorage.removeItem(id + s));
        renderProviderSelect();
        localStorage.setItem('provider', 'elevenlabs');
        await loadProviderSettings();
    }
});

addProviderModal.addEventListener('click', (e) => {
    if (e.target === addProviderModal) addProviderModal.classList.remove('active');
});

// Init providers
(async () => {
    renderProviderSelect();
    const savedProvider = localStorage.getItem('provider');
    if (savedProvider && providers[savedProvider]) {
        providerSelect.value = savedProvider;
    }
    await loadProviderSettings();
})();

// Logging
function log(msg, type = '') {
    const time = new Date().toLocaleTimeString();
    const entry = document.createElement('div');
    entry.className = 'log-entry' + (type ? ' ' + type : '');
    entry.innerHTML = `<span class="time">${time}</span><span class="msg">${msg}</span>`;
    logEl.insertBefore(entry, logEl.firstChild);
    while (logEl.children.length > 100) {
        logEl.removeChild(logEl.lastChild);
    }
}

function setProgress(pct) {
    progressFill.style.width = pct + '%';
}

function formatTime(seconds) {
    if (!seconds || seconds < 0) return '0:00';
    const m = Math.floor(seconds / 60);
    const s = Math.floor(seconds % 60);
    return `${m}:${s.toString().padStart(2, '0')}`;
}

// BLE MIDI framing
function frame(sysex) {
    const ts = Date.now() & BLE_TS.MASK_13BIT;
    const packet = new Uint8Array(1 + 2 + (sysex.length - 1) + 1 + 1);
    let idx = 0;
    packet[idx++] = PKT.MIDI;
    packet[idx++] = ((ts >> 7) & BLE_TS.MASK_6BIT) | MIDI.HIGH_BIT;
    packet[idx++] = (ts & MIDI.DATA_MASK) | MIDI.HIGH_BIT;
    for (let i = 0; i < sysex.length - 1; i++) {
        packet[idx++] = sysex[i];
    }
    packet[idx++] = (ts & BLE_TS.MASK_7BIT_EVEN) | MIDI.HIGH_BIT;
    packet[idx++] = sysex[sysex.length - 1];
    return packet;
}

function cmd(cmdByte, rid, args = []) {
    const msg = new Uint8Array(11 + args.length + 1);
    msg[0] = SYSEX.START;
    msg[1] = SYSEX.MFG_1;
    msg[2] = SYSEX.MFG_2;
    msg[3] = SYSEX.MFG_3;
    msg[4] = SYSEX.DEVICE;
    msg[5] = SYSEX.PROTO_1;
    msg[6] = SYSEX.PROTO_2;
    msg[7] = rid & SYSEX.MAX_7BIT;
    msg[8] = SYSEX.MAX_7BIT;
    msg[9] = (rid >> 7) & SYSEX.MAX_7BIT;
    msg[10] = cmdByte;
    for (let i = 0; i < args.length; i++) {
        msg[11 + i] = args[i];
    }
    msg[msg.length - 1] = SYSEX.END;
    return msg;
}

// Notification handler
function handleNotification(event) {
    const data = new Uint8Array(event.target.value.buffer);
    const pktType = data[0];
    const payload = data.slice(1);

    if (pktType === PKT.DATA_FIRST) {
        packets.push({ type: PKT.DATA_FIRST, payload: payload });
        if (packets.length <= 3) {
            log(`DATA_FIRST: ${payload.length}b`);
        }
    } else if (pktType === PKT.DATA_CONT) {
        packets.push({ type: PKT.DATA_CONT, payload: payload });
        if (packets.length % 200 === 0) {
            const totalBytes = packets.reduce((sum, p) => sum + p.payload.length, 0);
            const kb = Math.round(totalBytes / 1024);
            const dots = '.'.repeat((Math.floor(packets.length / 200) % 3) + 1);
            // Estimate: ADPCM 4-bit @ 16kHz = 8000 bytes/sec
            const estTotal = tp7FileDuration > 0 ? Math.round(tp7FileDuration * 8000) : 0;
            const pct = estTotal > 0 ? Math.min(99, Math.round(totalBytes / estTotal * 100)) : 0;
            const pctStr = pct > 0 ? `${pct}% ` : '';
            transferBtn.textContent = `${pctStr}${kb}KB${dots}`;
            log(`Transfer: ${pctStr}(${kb}KB)`);
        }
    } else if (pktType === PKT.MIDI) {
        // Look for event markers in packet
        for (let i = 3; i < data.length - 5; i++) {
            const evt = data[i];

            // TRACK_EVENT - file info
            if (evt === CMD.TRACK_EVENT) {
                // Extract sampleRate/numFrames via MIDI 7-bit unpack
                const msbPos = i - 1;
                if (msbPos >= 0 && data[msbPos] < MIDI.HIGH_BIT) {
                    const packed = [];
                    for (let j = msbPos; j < data.length && data[j] !== SYSEX.END; j++) {
                        if (data[j] < MIDI.HIGH_BIT) packed.push(data[j]);
                    }
                    const unpacked = midi7bitUnpack(packed);
                    if (unpacked.length >= 9 && unpacked[0] === CMD.TRACK_EVENT) {
                        tp7SampleRate = readUint32LE(unpacked, 1);
                        tp7NumFrames = readUint32LE(unpacked, 5);
                        tp7FileDuration = tp7SampleRate > 0 ? tp7NumFrames / tp7SampleRate : 0;
                        if (tp7FileDuration > 0) {
                            tp7Duration.textContent = formatTime(tp7FileDuration);
                        }
                    }
                }
                // Extract pathBytes raw (for transfer)
                const cleaned = [];
                for (let j = i + 1; j < data.length; j++) {
                    if (data[j] < MIDI.HIGH_BIT && data[j] !== SYSEX.END) {
                        cleaned.push(data[j]);
                    }
                }
                const str = new TextDecoder().decode(new Uint8Array(cleaned));
                const idx = str.indexOf('recor');
                if (idx >= 0) {
                    pathBytes = cleaned.slice(idx);
                    const cleanName = str.slice(idx).replace(/\0/g, '').replace('.wav', '');
                    currentFilename = cleanName;
                    log(`File: ${cleanName}`, 'success');
                    filenameEl.textContent = cleanName;
                    trackSection.classList.remove('hidden');
                    updateButtonStates();
                }
                break;
            }

            // POSITION_EVENT - playback position (7-bit encoded)
            if (evt === CMD.POSITION_EVENT) {
                const posBytes = [];
                for (let j = i + 1; j < data.length && posBytes.length < 4; j++) {
                    if (data[j] < MIDI.HIGH_BIT) posBytes.push(data[j]);
                }

                if (posBytes.length >= 4) {
                    const raw = posBytes[0] | (posBytes[1] << 7) | (posBytes[2] << 14) | (posBytes[3] << 21);
                    const seconds = raw / 500;

                    if (Math.abs(seconds - tp7CurrentPosition) > 0.2) {
                        tp7CurrentPosition = seconds;

                        if (tp7FileDuration <= 0 && seconds > 1) {
                            tp7FileDuration = seconds + 60;
                            tp7Duration.textContent = '~' + formatTime(tp7FileDuration);
                        }

                        if (!sliderDragging) {
                            tp7Current.textContent = formatTime(seconds);
                            if (tp7FileDuration > 0) {
                                tp7Seek.value = Math.min(100, (seconds / tp7FileDuration) * 100);
                            }
                        }
                    }
                }
                break;
            }

            // PLAYBACK_STATE
            if (evt === CMD.PLAYBACK_STATE && i + 1 < data.length) {
                tp7Playing = (data[i+1] === 1);
                tp7PlayBtn.textContent = tp7Playing ? '⏸' : '▶';
                log(`TP-7: ${tp7Playing ? 'Playing' : 'Stopped'}`);
                break;
            }
        }
    }
}

// Connect to TP-7
async function connect() {
    try {
        log('Scanning for TP-7...');
        bleDevice = await navigator.bluetooth.requestDevice({
            filters: [{ namePrefix: 'TP-7' }],
            optionalServices: [TE_CUSTOM_SERVICE]
        });

        bleDevice.addEventListener('gattserverdisconnected', onDisconnected);

        log('Connecting...');
        const server = await bleDevice.gatt.connect();
        const service = await server.getPrimaryService(TE_CUSTOM_SERVICE);
        characteristic = await service.getCharacteristic(TE_CHARACTERISTIC);

        await characteristic.startNotifications();
        characteristic.addEventListener('characteristicvaluechanged', handleNotification);

        log(`Connected to ${bleDevice.name}`, 'success');
        statusEl.classList.add('connected');
        statusText.textContent = `Connected: ${bleDevice.name}`;
        connectBtn.classList.add('hidden');
        disconnectBtn.classList.remove('hidden');
        trackSection.classList.remove('hidden');

        // Start session
        await sleep(500);
        log('Starting session...');
        await characteristic.writeValueWithoutResponse(frame(cmd(CMD.START_SESSION, 1)));

        await sleep(2000);

        if (pathBytes) {
            updateButtonStates();
        } else {
            log('No file detected. Select a recording on TP-7.', 'error');
        }

    } catch (err) {
        log(`Error: ${err.message}`, 'error');
    }
}

function onDisconnected() {
    log('Disconnected');
    statusEl.classList.remove('connected');
    statusText.textContent = 'Disconnected';
    connectBtn.classList.remove('hidden');
    disconnectBtn.classList.add('hidden');
    trackSection.classList.add('hidden');
    transferBtn.disabled = true;
    // Keep transcribe enabled if we have audio in memory
    transcribeBtn.disabled = !transferredSamples;
    characteristic = null;
    tp7Playing = false;
    tp7PlayBtn.textContent = '▶';
}

function updateButtonStates() {
    const canTransfer = pathBytes && currentFilename !== transferredFilename;
    transferBtn.disabled = !canTransfer;
    transcribeBtn.disabled = !transferredSamples;

    if (canTransfer) {
        transferBtn.textContent = 'Transfer';
    } else if (transferredFilename === currentFilename) {
        transferBtn.textContent = 'Transferred';
    }
}

function disconnect() {
    if (bleDevice && bleDevice.gatt.connected) {
        bleDevice.gatt.disconnect();
    }
}

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

// TP-7 Playback Control
async function tp7Play() {
    if (!characteristic) return;
    log('TP-7: Play');
    await characteristic.writeValueWithoutResponse(frame(cmd(CMD.START_PLAYBACK, Date.now() & SYSEX.MAX_7BIT)));
    tp7Playing = true;
    tp7PlayBtn.textContent = '⏸';
}

async function tp7Pause() {
    if (!characteristic) return;
    log('TP-7: Pause');
    await characteristic.writeValueWithoutResponse(frame(cmd(CMD.STOP_PLAYBACK, Date.now() & SYSEX.MAX_7BIT)));
    tp7Playing = false;
    tp7PlayBtn.textContent = '▶';
}

async function tp7Stop() {
    if (!characteristic) return;
    log('TP-7: Stop');
    await characteristic.writeValueWithoutResponse(frame(cmd(CMD.STOP_PLAYBACK, Date.now() & SYSEX.MAX_7BIT)));
    tp7Playing = false;
    tp7PlayBtn.textContent = '▶';

    // Reset to start
    await sleep(100);
    await tp7SeekTo(0);
    tp7CurrentPosition = 0;
    tp7Current.textContent = '0:00';
    tp7Seek.value = 0;
}

async function tp7SeekTo(seconds) {
    if (!characteristic) return;
    // Position is in units where 500 = 1 second (based on receive parsing)
    const pos = Math.floor(seconds * 500);
    const args = [
        pos & MIDI.DATA_MASK,
        (pos >> 7) & MIDI.DATA_MASK,
        (pos >> 14) & MIDI.DATA_MASK,
        (pos >> 21) & MIDI.DATA_MASK
    ];
    log(`Seek: ${formatTime(seconds)} pos=${pos}`);
    await characteristic.writeValueWithoutResponse(frame(cmd(CMD.SET_POSITION, Date.now() & SYSEX.MAX_7BIT, args)));

    tp7CurrentPosition = seconds;
    tp7Current.textContent = formatTime(seconds);
    if (tp7FileDuration > 0) {
        tp7Seek.value = (seconds / tp7FileDuration) * 100;
    }
}

// Next/Previous track not supported - requires LoadFile with filename
async function tp7NextTrack() {
    log('Next track: Use TP-7 directly', 'error');
}

async function tp7PrevTrack() {
    log('Prev track: Use TP-7 directly', 'error');
}

// Transfer audio from TP-7
async function transferAudio() {
    packets = [];
    setProgress(0);
    // Show progress bar if we have duration (can calculate %)
    progressFill.parentElement.style.display = tp7FileDuration > 0 ? '' : 'none';

    log('Starting transfer...');
    const pathArray = [0].concat(Array.from(pathBytes));
    await characteristic.writeValueWithoutResponse(frame(cmd(CMD.ENTER_FILE_TRANSFER, 2, pathArray)));
    await sleep(1000);

    log('Requesting audio...');
    await characteristic.writeValueWithoutResponse(frame(cmd(CMD.REQUEST_AUDIO, 3, [0, 0, 0, 0, 0, SYSEX.MAX_7BIT, SYSEX.MAX_7BIT, SYSEX.MAX_7BIT, SYSEX.MAX_7BIT])));

    // Wait for transfer
    let lastCount = 0;
    let stall = 0;
    for (let i = 0; i < 600; i++) {
        await sleep(500);
        if (packets.length !== lastCount) {
            lastCount = packets.length;
            stall = 0;
        } else {
            stall++;
            if (stall > 10 && packets.length > 0) break;
        }
    }

    const totalBytes = packets.reduce((sum, p) => sum + p.payload.length, 0);
    log(`Received: ${packets.length} packets, ${Math.round(totalBytes/1024)}KB`, 'success');
    setProgress(100);
    statusText.textContent = 'Transfer complete';

    // Close file transfer (but keep session open)
    await characteristic.writeValueWithoutResponse(frame(cmd(CMD.QUIT_FILE_TRANSFER, 4)));
    await sleep(300);

    return decodeAudio();
}

// Decode ADPCM to PCM
function decodeAudio() {
    log('Decoding...');

    const audioData = [];
    for (const pkt of packets) {
        const start = pkt.type === 2 ? 5 : 0;
        for (let i = start; i < pkt.payload.length; i++) {
            audioData.push(pkt.payload[i]);
        }
    }

    let start = 0;
    while (start < audioData.length && audioData[start] === 0) start++;

    let pred = audioData[start] | (audioData[start + 1] << 8);
    if (pred >= 32768) pred -= 65536;
    let idx = Math.min(88, Math.max(0, audioData[start + 2]));
    let step = STEP_TABLE[idx];

    const samples = [];
    for (let i = start + 3; i < audioData.length; i++) {
        const byte = audioData[i];
        for (let nibbleIdx = 0; nibbleIdx < 2; nibbleIdx++) {
            const delta = nibbleIdx === 0 ? (byte >> 4) & 0xF : byte & 0xF;
            idx = Math.max(0, Math.min(88, idx + INDEX_TABLE[delta]));
            let diff = step >> 3;
            if (delta & 4) diff += step;
            if (delta & 2) diff += step >> 1;
            if (delta & 1) diff += step >> 2;
            pred = Math.max(-32768, Math.min(32767, pred + (delta & 8 ? -diff : diff)));
            step = STEP_TABLE[idx];
            samples.push(pred);
        }
    }

    // Normalize audio
    const mean = samples.reduce((sum, s) => sum + s, 0) / samples.length;
    const dcRemoved = samples.map(s => s - mean);
    const rms = Math.sqrt(dcRemoved.reduce((sum, s) => sum + s * s, 0) / dcRemoved.length);
    const scale = 2000 / rms;
    const normalized = dcRemoved.map(s => Math.max(-32768, Math.min(32767, Math.round(s * scale))));

    tp7FileDuration = normalized.length / 16000;
    tp7Duration.textContent = formatTime(tp7FileDuration);

    log(`Decoded: ${formatTime(tp7FileDuration)}`);

    return normalized;
}

// Create WAV blob
function createWavBlob(samples) {
    const sampleRate = 16000;
    const dataSize = samples.length * 2;
    const buffer = new ArrayBuffer(44 + dataSize);
    const view = new DataView(buffer);

    const writeString = (offset, str) => {
        for (let i = 0; i < str.length; i++) {
            view.setUint8(offset + i, str.charCodeAt(i));
        }
    };

    writeString(0, 'RIFF');
    view.setUint32(4, 36 + dataSize, true);
    writeString(8, 'WAVE');
    writeString(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeString(36, 'data');
    view.setUint32(40, dataSize, true);

    for (let i = 0; i < samples.length; i++) {
        view.setInt16(44 + i * 2, samples[i], true);
    }

    return new Blob([buffer], { type: 'audio/wav' });
}

// Transcribe with OpenAI Whisper
async function transcribe(wavBlob) {
    const providerId = providerSelect.value;
    const apiKey = await loadApiKey(providerId);
    if (!apiKey) {
        log('Enter API key in Settings', 'error');
        settingsBlock.classList.remove('collapsed');
        return null;
    }

    const endpoint = endpointInput.value;
    const keyHeader = keyHeaderInput.value;
    let params = {};
    try { params = JSON.parse(paramsJson.value); } catch {}

    log(`Transcribing via ${providers[providerId].name}...`);
    log(`Endpoint: ${endpoint}`);
    log(`API Key: ${apiKey ? apiKey.slice(0,8) + '...' + apiKey.slice(-4) : 'EMPTY'}`);

    if (!endpoint) {
        log('No endpoint configured', 'error');
        return null;
    }

    const formData = new FormData();
    formData.append('file', wavBlob, 'audio.wav');

    // Add params to formData
    for (const [key, value] of Object.entries(params)) {
        if (Array.isArray(value)) {
            value.forEach(v => formData.append(`${key}[]`, v));
        } else {
            formData.append(key, value);
        }
    }

    try {
        // Build headers based on provider
        const headers = {};
        if (keyHeader === 'Authorization') {
            headers['Authorization'] = apiKey.startsWith('Bearer ') ? apiKey : `Bearer ${apiKey}`;
        } else {
            headers[keyHeader] = apiKey;
        }

        const response = await fetch(endpoint, {
            method: 'POST',
            headers,
            body: formData
        });

        if (!response.ok) {
            const errText = await response.text().catch(() => '');
            log(`HTTP ${response.status}`, 'error');
            log(`Error: ${errText}`, 'error');
            console.error('FULL API ERROR:', errText);
            throw new Error(`HTTP ${response.status}`);
        }

        const result = await response.json();
        log('Transcription complete', 'success');
        console.log('FULL API RESPONSE:', JSON.stringify(result, null, 2));
        log(`Response logged to console (F12)`);
        return result;

    } catch (err) {
        log(`Transcribe error: ${err.name}: ${err.message}`, 'error');
        if (err.name === 'TypeError' && err.message === 'Load failed') {
            log('Network error - check: 1) Internet connection 2) API endpoint 3) CORS/cert issues', 'error');
        }
        console.error('Transcribe error:', err);
        return null;
    }
}

// Display transcription
function displayTranscription(result, samples) {
    transcriptionText = result?.text || '';

    if (!transcriptionText) {
        transcriptionEl.textContent = 'No transcription available';
        return;
    }

    // Store words for highlighting
    words = result.words || [];
    const duration = samples.length / 16000;

    // Display words as clickable spans
    transcriptionEl.innerHTML = '';
    if (words.length > 0) {
        words.forEach((word, i) => {
            const span = document.createElement('span');
            span.className = 'word';
            // ElevenLabs uses "text", OpenAI uses "word"
            const wordText = word.text || word.word || '';
            span.textContent = wordText + ' ';
            span.dataset.index = i;
            span.dataset.start = word.start;
            span.addEventListener('click', () => seekTo(word.start));
            transcriptionEl.appendChild(span);
        });
    } else {
        transcriptionEl.textContent = transcriptionText;
    }

    // Create timeline markers
    timelineWords.innerHTML = '';
    words.forEach((word, i) => {
        const marker = document.createElement('div');
        marker.className = 'timeline-word';
        marker.style.left = (word.start / duration * 100) + '%';
        marker.style.width = Math.max(2, (word.end - word.start) / duration * 100) + '%';
        marker.dataset.index = i;
        timelineWords.appendChild(marker);
    });

    // Setup audio playback
    pendingSamples = samples;
    audioBuffer = null;
    totalTimeEl.textContent = formatTime(duration);
    currentTimeEl.textContent = '0:00';

    resultSection.classList.remove('hidden');
    log(`Ready to play: ${formatTime(duration)}`);
}

// Audio playback - uses HTMLAudioElement for iOS compatibility
async function play() {
    if (!lastWavBlob && !pendingSamples) return;

    if (isPlaying) {
        pause();
        return;
    }

    try {
        // Create audio element if needed (works better on iOS/Bluefy)
        if (!audioElement && lastWavBlob) {
            audioElement = new Audio();
            audioElement.src = URL.createObjectURL(lastWavBlob);
            audioElement.load();
            audioElement.onended = () => {
                isPlaying = false;
                playBtn.textContent = '▶';
                pausedAt = 0;
            };
            audioElement.ontimeupdate = () => {
                if (isPlaying && audioElement) {
                    currentTimeEl.textContent = formatTime(audioElement.currentTime);
                    highlightWord(audioElement.currentTime);
                    const pct = (audioElement.currentTime / audioElement.duration * 100);
                    timelineProgress.style.width = pct + '%';
                    timelineCursor.style.left = pct + '%';
                }
            };
            log('Audio element created');
        }

        if (audioElement) {
            audioElement.currentTime = pausedAt;
            await audioElement.play();
            isPlaying = true;
            playBtn.textContent = '⏸';
            log('Playing...');
            return;
        }

        // Fallback to AudioContext if no blob (shouldn't happen normally)
        if (!audioContext) {
            audioContext = new (window.AudioContext || window.webkitAudioContext)();
        }

        if (audioContext.state === 'suspended') {
            await audioContext.resume();
        }

        if (!audioBuffer && pendingSamples) {
            const nativeSampleRate = audioContext.sampleRate;
            const srcRate = 16000;
            const ratio = nativeSampleRate / srcRate;
            const newLength = Math.round(pendingSamples.length * ratio);

            audioBuffer = audioContext.createBuffer(1, newLength, nativeSampleRate);
            const channelData = audioBuffer.getChannelData(0);

            for (let i = 0; i < newLength; i++) {
                const srcIdx = i / ratio;
                const idx0 = Math.floor(srcIdx);
                const idx1 = Math.min(idx0 + 1, pendingSamples.length - 1);
                const frac = srcIdx - idx0;
                const sample = pendingSamples[idx0] * (1 - frac) + pendingSamples[idx1] * frac;
                channelData[i] = sample / 32768;
            }
        }

        if (!audioBuffer) return;

        sourceNode = audioContext.createBufferSource();
        sourceNode.buffer = audioBuffer;
        sourceNode.connect(audioContext.destination);
        sourceNode.onended = () => {
            if (isPlaying) {
                isPlaying = false;
                playBtn.textContent = '▶';
                pausedAt = 0;
            }
        };

        startTime = audioContext.currentTime - pausedAt;
        sourceNode.start(0, pausedAt);
        isPlaying = true;
        playBtn.textContent = '⏸';
        requestAnimationFrame(updatePlayback);
    } catch (err) {
        log(`Play error: ${err.message}`, 'error');
    }
}

function pause() {
    if (!isPlaying) return;

    if (audioElement) {
        pausedAt = audioElement.currentTime;
        audioElement.pause();
    } else if (sourceNode) {
        pausedAt = audioContext.currentTime - startTime;
        sourceNode.stop();
    }

    isPlaying = false;
    playBtn.textContent = '▶';
}

function stop() {
    if (audioElement) {
        audioElement.pause();
        audioElement.currentTime = 0;
    } else if (isPlaying && sourceNode) {
        sourceNode.stop();
    }

    isPlaying = false;
    pausedAt = 0;
    playBtn.textContent = '▶';
    currentTimeEl.textContent = '0:00';
    timelineProgress.style.width = '0%';
    timelineCursor.style.left = '0%';
}

function seekTo(time) {
    const wasPlaying = isPlaying;

    if (audioElement) {
        audioElement.currentTime = time;
        pausedAt = time;
    } else {
        if (isPlaying && sourceNode) {
            sourceNode.stop();
            isPlaying = false;
        }
        pausedAt = time;
    }

    currentTimeEl.textContent = formatTime(time);
    highlightWord(time);

    if (wasPlaying && !isPlaying) play();
}

function updatePlayback() {
    if (!isPlaying || !audioBuffer) return;

    const currentTime = audioContext.currentTime - startTime;
    currentTimeEl.textContent = formatTime(currentTime);
    highlightWord(currentTime);

    const duration = audioBuffer.duration;
    const pct = (currentTime / duration * 100);
    timelineProgress.style.width = pct + '%';
    timelineCursor.style.left = pct + '%';

    if (currentTime < duration) {
        requestAnimationFrame(updatePlayback);
    }
}

function highlightWord(time) {
    // Remove all active classes
    document.querySelectorAll('.timeline-word.active, .word.active').forEach(el => {
        el.classList.remove('active');
    });

    for (let i = 0; i < words.length; i++) {
        if (time >= words[i].start && time < words[i].end) {
            // Highlight timeline marker
            const markerEl = timelineWords.querySelector(`[data-index="${i}"]`);
            if (markerEl) markerEl.classList.add('active');

            // Highlight word in transcription
            const wordEl = transcriptionEl.querySelector(`[data-index="${i}"]`);
            if (wordEl) {
                wordEl.classList.add('active');
                // Scroll word into view
                wordEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
            }
            break;
        }
    }
}

// Timeline click/touch
function handleTimelineSeek(e) {
    if (!audioBuffer) return;
    e.preventDefault();
    const rect = timeline.getBoundingClientRect();
    const clientX = e.touches ? e.touches[0].clientX : e.clientX;
    const pct = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    seekTo(pct * audioBuffer.duration);
}
timeline.addEventListener('click', handleTimelineSeek);
timeline.addEventListener('touchstart', handleTimelineSeek, { passive: false });
timeline.addEventListener('touchmove', handleTimelineSeek, { passive: false });

// Transfer button handler
async function runTransfer() {
    transferBtn.disabled = true;
    transferBtn.textContent = 'Transferring...';

    try {
        const samples = await transferAudio();
        transferredSamples = samples;
        transferredFilename = currentFilename;
        lastWavBlob = createWavBlob(samples);

        log(`Transfer complete`, 'success');
        updateButtonStates();

    } catch (err) {
        log(`Transfer error: ${err.message}`, 'error');
        transferBtn.disabled = false;
        transferBtn.textContent = 'Transfer';
    }
}

// Transcribe button handler
async function runTranscribe() {
    if (!transferredSamples) {
        log('Transfer audio first', 'error');
        return;
    }

    transcribeBtn.disabled = true;
    transcribeBtn.textContent = 'Transcribing...';

    try {
        const result = await transcribe(lastWavBlob);
        if (result) {
            displayTranscription(result, transferredSamples);
        }
    } catch (err) {
        log(`Error: ${err.message}`, 'error');
    }

    transcribeBtn.disabled = false;
    transcribeBtn.textContent = 'Transcribe';
}

// Refresh track
async function refreshTrack() {
    if (!characteristic) return;

    pathBytes = null;
    currentFilename = null;
    filenameEl.textContent = '-';
    tp7FileDuration = 0;
    tp7NumFrames = 0;
    tp7CurrentPosition = 0;
    tp7Duration.textContent = '--:--';
    tp7Current.textContent = '0:00';
    tp7Seek.value = 0;
    transferBtn.disabled = true;

    log('Refreshing...');
    await characteristic.writeValueWithoutResponse(frame(cmd(CMD.START_SESSION, Date.now() & SYSEX.MAX_7BIT)));

    await sleep(2000);

    if (pathBytes) {
        updateButtonStates();
        log('Refreshed', 'success');
    } else {
        log('No file detected', 'error');
    }
}

// Copy transcription
function copyTranscription() {
    if (!transcriptionText) return;
    navigator.clipboard.writeText(transcriptionText).then(() => {
        copyBtn.textContent = 'Copied!';
        setTimeout(() => { copyBtn.textContent = 'Copy'; }, 2000);
    });
}

// Download WAV
function downloadWav() {
    if (!lastWavBlob) return;
    const url = URL.createObjectURL(lastWavBlob);
    const a = document.createElement('a');
    a.href = url;
    a.download = (currentFilename || 'tp7_audio') + '.wav';
    a.click();
    URL.revokeObjectURL(url);
}

// Event listeners
connectBtn.addEventListener('click', connect);
refreshBtn.addEventListener('click', refreshTrack);
disconnectBtn.addEventListener('click', disconnect);
transferBtn.addEventListener('click', runTransfer);
transcribeBtn.addEventListener('click', runTranscribe);
playBtn.addEventListener('click', play);
stopBtn.addEventListener('click', stop);
copyBtn.addEventListener('click', copyTranscription);
downloadBtn.addEventListener('click', downloadWav);

tp7PlayBtn.addEventListener('click', () => {
    if (tp7Playing) {
        tp7Pause();
    } else {
        tp7Play();
    }
});

tp7StopBtn.addEventListener('click', tp7Stop);
tp7PrevBtn.addEventListener('click', tp7PrevTrack);
tp7NextBtn.addEventListener('click', tp7NextTrack);

// TP-7 Seek slider handlers
function handleTp7SeekDrag(e) {
    sliderDragging = true;
    const val = parseFloat(tp7Seek.value);
    if (tp7FileDuration > 0) {
        const seconds = (val / 100) * tp7FileDuration;
        tp7Current.textContent = formatTime(seconds);
    }
}

function handleTp7SeekRelease() {
    sliderDragging = false;
    const val = parseFloat(tp7Seek.value);
    if (!characteristic) {
        log('Not connected', 'error');
        return;
    }
    if (tp7FileDuration <= 0) {
        log(`Duration unknown`, 'error');
        return;
    }
    const seconds = (val / 100) * tp7FileDuration;
    tp7SeekTo(seconds);
}

tp7Seek.addEventListener('input', handleTp7SeekDrag);
tp7Seek.addEventListener('change', handleTp7SeekRelease);
tp7Seek.addEventListener('mouseup', handleTp7SeekRelease);
tp7Seek.addEventListener('touchend', handleTp7SeekRelease, { passive: true });

// Manual touch handling for iOS
tp7Seek.addEventListener('touchstart', (e) => {
    e.preventDefault();
    sliderDragging = true;
    updateSliderFromTouch(e);
}, { passive: false });

tp7Seek.addEventListener('touchmove', (e) => {
    e.preventDefault();
    updateSliderFromTouch(e);
}, { passive: false });

function updateSliderFromTouch(e) {
    const touch = e.touches[0];
    const rect = tp7Seek.getBoundingClientRect();
    const pct = Math.max(0, Math.min(100, ((touch.clientX - rect.left) / rect.width) * 100));
    tp7Seek.value = pct;
    if (tp7FileDuration > 0) {
        tp7Current.textContent = formatTime((pct / 100) * tp7FileDuration);
    }
}

log('Ready. Connect to TP-7 to begin.');
