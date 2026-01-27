// TP-7 Transcriber - BLE Audio Transfer + OpenAI Whisper
// =====================================================

// TP-7 BLE UUIDs (from protocol documentation)
const TE_CUSTOM_SERVICE = 'cc12911c-ce96-4100-9db2-35b1b534d5cf';  // TE Custom Service
const TE_CHARACTERISTIC = '36a339c2-991a-486a-acfe-c840b39ae499';   // TE Custom Characteristic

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
let transcriptionText = '';
let lastWavBlob = null;
let tp7Playing = false;
let tp7FileDuration = 0; // seconds
let tp7MaxPosition = 0; // track max seen position to estimate duration
let tp7CurrentPosition = 0; // current position in seconds
let transferredFilename = null; // track which file was transferred
let transferredSamples = null; // cached transferred audio samples

// DOM Elements
const apiKeyInput = document.getElementById('api-key');
const saveKeyBtn = document.getElementById('save-key');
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

// Load saved API key
const savedKey = localStorage.getItem('openai-api-key');
if (savedKey) {
    apiKeyInput.value = savedKey;
} else {
    // Open settings section if no key saved
    apiKeyInput.closest('details').open = true;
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

// BLE MIDI framing (matches Python exactly)
function frame(sysex) {
    const ts = Date.now() & 0x1FFF;
    // Build packet: [0x01][ts_high][ts_low][sysex_without_F7][ts_mid][0xF7]
    const packet = new Uint8Array(1 + 2 + (sysex.length - 1) + 1 + 1);
    let idx = 0;
    packet[idx++] = 0x01; // Packet type
    packet[idx++] = ((ts >> 7) & 0x3F) | 0x80; // Timestamp high
    packet[idx++] = (ts & 0x7F) | 0x80; // Timestamp low
    // Copy sysex without last byte (0xF7)
    for (let i = 0; i < sysex.length - 1; i++) {
        packet[idx++] = sysex[i];
    }
    packet[idx++] = (ts & 0x7E) | 0x80; // Timestamp mid
    packet[idx++] = sysex[sysex.length - 1]; // 0xF7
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
        // Parse MIDI events - look through packet for event markers
        // Format: [01][ts_hi][ts_lo][f0 00 20 76 19 40 40 00 7f 00][event][data...][ts][f7]
        for (let i = 3; i < data.length - 5; i++) {
            const evt = data[i];

            // TRACK_EVENT (0x4B) - file info with duration
            if (evt === 0x4b) {
                const eventData = data.slice(i + 1);

                // Parse TrackInfo structure (from protocol analysis):
                // sample_rate: 4 bytes LE, num_frames: 4 bytes LE, ...
                if (eventData.length >= 12) {
                    const sampleRate = eventData[0] | (eventData[1] << 8) | (eventData[2] << 16) | (eventData[3] << 24);
                    const numFrames = eventData[4] | (eventData[5] << 8) | (eventData[6] << 16) | (eventData[7] << 24);

                    // Validate and set duration
                    if (sampleRate > 0 && numFrames > 0 && sampleRate < 100000) {
                        tp7FileDuration = numFrames / sampleRate;
                        tp7Duration.textContent = formatTime(tp7FileDuration);
                        log(`Duration: ${formatTime(tp7FileDuration)} (${sampleRate}Hz, ${numFrames} frames)`);
                    }
                }

                // Extract filename from path bytes
                const cleaned = [];
                for (let j = 0; j < eventData.length; j++) {
                    if (eventData[j] < 0x80 && eventData[j] !== 0xF7) {
                        cleaned.push(eventData[j]);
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
                }
                break;
            }

            // POSITION_EVENT (0x4D) - playback position
            if (evt === 0x4d && i + 4 < data.length) {
                // Position is 4 bytes, 7-bit encoded (like MIDI)
                const pos = data[i+1] | (data[i+2] << 7) | (data[i+3] << 14) | (data[i+4] << 21);
                const seconds = pos / 16000;

                // Track max position to estimate duration
                if (pos > tp7MaxPosition) {
                    tp7MaxPosition = pos;
                    // Estimate duration as max seen + some buffer
                    if (tp7FileDuration === 0 || seconds > tp7FileDuration * 0.9) {
                        tp7FileDuration = seconds + 60; // Add 1 min buffer
                        tp7Duration.textContent = '~' + formatTime(tp7FileDuration);
                    }
                }

                updateTp7Time(seconds);
                break;
            }

            // PLAYBACK_STATE (0x4E) - play/stop
            if (evt === 0x4e && i + 1 < data.length) {
                const wasPlaying = tp7Playing;
                tp7Playing = (data[i+1] === 1);
                tp7PlayBtn.textContent = tp7Playing ? '⏸' : '▶';
                if (wasPlaying && !tp7Playing) {
                    log('TP-7: Stopped');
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

        // Request device with TE Custom Service
        bleDevice = await navigator.bluetooth.requestDevice({
            filters: [{ namePrefix: 'TP-7' }],
            optionalServices: [TE_CUSTOM_SERVICE]
        });

        bleDevice.addEventListener('gattserverdisconnected', onDisconnected);

        log('Connecting...');
        const server = await bleDevice.gatt.connect();

        log('Getting TE Custom Service...');
        const service = await server.getPrimaryService(TE_CUSTOM_SERVICE);

        log('Getting TE Characteristic...');
        characteristic = await service.getCharacteristic(TE_CHARACTERISTIC);

        await characteristic.startNotifications();
        characteristic.addEventListener('characteristicvaluechanged', handleNotification);

        log(`Connected to ${bleDevice.name}`, 'success');
        statusEl.classList.add('connected');
        statusText.textContent = `Connected: ${bleDevice.name}`;
        connectBtn.classList.add('hidden');
        refreshBtn.classList.remove('hidden');
        disconnectBtn.classList.remove('hidden');
        trackSection.classList.remove('hidden');

        // Start session - send START_SESSION (0x40)
        await sleep(500);
        log('Sending START_SESSION (0x40)...');
        const startCmd = frame(cmd(0x40, 1));
        log(`CMD bytes: ${Array.from(startCmd).map(b => b.toString(16).padStart(2, '0')).join(' ')}`);
        await characteristic.writeValueWithoutResponse(startCmd);

        // Wait for TRACK_EVENT response with filename
        log('Waiting for TRACK_EVENT...');
        await sleep(3000);

        if (pathBytes) {
            updateButtonStates();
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
    refreshBtn.classList.add('hidden');
    disconnectBtn.classList.add('hidden');
    trackSection.classList.add('hidden');
    transferBtn.disabled = true;
    transcribeBtn.disabled = true;
    characteristic = null;
    tp7Playing = false;
    tp7PlayBtn.textContent = '▶';
}

// Update button states based on current state
function updateButtonStates() {
    // Transfer available if connected with file, and not already transferred this file
    const canTransfer = pathBytes && currentFilename !== transferredFilename;
    transferBtn.disabled = !canTransfer;

    // Transcribe available only if we have transferred samples
    transcribeBtn.disabled = !transferredSamples;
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
    await characteristic.writeValueWithoutResponse(frame(cmd(0x50, Date.now() & 0xFF)));
    tp7Playing = true;
    tp7PlayBtn.textContent = '⏸';
}

async function tp7Stop() {
    if (!characteristic) return;

    if (!tp7Playing && tp7CurrentPosition > 0) {
        // Double-stop: reset to beginning
        log('TP-7: Reset to start');
        await tp7SeekTo(0);
        tp7CurrentPosition = 0;
        updateTp7Time(0);
        return;
    }

    log('TP-7: Stop');
    await characteristic.writeValueWithoutResponse(frame(cmd(0x51, Date.now() & 0xFF)));
    tp7Playing = false;
    tp7PlayBtn.textContent = '▶';
}

async function tp7SeekTo(seconds) {
    if (!characteristic) return;
    // SET_POSITION = 0x4C, position in samples at 16kHz
    const samples = Math.floor(seconds * 16000);
    // Encode as 4 bytes (7-bit safe)
    const args = [
        samples & 0x7F,
        (samples >> 7) & 0x7F,
        (samples >> 14) & 0x7F,
        (samples >> 21) & 0x7F
    ];
    log(`TP-7: Seek to ${formatTime(seconds)}`);
    await characteristic.writeValueWithoutResponse(frame(cmd(0x4C, Date.now() & 0xFF, args)));
}

function updateTp7Time(seconds) {
    tp7CurrentPosition = seconds;
    tp7Current.textContent = formatTime(seconds);
    if (tp7FileDuration > 0) {
        tp7Seek.value = (seconds / tp7FileDuration) * 100;
    }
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

    // Wait for transfer (longer stall timeout for slower BLE)
    let lastCount = 0;
    let stall = 0;
    for (let i = 0; i < 600; i++) {
        await sleep(500);
        if (packets.length !== lastCount) {
            lastCount = packets.length;
            stall = 0;
        } else {
            stall++;
            // Wait 10 stalls (5 sec) before considering done
            if (stall > 10 && packets.length > 0) break;
        }
    }

    // Log packet stats
    const firstPkts = packets.filter(p => p.type === 2).length;
    const contPkts = packets.filter(p => p.type === 3).length;
    const totalBytes = packets.reduce((sum, p) => sum + p.payload.length, 0);
    log(`Transfer: ${packets.length} pkts (${firstPkts} FIRST + ${contPkts} CONT), ${Math.round(totalBytes/1024)}KB`, 'success');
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

    // ADPCM header: predictor (2 bytes LE) + index (1 byte)
    let pred = audioData[start] | (audioData[start + 1] << 8); // Little endian
    if (pred >= 32768) pred -= 65536; // Signed
    let idx = Math.min(88, Math.max(0, audioData[start + 2]));
    let step = STEP_TABLE[idx];

    // Decode (matching Python exactly)
    const samples = [];
    for (let i = start + 3; i < audioData.length; i++) {
        const byte = audioData[i];
        for (let nibbleIdx = 0; nibbleIdx < 2; nibbleIdx++) {
            const delta = nibbleIdx === 0 ? (byte >> 4) & 0xF : byte & 0xF;
            idx = Math.max(0, Math.min(88, idx + INDEX_TABLE[delta]));
            // Use OLD step for diff calculation
            let diff = step >> 3;
            if (delta & 4) diff += step;
            if (delta & 2) diff += step >> 1;
            if (delta & 1) diff += step >> 2;
            pred = Math.max(-32768, Math.min(32767, pred + (delta & 8 ? -diff : diff)));
            // Update step for NEXT iteration
            step = STEP_TABLE[idx];
            samples.push(pred);
        }
    }

    // Audio fixes (from our analysis in logs/comparison_report.md):
    // BLE audio has: ~6.7x higher RMS, DC offset, 3.37% clipping

    // 1. Remove DC offset
    const mean = samples.reduce((sum, s) => sum + s, 0) / samples.length;
    const dcRemoved = samples.map(s => s - mean);

    // 2. Normalize gain (reduce ~6.7x to match original RMS ~2000)
    const rms = Math.sqrt(dcRemoved.reduce((sum, s) => sum + s * s, 0) / dcRemoved.length);
    const targetRms = 2000;
    const scale = targetRms / rms;
    const normalized = dcRemoved.map(s => Math.max(-32768, Math.min(32767, Math.round(s * scale))));

    // Log stats
    const newRms = Math.sqrt(normalized.reduce((sum, s) => sum + s * s, 0) / normalized.length);
    const clipping = normalized.filter(s => Math.abs(s) >= 32767).length / normalized.length * 100;
    // Update duration for TP-7 player
    tp7FileDuration = normalized.length / 16000;
    tp7Duration.textContent = formatTime(tp7FileDuration);

    log(`Decoded ${normalized.length} samples (${formatTime(tp7FileDuration)})`);
    log(`DC: ${mean.toFixed(0)}, RMS: ${rms.toFixed(0)}→${newRms.toFixed(0)}, Clip: ${clipping.toFixed(1)}%`);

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
    formData.append('timestamp_granularities[]', 'segment');
    // Prompt with punctuation encourages model to use punctuation
    formData.append('prompt', 'Hello, welcome. This is a transcription with proper punctuation, commas, and periods.');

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
    // Store full text with punctuation for copying
    transcriptionText = result?.text || '';

    if (!result || !result.words) {
        transcriptionEl.textContent = transcriptionText || 'No transcription available';
        return;
    }

    words = result.words;
    const duration = samples.length / 16000;

    // Build word spans with clickable timestamps
    // Match words to full text to preserve punctuation
    transcriptionEl.innerHTML = '';
    let fullTextIdx = 0;

    words.forEach((word, i) => {
        const wordText = word.word;

        // Find this word in full text (skip whitespace)
        while (fullTextIdx < transcriptionText.length && /\s/.test(transcriptionText[fullTextIdx])) {
            transcriptionEl.appendChild(document.createTextNode(transcriptionText[fullTextIdx]));
            fullTextIdx++;
        }

        // Create clickable word span
        const span = document.createElement('span');
        span.className = 'word';
        span.dataset.index = i;
        span.dataset.start = word.start;
        span.dataset.end = word.end;

        // Get word with any trailing punctuation from full text
        let endIdx = fullTextIdx;
        while (endIdx < transcriptionText.length && !/\s/.test(transcriptionText[endIdx])) {
            endIdx++;
        }
        span.textContent = transcriptionText.slice(fullTextIdx, endIdx);
        fullTextIdx = endIdx;

        span.addEventListener('click', () => seekTo(word.start));
        transcriptionEl.appendChild(span);
    });

    // Add any remaining text
    if (fullTextIdx < transcriptionText.length) {
        transcriptionEl.appendChild(document.createTextNode(transcriptionText.slice(fullTextIdx)));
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

    // Setup audio
    setupAudio(samples, duration);
    resultSection.classList.remove('hidden');
}

// Store raw samples for lazy audio setup (iOS compatible)
let pendingSamples = null;

// Setup Web Audio (iOS compatible - defer context creation until user gesture)
function setupAudio(samples, duration) {
    // Store samples for later - actual AudioContext created on first play
    pendingSamples = samples;
    audioBuffer = null; // Will be created on play

    totalTimeEl.textContent = formatTime(duration);
    updateTimeDisplay();
    log(`Audio: ${formatTime(duration)} (${samples.length} samples)`);
}

async function play() {
    if (!pendingSamples && !audioBuffer) return;

    if (isPlaying) {
        pause();
        return;
    }

    // iOS: Create AudioContext on user gesture (first play)
    if (!audioContext) {
        audioContext = new (window.AudioContext || window.webkitAudioContext)();
    }

    // iOS requires resume on user gesture
    if (audioContext.state === 'suspended') {
        await audioContext.resume();
    }

    // Create buffer from pending samples if not yet done
    if (!audioBuffer && pendingSamples) {
        audioBuffer = audioContext.createBuffer(1, pendingSamples.length, 16000);
        const channelData = audioBuffer.getChannelData(0);
        for (let i = 0; i < pendingSamples.length; i++) {
            channelData[i] = pendingSamples[i] / 32768;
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
}

function pause() {
    if (!isPlaying) return;

    pausedAt = audioContext.currentTime - startTime;
    sourceNode.stop();
    isPlaying = false;
    playBtn.textContent = '▶';
}

function stop() {
    if (isPlaying) {
        sourceNode.stop();
        isPlaying = false;
    }
    pausedAt = 0;
    playBtn.textContent = '▶';
    updateTimeDisplay();
    timelineProgress.style.width = '0%';
    timelineCursor.style.left = '0%';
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

// Transfer audio from TP-7
async function runTransfer() {
    transferBtn.disabled = true;

    try {
        const samples = await transferAudio();
        transferredSamples = samples;
        transferredFilename = currentFilename;

        // Create WAV blob for later
        lastWavBlob = createWavBlob(samples);

        log(`Transfer complete: ${currentFilename}`, 'success');
        updateButtonStates();

    } catch (err) {
        log(`Transfer error: ${err.message}`, 'error');
        transferBtn.disabled = false;
    }
}

// Transcribe transferred audio
async function runTranscribe() {
    if (!transferredSamples) {
        log('No audio transferred yet', 'error');
        return;
    }

    transcribeBtn.disabled = true;

    try {
        const result = await transcribe(lastWavBlob);

        if (result) {
            displayTranscription(result, transferredSamples);
        }

    } catch (err) {
        log(`Transcribe error: ${err.message}`, 'error');
    }

    transcribeBtn.disabled = false;
}

// Refresh track info
async function refreshTrack() {
    if (!characteristic) return;

    pathBytes = null;
    currentFilename = null;
    // Track section stays visible, just update filename
    transferBtn.disabled = true;
    transcribeBtn.disabled = !transferredSamples;

    log('Refreshing track info...');
    await characteristic.writeValueWithoutResponse(frame(cmd(0x40, Date.now() & 0xFF)));

    await sleep(2000);

    if (pathBytes) {
        updateButtonStates();
        log('Track refreshed', 'success');
    } else {
        log('No file detected. Change track on TP-7 and try again.', 'error');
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
        tp7Stop();
    } else {
        tp7Play();
    }
});
tp7StopBtn.addEventListener('click', tp7Stop);
tp7Seek.addEventListener('input', () => {
    if (tp7FileDuration > 0) {
        const seconds = (tp7Seek.value / 100) * tp7FileDuration;
        tp7Current.textContent = formatTime(seconds);
    }
});
tp7Seek.addEventListener('change', () => {
    if (tp7FileDuration > 0) {
        const seconds = (tp7Seek.value / 100) * tp7FileDuration;
        tp7SeekTo(seconds);
    }
});

log('Ready. Connect to TP-7 to begin.');
