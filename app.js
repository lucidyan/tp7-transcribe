// TP-7 Transcriber - BLE Audio Transfer + OpenAI Whisper
// =====================================================

// TP-7 BLE UUIDs
// BLE MIDI Service (standard)
const BLE_MIDI_SERVICE = '03b80e5a-ede8-4b33-a751-6ce34ec4c700';
// TE Custom Characteristic for audio transfer
const TE_CHARACTERISTIC = '36a339c2-991a-486a-acfe-c840b39ae499';
// Try these as potential service UUIDs
const POTENTIAL_SERVICES = [
    '36a339c2-991a-486a-acfe-c840b39ae499', // Same as characteristic
    '03b80e5a-ede8-4b33-a751-6ce34ec4c700', // BLE MIDI
    '0000180a-0000-1000-8000-00805f9b34fb', // Device Info
    '00001800-0000-1000-8000-00805f9b34fb', // Generic Access
];

// ADPCM decoding tables
const INDEX_TABLE = [-1, -1, -1, -1, 2, 4, 6, 8, -1, -1, -1, -1, 2, 4, 6, 8];
const STEP_TABLE = [7,8,9,10,11,12,13,14,16,17,19,21,23,25,28,31,34,37,41,45,50,55,60,66,73,80,88,97,107,118,130,143,157,173,190,209,230,253,279,307,337,371,408,449,494,544,598,658,724,796,876,963,1060,1166,1282,1411,1552,1707,1878,2066,2272,2499,2749,3024,3327,3660,4026,4428,4871,5358,5894,6484,7132,7845,8630,9493,10442,11487,12635,13899,15289,16818,18500,20350,22385,24623,27086,29794,32767];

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

// DOM Elements
const apiKeyInput = document.getElementById('api-key');
const saveKeyBtn = document.getElementById('save-key');
const connectBtn = document.getElementById('connect-btn');
const disconnectBtn = document.getElementById('disconnect-btn');
const transcribeBtn = document.getElementById('transcribe-btn');
const statusEl = document.getElementById('status');
const statusText = document.getElementById('status-text');
const fileInfo = document.getElementById('file-info');
const filenameEl = document.getElementById('filename');
const fileMetaEl = document.getElementById('file-meta');
const logEl = document.getElementById('log');
const progressFill = document.getElementById('progress-fill');
const resultSection = document.getElementById('result-section');
const transcriptionEl = document.getElementById('transcription');
const playBtn = document.getElementById('play-btn');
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

// Load saved API key
const savedKey = localStorage.getItem('openai-api-key');
if (savedKey) {
    apiKeyInput.value = savedKey;
}

// Save API key
saveKeyBtn.addEventListener('click', () => {
    localStorage.setItem('openai-api-key', apiKeyInput.value);
    log('API key saved', 'success');
});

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
    const m = Math.floor(seconds / 60);
    const s = Math.floor(seconds % 60);
    return `${m}:${s.toString().padStart(2, '0')}`;
}

// BLE MIDI framing
function frame(sysex) {
    const ts = Date.now() & 0x1FFF;
    const packet = new Uint8Array(sysex.length + 3);
    packet[0] = 0x01; // Packet type
    packet[1] = ((ts >> 7) & 0x3F) | 0x80;
    packet[2] = (ts & 0x7F) | 0x80;
    for (let i = 0; i < sysex.length - 1; i++) {
        packet[3 + i] = sysex[i];
    }
    packet[packet.length - 2] = (ts & 0x7E) | 0x80;
    packet[packet.length - 1] = sysex[sysex.length - 1];
    return packet;
}

function cmd(cmdByte, rid, args = []) {
    const msg = new Uint8Array(11 + args.length + 1);
    msg[0] = 0xF0;
    msg[1] = 0x00;
    msg[2] = 0x20;
    msg[3] = 0x76;
    msg[4] = 0x19;
    msg[5] = 0x40;
    msg[6] = 0x60;
    msg[7] = rid & 0x7F;
    msg[8] = 0x7F;
    msg[9] = (rid >> 7) & 0x7F;
    msg[10] = cmdByte;
    for (let i = 0; i < args.length; i++) {
        msg[11 + i] = args[i];
    }
    msg[msg.length - 1] = 0xF7;
    return msg;
}

