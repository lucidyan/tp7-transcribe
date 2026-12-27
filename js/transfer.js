// One transfer owns its selected file and transport until cleanup finishes.
import { CMD } from './lib/constants.js';
import { cmd, nextRid, requestAudioArgs, fileTransferPath } from './lib/midi.js';
import { createWavBlob } from './lib/adpcm.js';
import { previewRange, previewStream } from './lib/preview.js';
import { elements, log, sleep } from './ui.js';
import { state } from './state.js';
import { updateButtonStates, resetPreviewAudio, requestReply, disconnect } from './ble.js';

const byId = id => document.getElementById(id);

function plan(batch) {
    const track = batch ? 0 : Number(byId('preview-track').value);
    const start = batch ? 0 : byId('preview-start').valueAsNumber;
    const duration = batch ? 0 : byId('preview-length').valueAsNumber;
    if (!Number.isInteger(track) || track < 0 || track >= state.tp7NumTracks) throw new Error('Invalid track');
    const range = previewRange(state.tp7SampleRate, state.tp7NumFrames, start, duration);
    return { track, range, normalize: batch || byId('preview-normalize').checked,
        key: JSON.stringify([state.revision, track, start, duration]) };
}

export function initTransfer() {
    const picker = byId('preview-track');
    const hint = byId('preview-size');
    function refresh() {
        const busy = !!state.transfer;
        for (const field of document.querySelectorAll('#preview-options input, #preview-options select')) {
            field.disabled = busy;
        }
        byId('cancel-transfer').hidden = !busy;
        byId('resume-transfer').hidden = true;
        if (!state.pathBytes) { hint.textContent = ''; return; }
        try {
            const { range, key } = plan(false);
            hint.textContent = `${range.seconds} s · ${Math.ceil((44 + 2 * range.samples) / 1024)} KiB WAV` +
                (range.tail ? ` · last ${Math.round(1000 * range.tail)} ms only in original` : '');
            byId('resume-transfer').hidden = busy || state.resume?.key !== key ||
                !state.sessionActive || state.tp7Recording || state.selectionPending;
        } catch (e) {
            hint.textContent = e.message;
            elements.transferBtn.disabled = true;
        }
    }
    document.addEventListener('tp7-controls', refresh);
    document.addEventListener('tp7-selection', () => {
        picker.replaceChildren();
        for (let i = 0; i < Math.min(state.tp7NumTracks, 6); i++) {
            picker.add(new Option('Track ' + (i + 1), String(i)));
        }
        byId('preview-start').value = 0;
        byId('preview-length').value = 0;
    });
    byId('preview-options').addEventListener('input', updateButtonStates);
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
            elements.transferBtn.textContent = 'Transferring ' + Math.floor(stream.count * 100 / range.blocks) + '%';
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
        const options = plan(batch);
        const saved = resume && state.resume?.key === options.key ? state.resume.parts : [];
        job = { ...options, connection: state.connectionGeneration, revision: state.revision, port: state.characteristic, path: [...state.pathBytes],
            filename: state.currentFilename, take: state.selectedTake, stream: previewStream(options.range, saved) };
        state.transfer = job;
        state.resume = null;
        state.transferredSamples = state.transferredFilename = state.transferredTake = state.lastWavBlob = null;
        elements.downloadBtn.disabled = true;
        elements.transferBtn.textContent = 'Transferring…';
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
        updateButtonStates();
    }
}
