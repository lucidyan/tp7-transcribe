// One transfer owns its selected file and transport until cleanup finishes.
import { CMD } from './lib/constants.js';
import { cmd, nextRid, requestAudioArgs, fileTransferPath } from './lib/midi.js';
import { createWavBlob } from './lib/adpcm.js';
import { previewRange, previewStream } from './lib/preview.js';
import { elements, log, sleep } from './ui.js';
import { state } from './state.js';
import { updateButtonStates, resetPreviewAudio, requestReply, disconnect } from './ble.js';

const byId = id => document.getElementById(id);

// Always the first stereo pair, the whole take, normalized for speech recognition.
function plan() {
    return { track: 0, normalize: true, key: String(state.revision),
        range: previewRange(state.tp7SampleRate, state.tp7NumFrames, 0, 0) };
}

export function initTransfer() {
    document.addEventListener('tp7-controls', () => {
        const busy = !!state.transfer;
        byId('cancel-transfer').hidden = !busy;
        byId('resume-transfer').hidden = busy || !state.pathBytes || state.resume?.key !== String(state.revision) ||
            !state.sessionActive || state.tp7Recording || state.selectionPending;
    });
    byId('cancel-transfer').onclick = cancelTransfer;
    byId('resume-transfer').onclick = () => runTransfer({ resume: true });
}

export function cancelTransfer() {
    if (state.transfer) state.transfer.cancelled = true;
}

function assertOwner(job) {
    if (job.cancelled) throw new Error('Cancelled');
    if (job.error) throw job.error;
    if (job.port !== state.characteristic || job.connection !== state.connectionGeneration || !state.sessionActive) throw new Error('Session ended');
    if (job.revision !== state.revision || job.filename !== state.currentFilename || state.tp7Recording) {
        throw new Error('Selection changed during transfer');
    }
}

async function receive(job) {
    const { range, track, stream } = job;
    const offset = stream.count / 4;
    const sameSession = () => job.port === state.characteristic &&
        job.connection === state.connectionGeneration && state.sessionActive;
    let mayBeOpen = false;
    let mayBeStreaming = false;
    let finished = false;
    try {
        if (state.tp7Playing && !state.tp7DeviceMuted) {
            const ack = await requestReply(cmd(CMD.STOP_PLAYBACK, nextRid()), 'STOP_PLAYBACK',
                e => e.type === 'playback_state');
            if (ack.playing) throw new Error('Recorder still playing');
            assertOwner(job);
        }
        resetPreviewAudio();
        const open = cmd(CMD.ENTER_FILE_TRANSFER, nextRid(), fileTransferPath(job.path, track));
        mayBeOpen = true;
        try {
            const opened = await requestReply(open, 'ENTER_FILE_TRANSFER', e => e.type === 'file_transfer');
            if (!opened.active) {
                mayBeOpen = false;
                throw new Error('Recorder did not open the preview file');
            }
        } catch (error) {
            if (error.status || error.sent === false) mayBeOpen = false;
            throw error;
        }
        assertOwner(job);
        mayBeStreaming = job.receiving = true;
        job.last = Date.now();
        try {
            await requestReply(cmd(CMD.REQUEST_AUDIO, nextRid(),
                requestAudioArgs(range.start + offset, range.duration ? range.duration - offset : 0)),
                'REQUEST_AUDIO', e => e.type === 'ack');
        } catch (error) {
            if (error.status || error.sent === false) mayBeStreaming = false;
            throw error;
        }
        while (true) {
            await sleep(100);
            assertOwner(job);
            const elapsed = Date.now() - job.last;
            if (job.done || (stream.complete && elapsed >= 1000)) break;
            if (elapsed > 15000) throw new Error('Transfer stalled');
            const percent = Math.floor(stream.count * 100 / range.blocks);
            elements.transferBtn.textContent = 'Transferring ' + percent + '%';
            elements.transferBtn.style.setProperty('--progress', percent + '%');
        }
        const samples = stream.finish(job.normalize);
        finished = true;
        return samples;
    } finally {
        job.receiving = false;
        if (mayBeOpen && sameSession()) {
            if (mayBeStreaming && !finished && !job.done) {
                try {
                    await requestReply(cmd(CMD.ABORT_AUDIO, nextRid()), 'ABORT_AUDIO',
                        e => e.type === 'audio_complete' && e.aborted);
                } catch { /* The stream may already have finished. Verify the close below. */ }
            }
            if (sameSession()) {
                try {
                    const closed = await requestReply(cmd(CMD.QUIT_FILE_TRANSFER, nextRid()), 'QUIT_FILE_TRANSFER',
                        e => e.type === 'file_transfer');
                    if (closed.active) throw new Error('Recorder still has the preview file open');
                } catch (error) {
                    // An ambiguous close leaves the recorder's file ownership unknown.
                    if (sameSession()) disconnect();
                    throw error;
                }
            }
        }
    }
}

export async function runTransfer({ batch = false, resume = false } = {}) {
    if (!state.sessionActive || !state.characteristic || !state.pathBytes || state.selectionPending ||
        state.tp7Recording || state.transfer || state.transcribing || (state.batching && !batch)) return false;
    let job;
    try {
        const options = plan();
        const saved = resume && state.resume?.key === options.key ? state.resume.parts : [];
        job = { ...options, connection: state.connectionGeneration, revision: state.revision, port: state.characteristic, path: [...state.pathBytes],
            filename: state.currentFilename, take: state.selectedTake, stream: previewStream(options.range, saved) };
        state.transfer = job;
        state.resume = null;
        state.transferredSamples = state.transferredFilename = state.transferredTake = state.lastWavBlob = null;
        elements.downloadBtn.disabled = true;
        elements.transferBtn.textContent = 'Transferring…';
        elements.transferBtn.style.setProperty('--progress', '0%');
        updateButtonStates();
        log('Starting transfer...');
        const samples = await receive(job);
        assertOwner(job);
        const { start, duration } = job.range;
        const base = job.filename.split('/').pop().replace(/\.[^.]+$/, '');
        const name = base + (job.track ? '-track' + (job.track + 1) : '') +
            (start || duration ? '-' + start + 's-' + job.range.seconds + 's' : '') + '.wav';
        const blob = createWavBlob(samples);
        state.downloadName = name;
        state.lastWavBlob = blob;
        state.transferredFilename = job.filename;
        state.transferredTake = job.take;
        // An excerpt is a download. It must not replace a full transcript or drive the full timeline.
        state.transferredSamples = start || duration ? null : samples;
        elements.downloadBtn.disabled = false;
        log(`Decoded: ${job.range.seconds} s · ${Math.ceil(blob.size / 1024)} KB WAV`);
        log('Transfer complete', 'success');
        return true;
    } catch (err) {
        if (job && job.revision === state.revision && job.port === state.characteristic &&
            job.connection === state.connectionGeneration && state.sessionActive && !batch) {
            const parts = job.stream.checkpoint();
            if (parts.length) state.resume = { key: job.key, parts };
        }
        log('Transfer error — ' + err.message, 'error');
        return false;
    } finally {
        state.transfer = null;
        elements.transferBtn.style.removeProperty('--progress');
        updateButtonStates();
    }
}