// Notification handler
function handleNotification(event) {
    const data = new Uint8Array(event.target.value.buffer);
    const pktType = data[0];
    const payload = data.slice(1);

    if (pktType === 0x02) { // DATA_FIRST
        packets.push({ type: 2, payload: payload });
        if (packets.length <= 3) {
            log(`DATA_FIRST: ${payload.length}b`);
        }
    } else if (pktType === 0x03) { // DATA_CONT
        packets.push({ type: 3, payload: payload });
        if (packets.length % 500 === 0) {
            const totalBytes = packets.reduce((sum, p) => sum + p.payload.length, 0);
            log(`Receiving: ${packets.length} packets, ${Math.round(totalBytes/1024)}KB`);
            setProgress(Math.min(90, packets.length / 50));
        }
    } else if (pktType === 0x01) { // MIDI
        // Look for TRACK_EVENT with filename
        for (let i = 10; i < Math.min(25, data.length); i++) {
            if (data[i] === 0x4b) {
                const cleaned = [];
                for (let j = i + 1; j < data.length; j++) {
                    if (data[j] < 0x80 && data[j] !== 0xF7) {
                        cleaned.push(data[j]);
                    }
                }
                const str = new TextDecoder().decode(new Uint8Array(cleaned));
                const idx = str.indexOf('recor');
                if (idx >= 0) {
                    pathBytes = cleaned.slice(idx);
                    // Clean filename (remove nulls)
                    const cleanName = str.slice(idx).replace(/\0/g, '').replace('.wav', '');
                    currentFilename = cleanName;
                    log(`File detected: ${cleanName}`, 'success');
                    filenameEl.textContent = cleanName;
                    fileInfo.classList.remove('hidden');
                }
                break;
            }
        }
    }
}

// Connect to TP-7
async function connect() {
    try {
        log('Scanning for TP-7...');

        // Request device with optional services for discovery
        bleDevice = await navigator.bluetooth.requestDevice({
            filters: [{ namePrefix: 'TP-7' }],
            optionalServices: POTENTIAL_SERVICES
        });

        bleDevice.addEventListener('gattserverdisconnected', onDisconnected);

        log('Connecting...');
        const server = await bleDevice.gatt.connect();

        // Try to find the TE service/characteristic
        log('Discovering services...');
        let service = null;
        let foundCharacteristic = null;

        try {
            // First try: service UUID = characteristic UUID (TE pattern)
            service = await server.getPrimaryService(TE_CHARACTERISTIC);
            foundCharacteristic = await service.getCharacteristic(TE_CHARACTERISTIC);
        } catch (e) {
            log('Primary service not found, scanning all services...');
            // Fallback: scan all services
            const services = await server.getPrimaryServices();
            log(`Found ${services.length} services`);

            for (const svc of services) {
                log(`Service: ${svc.uuid}`);
                try {
                    const chars = await svc.getCharacteristics();
                    for (const char of chars) {
                        log(`  Char: ${char.uuid}`);
                        if (char.uuid.toLowerCase() === TE_CHARACTERISTIC.toLowerCase()) {
                            service = svc;
                            foundCharacteristic = char;
                            log(`Found TE characteristic in service ${svc.uuid}`, 'success');
                            break;
                        }
                    }
                } catch (charErr) {
                    // Some services may not be readable
                }
                if (foundCharacteristic) break;
            }
        }

        if (!foundCharacteristic) {
            throw new Error('TE characteristic not found. Make sure TP-7 is in BLE mode.');
        }

        characteristic = foundCharacteristic;

        await characteristic.startNotifications();
        characteristic.addEventListener('characteristicvaluechanged', handleNotification);

        log(`Connected to ${bleDevice.name}`, 'success');
        statusEl.classList.add('connected');
        statusText.textContent = `Connected: ${bleDevice.name}`;
        connectBtn.classList.add('hidden');
        disconnectBtn.classList.remove('hidden');

        // Start session
        await sleep(500);
        log('Starting session...');
        await characteristic.writeValueWithoutResponse(frame(cmd(0x40, 1)));

        // Wait for filename
        await sleep(2000);

        if (pathBytes) {
            transcribeBtn.disabled = false;
        } else {
            log('No file detected. Make sure TP-7 has a recording selected.', 'error');
        }

    } catch (err) {
        log(`Connection error: ${err.message}`, 'error');
    }
}

function onDisconnected() {
    log('Disconnected');
    statusEl.classList.remove('connected');
    statusText.textContent = 'Disconnected';
    connectBtn.classList.remove('hidden');
    disconnectBtn.classList.add('hidden');
    transcribeBtn.disabled = true;
    characteristic = null;
}

function disconnect() {
    if (bleDevice && bleDevice.gatt.connected) {
        bleDevice.gatt.disconnect();
    }
}

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

