// TP-7 Transcriber - BLE Audio Transfer + OpenAI Whisper
// =====================================================

// TP-7 BLE UUIDs (from protocol documentation)
const TE_CUSTOM_SERVICE = 'cc12911c-ce96-4100-9db2-35b1b534d5cf';
const TE_CHARACTERISTIC = '36a339c2-991a-486a-acfe-c840b39ae499';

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
let tp7FileDuration = 0;
let tp7CurrentPosition = 0;
let transferredFilename = null;
let transferredSamples = null;
let pendingSamples = null;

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

// Load saved API key
const savedKey = localStorage.getItem('openai-api-key');
if (savedKey) {
    apiKeyInput.value = savedKey;
} else {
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
    if (!seconds || seconds < 0) return '0:00';
    const m = Math.floor(seconds / 60);
    const s = Math.floor(seconds % 60);
    return `${m}:${s.toString().padStart(2, '0')}`;
}

// BLE MIDI framing
function frame(sysex) {
    const ts = Date.now() & 0x1FFF;
    const packet = new Uint8Array(1 + 2 + (sysex.length - 1) + 1 + 1);
    let idx = 0;
    packet[idx++] = 0x01;
    packet[idx++] = ((ts >> 7) & 0x3F) | 0x80;
    packet[idx++] = (ts & 0x7F) | 0x80;
    for (let i = 0; i < sysex.length - 1; i++) {
        packet[idx++] = sysex[i];
    }
    packet[idx++] = (ts & 0x7E) | 0x80;
    packet[idx++] = sysex[sysex.length - 1];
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
        if (packets.length % 200 === 0) {
            const totalBytes = packets.reduce((sum, p) => sum + p.payload.length, 0);
            const pct = Math.min(95, Math.round(packets.length / 100));
            log(`Transfer: ${pct}% (${Math.round(totalBytes/1024)}KB)`);
            setProgress(pct);
        }
    } else if (pktType === 0x01) { // MIDI event
        // Look for event markers in packet
        for (let i = 3; i < data.length - 5; i++) {
            const evt = data[i];

            // TRACK_EVENT (0x4B) - file info
            if (evt === 0x4b) {
                // Extract filename from remaining bytes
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
                    const cleanName = str.slice(idx).replace(/\0/g, '').replace('.wav', '');
                    currentFilename = cleanName;
                    log(`File: ${cleanName}`, 'success');
                    filenameEl.textContent = cleanName;
                    trackSection.classList.remove('hidden');
                    updateButtonStates();
                }
                break;
            }

            // POSITION_EVENT (0x4D) - playback position
            if (evt === 0x4d && i + 4 < data.length) {
                // Position: 4 bytes, 7-bit encoded
                const pos = data[i+1] | (data[i+2] << 7) | (data[i+3] << 14) | (data[i+4] << 21);
                const seconds = pos / 16000;
                tp7CurrentPosition = seconds;
                tp7Current.textContent = formatTime(seconds);

                // Update slider if we have duration
                if (tp7FileDuration > 0) {
                    tp7Seek.value = (seconds / tp7FileDuration) * 100;
                } else if (seconds > 0) {
                    // Estimate duration from position
                    tp7FileDuration = seconds + 60;
                    tp7Duration.textContent = '~' + formatTime(tp7FileDuration);
                }
                break;
            }

            // PLAYBACK_STATE (0x4E)
            if (evt === 0x4e && i + 1 < data.length) {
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
        await characteristic.writeValueWithoutResponse(frame(cmd(0x40, 1)));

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
    transcribeBtn.disabled = true;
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
    await characteristic.writeValueWithoutResponse(frame(cmd(0x50, Date.now() & 0x7F)));
    tp7Playing = true;
    tp7PlayBtn.textContent = '⏸';
}

async function tp7Stop() {
    if (!characteristic) return;

    // If already stopped and has position, reset to start
    if (!tp7Playing && tp7CurrentPosition > 1) {
        log('TP-7: Reset to start');
        await tp7SeekTo(0);
        tp7CurrentPosition = 0;
        tp7Current.textContent = '0:00';
        tp7Seek.value = 0;
        return;
    }

    log('TP-7: Stop');
    await characteristic.writeValueWithoutResponse(frame(cmd(0x51, Date.now() & 0x7F)));
    tp7Playing = false;
    tp7PlayBtn.textContent = '▶';
}

async function tp7SeekTo(seconds) {
    if (!characteristic) return;
    const samples = Math.floor(seconds * 16000);
    const args = [
        samples & 0x7F,
        (samples >> 7) & 0x7F,
        (samples >> 14) & 0x7F,
        (samples >> 21) & 0x7F
    ];
    await characteristic.writeValueWithoutResponse(frame(cmd(0x4C, Date.now() & 0x7F, args)));
}

// Next track: seek to end while playing, then auto-advances and refresh
async function tp7NextTrack() {
    if (!characteristic) return;
    log('TP-7: Next track');

    // Start playing if not already
    if (!tp7Playing) {
        await tp7Play();
        await sleep(200);
    }

    // Seek to near-end (high position triggers track change)
    const endSamples = 0x7F7F7F7F; // Max position
    const args = [
        endSamples & 0x7F,
        (endSamples >> 7) & 0x7F,
        (endSamples >> 14) & 0x7F,
        (endSamples >> 21) & 0x7F
    ];
    await characteristic.writeValueWithoutResponse(frame(cmd(0x4C, Date.now() & 0x7F, args)));

    // Wait and refresh track info
    await sleep(1500);
    await refreshTrack();
}

// Previous track: seek to start, stop, seek to end-1 of previous
async function tp7PrevTrack() {
    if (!characteristic) return;
    log('TP-7: Previous track');

    // Seek to beginning first
    await tp7SeekTo(0);
    await sleep(200);

    // Start playing
    if (!tp7Playing) {
        await tp7Play();
        await sleep(200);
    }

    // Seek to 0 triggers prev track when at start
    await tp7SeekTo(0);
    await sleep(500);

    // Try seeking backwards (negative/wrap)
    const args = [0x7F, 0x7F, 0x7F, 0x7F];
    await characteristic.writeValueWithoutResponse(frame(cmd(0x4C, Date.now() & 0x7F, args)));

    await sleep(1500);
    await refreshTrack();
}

// Transfer audio from TP-7
async function transferAudio() {
    packets = [];
    setProgress(0);

    log('Starting transfer...');
    const pathArray = [0].concat(Array.from(pathBytes));
    await characteristic.writeValueWithoutResponse(frame(cmd(0x43, 2, pathArray)));
    await sleep(1000);

    log('Requesting audio...');
    await characteristic.writeValueWithoutResponse(frame(cmd(0x46, 3, [0, 0, 0, 0, 0, 0x7f, 0x7f, 0x7f, 0x7f])));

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

    // Close transfer
    await characteristic.writeValueWithoutResponse(frame(cmd(0x44, 4)));
    await sleep(300);
    await characteristic.writeValueWithoutResponse(frame(cmd(0x41, 5)));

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
    setProgress(0); // Reset progress bar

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
    const apiKey = apiKeyInput.value;
    if (!apiKey) {
        log('Enter OpenAI API key in Settings', 'error');
        return null;
    }

    log('Transcribing...');

    const formData = new FormData();
    formData.append('file', wavBlob, 'audio.wav');
    formData.append('model', 'whisper-1');
    formData.append('response_format', 'verbose_json');
    formData.append('timestamp_granularities[]', 'word');
    formData.append('prompt', 'Hello, welcome. This is a transcription with proper punctuation.');

    try {
        const response = await fetch('https://api.openai.com/v1/audio/transcriptions', {
            method: 'POST',
            headers: { 'Authorization': `Bearer ${apiKey}` },
            body: formData
        });

        if (!response.ok) {
            const err = await response.json();
            throw new Error(err.error?.message || 'Failed');
        }

        const result = await response.json();
        log('Transcription complete', 'success');
        return result;

    } catch (err) {
        log(`Error: ${err.message}`, 'error');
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

    // Simple display - just show the text
    transcriptionEl.textContent = transcriptionText;

    // Store words for highlighting if available
    words = result.words || [];
    const duration = samples.length / 16000;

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

// Audio playback
async function play() {
    if (!pendingSamples && !audioBuffer) return;

    if (isPlaying) {
        pause();
        return;
    }

    // Create AudioContext on user gesture (iOS requirement)
    if (!audioContext) {
        audioContext = new (window.AudioContext || window.webkitAudioContext)();
        log('AudioContext created');
    }

    // Resume if suspended (iOS)
    if (audioContext.state === 'suspended') {
        await audioContext.resume();
        log('AudioContext resumed');
    }

    // Create buffer if needed
    if (!audioBuffer && pendingSamples) {
        audioBuffer = audioContext.createBuffer(1, pendingSamples.length, 16000);
        const channelData = audioBuffer.getChannelData(0);
        for (let i = 0; i < pendingSamples.length; i++) {
            channelData[i] = pendingSamples[i] / 32768;
        }
        log('Audio buffer created');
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
    currentTimeEl.textContent = '0:00';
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
    currentTimeEl.textContent = formatTime(time);
    highlightWord(time);
    if (wasPlaying) play();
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
    document.querySelectorAll('.timeline-word.active').forEach(el => {
        el.classList.remove('active');
    });

    for (let i = 0; i < words.length; i++) {
        if (time >= words[i].start && time < words[i].end) {
            const markerEl = timelineWords.querySelector(`[data-index="${i}"]`);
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
    tp7Duration.textContent = '--:--';
    transferBtn.disabled = true;

    log('Refreshing...');
    await characteristic.writeValueWithoutResponse(frame(cmd(0x40, Date.now() & 0x7F)));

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
        tp7Stop();
    } else {
        tp7Play();
    }
});

tp7StopBtn.addEventListener('click', tp7Stop);
tp7PrevBtn.addEventListener('click', tp7PrevTrack);
tp7NextBtn.addEventListener('click', tp7NextTrack);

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