// Transfer audio from TP-7
async function transferAudio() {
    packets = [];
    setProgress(0);

    log('Entering file transfer mode...');
    const pathArray = [0].concat(Array.from(pathBytes));
    await characteristic.writeValueWithoutResponse(frame(cmd(0x43, 2, pathArray)));
    await sleep(1000);

    log('Requesting audio data...');
    await characteristic.writeValueWithoutResponse(frame(cmd(0x46, 3, [0, 0, 0, 0, 0, 0x7f, 0x7f, 0x7f, 0x7f])));

    // Wait for transfer
    let lastCount = 0;
    let stall = 0;
    for (let i = 0; i < 300; i++) {
        await sleep(1000);
        if (packets.length !== lastCount) {
            lastCount = packets.length;
            stall = 0;
        } else {
            stall++;
            if (stall > 5 && packets.length > 0) break;
        }
    }

    log(`Transfer complete: ${packets.length} packets`, 'success');
    setProgress(95);

    // Close transfer
    await characteristic.writeValueWithoutResponse(frame(cmd(0x44, 4)));
    await sleep(300);
    await characteristic.writeValueWithoutResponse(frame(cmd(0x41, 5)));

    return decodeAudio();
}

// Decode ADPCM to PCM
function decodeAudio() {
    log('Decoding ADPCM...');

    // Extract audio data (strip 5-byte header from DATA_FIRST)
    const audioData = [];
    for (const pkt of packets) {
        if (pkt.type === 2) {
            // DATA_FIRST: skip 5-byte header
            for (let i = 5; i < pkt.payload.length; i++) {
                audioData.push(pkt.payload[i]);
            }
        } else {
            // DATA_CONT: use all
            for (let i = 0; i < pkt.payload.length; i++) {
                audioData.push(pkt.payload[i]);
            }
        }
    }

    // Skip leading zeros
    let start = 0;
    while (start < audioData.length && audioData[start] === 0) start++;

    // ADPCM header: predictor (2 bytes) + index (1 byte)
    let pred = (audioData[start + 1] << 8) | audioData[start];
    if (pred >= 32768) pred -= 65536; // Signed
    let idx = Math.min(88, Math.max(0, audioData[start + 2]));

    // Decode
    const samples = [];
    for (let i = start + 3; i < audioData.length; i++) {
        const byte = audioData[i];
        for (let nibbleIdx = 0; nibbleIdx < 2; nibbleIdx++) {
            const delta = nibbleIdx === 0 ? (byte >> 4) & 0xF : byte & 0xF;
            idx = Math.max(0, Math.min(88, idx + INDEX_TABLE[delta]));
            const step = STEP_TABLE[idx];
            let diff = step >> 3;
            if (delta & 4) diff += step;
            if (delta & 2) diff += step >> 1;
            if (delta & 1) diff += step >> 2;
            pred = Math.max(-32768, Math.min(32767, pred + (delta & 8 ? -diff : diff)));
            samples.push(pred);
        }
    }

    // Normalize (reduce gain to match original levels)
    const rms = Math.sqrt(samples.reduce((sum, s) => sum + s * s, 0) / samples.length);
    const targetRms = 2000;
    const scale = targetRms / rms;
    const normalized = samples.map(s => Math.max(-32768, Math.min(32767, Math.round(s * scale))));

    log(`Decoded ${normalized.length} samples (${(normalized.length / 16000).toFixed(1)}s)`);

    return normalized;
}

// Create WAV blob
function createWavBlob(samples) {
    const sampleRate = 16000;
    const numChannels = 1;
    const bitsPerSample = 16;
    const byteRate = sampleRate * numChannels * (bitsPerSample / 8);
    const blockAlign = numChannels * (bitsPerSample / 8);
    const dataSize = samples.length * (bitsPerSample / 8);

    const buffer = new ArrayBuffer(44 + dataSize);
    const view = new DataView(buffer);

    // WAV header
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
    view.setUint16(22, numChannels, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, byteRate, true);
    view.setUint16(32, blockAlign, true);
    view.setUint16(34, bitsPerSample, true);
    writeString(36, 'data');
    view.setUint32(40, dataSize, true);

    // Write samples
    for (let i = 0; i < samples.length; i++) {
        view.setInt16(44 + i * 2, samples[i], true);
    }

    return new Blob([buffer], { type: 'audio/wav' });
}

// Transcribe with OpenAI Whisper
async function transcribe(wavBlob) {
    const apiKey = apiKeyInput.value;
    if (!apiKey) {
        log('Please enter your OpenAI API key', 'error');
        return null;
    }

    log('Transcribing with Whisper...');
    setProgress(97);

    const formData = new FormData();
    formData.append('file', wavBlob, 'audio.wav');
    formData.append('model', 'whisper-1');
    formData.append('response_format', 'verbose_json');
    formData.append('timestamp_granularities[]', 'word');

    try {
        const response = await fetch('https://api.openai.com/v1/audio/transcriptions', {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${apiKey}`
            },
            body: formData
        });

        if (!response.ok) {
            const err = await response.json();
            throw new Error(err.error?.message || 'Transcription failed');
        }

        const result = await response.json();
        log('Transcription complete', 'success');
        setProgress(100);
        return result;

    } catch (err) {
        log(`Transcription error: ${err.message}`, 'error');
        return null;
    }
}

// Display transcription with word timestamps
function displayTranscription(result, samples) {
    if (!result || !result.words) {
        transcriptionEl.textContent = result?.text || 'No transcription available';
        return;
    }

    words = result.words;
    const duration = samples.length / 16000;

    // Create word spans
    transcriptionEl.innerHTML = '';
    words.forEach((word, i) => {
        const span = document.createElement('span');
        span.className = 'word';
        span.textContent = word.word + ' ';
        span.dataset.index = i;
        span.dataset.start = word.start;
        span.dataset.end = word.end;
        span.addEventListener('click', () => seekTo(word.start));
        transcriptionEl.appendChild(span);
    });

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

    // Setup audio
    setupAudio(samples, duration);
    resultSection.classList.remove('hidden');
}

// Setup Web Audio
function setupAudio(samples, duration) {
    audioContext = new (window.AudioContext || window.webkitAudioContext)();
    audioBuffer = audioContext.createBuffer(1, samples.length, 16000);
    const channelData = audioBuffer.getChannelData(0);
    for (let i = 0; i < samples.length; i++) {
        channelData[i] = samples[i] / 32768;
    }

    totalTimeEl.textContent = formatTime(duration);
    updateTimeDisplay();
}

function play() {
    if (!audioBuffer) return;

    if (isPlaying) {
        pause();
        return;
    }

    audioContext.resume();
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
}

function pause() {
    if (!isPlaying) return;

    pausedAt = audioContext.currentTime - startTime;
    sourceNode.stop();
    isPlaying = false;
    playBtn.textContent = '▶';
}

function seekTo(time) {
    const wasPlaying = isPlaying;
    if (isPlaying) {
        sourceNode.stop();
        isPlaying = false;
    }
    pausedAt = time;
    updateTimeDisplay();
    highlightWord(time);
    if (wasPlaying) play();
}

function updatePlayback() {
    if (!isPlaying) return;

    const currentTime = audioContext.currentTime - startTime;
    updateTimeDisplay();
    highlightWord(currentTime);

    const duration = audioBuffer.duration;
    timelineProgress.style.width = (currentTime / duration * 100) + '%';
    timelineCursor.style.left = (currentTime / duration * 100) + '%';

    requestAnimationFrame(updatePlayback);
}

function updateTimeDisplay() {
    const time = isPlaying ? audioContext.currentTime - startTime : pausedAt;
    currentTimeEl.textContent = formatTime(time);
}

function highlightWord(time) {
    // Remove previous highlight
    document.querySelectorAll('.word.active, .timeline-word.active').forEach(el => {
        el.classList.remove('active');
    });

    // Find current word
    for (let i = 0; i < words.length; i++) {
        if (time >= words[i].start && time < words[i].end) {
            const wordEl = transcriptionEl.querySelector(`[data-index="${i}"]`);
            const markerEl = timelineWords.querySelector(`[data-index="${i}"]`);
            if (wordEl) {
                wordEl.classList.add('active');
                wordEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
            }
            if (markerEl) markerEl.classList.add('active');
            break;
        }
    }
}

// Timeline click
timeline.addEventListener('click', (e) => {
    if (!audioBuffer) return;
    const rect = timeline.getBoundingClientRect();
    const pct = (e.clientX - rect.left) / rect.width;
    seekTo(pct * audioBuffer.duration);
});

// Main transcribe flow
async function runTranscribe() {
    transcribeBtn.disabled = true;

    try {
        // Transfer audio
        const samples = await transferAudio();

        // Create WAV
        const wavBlob = createWavBlob(samples);

        // Transcribe
        const result = await transcribe(wavBlob);

        if (result) {
            displayTranscription(result, samples);
        }

    } catch (err) {
        log(`Error: ${err.message}`, 'error');
    }

    transcribeBtn.disabled = false;
}

// Event listeners
connectBtn.addEventListener('click', connect);
disconnectBtn.addEventListener('click', disconnect);
transcribeBtn.addEventListener('click', runTranscribe);
playBtn.addEventListener('click', play);

log('Ready. Connect to TP-7 to begin.');
