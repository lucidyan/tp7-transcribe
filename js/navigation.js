import { CMD } from './lib/constants.js';
import { cmd, nextRid } from './lib/midi.js';
import { elements, log, sleep } from './ui.js';
import { state } from './state.js';
import { registerSeenFile, getSeenFiles } from './storage.js';
import { requestControl, clearSelection, tp7LoadFile, tp7SeekTo, updateButtonStates } from './ble.js';

const status = document.getElementById('remote-status');
const files = document.getElementById('device-files');
const cancel = document.getElementById('stop-list');
let cancelled = false;

// Four decoded bytes are rejected by stock LOAD_FILE. Never try to skip
// by seeking to EOF or by moving through a browser's incomplete history.
async function control(op) {
    const result = await requestControl(cmd(CMD.LOAD_FILE, nextRid(), [125, op, 126]),
        'Controls firmware', evt => evt.type === 'control_status' && evt.op === op);
    if (!result.mode || result.count > 65535 || (result.count && result.index >= result.count)) {
        throw new Error('Invalid directory state');
    }
    state.controls = result;
    state.tp7Mode = result.mode;
    const selection = result.selected ? (result.index + 1) + ' / ' + result.count : 'Empty';
    const transport = result.recording ? 'Recording' : result.armed ? 'Armed' : result.playing ? 'Playing' : 'Paused';
    const mix = result.levels.map((value, i) => result.mutes[i] ? 'mute' : value + '%').join(' · ');
    status.textContent = [result.mode, selection, transport, 'Mix ' + mix].join(' · ');
    if (result.result === 2) throw new Error('Recorder busy');
    if (!result.result) throw new Error('No adjacent selection');
    return result;
}

async function listFolder() {
    const revision = state.revision;
    const { count, mode } = await control(9);
    if (state.revision !== revision) throw new Error('Selection changed during listing');
    files.replaceChildren();
    cancelled = false;
    cancel.hidden = false;
    let folder;
    for (let i = 0; i < count; i++) {
        if (cancelled) break;
        const entry = await requestControl(cmd(CMD.LOAD_FILE, nextRid(), [124, i & 255, i >>> 8]),
            'Directory entry', evt => evt.type === 'catalogue_entry' && evt.index === i);
        folder ??= entry.folder;
        if (state.revision !== revision || entry.folder !== folder || folder.split('/')[0] !== mode) {
            files.replaceChildren();
            throw new Error('Folder changed during listing');
        }
        if (cancelled) break;
        const button = document.createElement('button');
        button.textContent = (i + 1) + ' · ' + entry.filename;
        button.disabled = true;
        if (entry.kind === 0 && entry.stamp !== 0xffffffff) {
            // A listing entry must not replace the take metadata a TRACK_EVENT already supplied.
            const path = folder + '/' + entry.filename;
            if (!getSeenFiles().has(path)) registerSeenFile(path, { stamp: entry.stamp });
            button.dataset.loadable = 'yes';
            button.onclick = () => tp7LoadFile(entry.folder, entry.filename);
        }
        files.append(button);
        status.textContent = folder + ' · ' + (i + 1) + ' / ' + count;
    }
}

async function navigate(op) {
    if (!state.sessionActive || state.selectionPending || state.transfer || state.tp7Recording || state.batching) return;
    state.selectionPending = true;
    updateButtonStates();
    try {
        if (op === 'list') return await listFolder();
        const before = state.revision;
        const root = state.tp7Mode;
        const result = await control(op);
        if (op === 9) return;
        if (!result.selected) {
            clearSelection();
            return;
        }
        if (op >= 4 && root === result.mode) return;
        // The APP status is a snapshot. TRACK_EVENT owns the actual path.
        for (let i = 0; i < 60 && state.revision === before; i++) await sleep(50);
        if (state.revision === before) {
            clearSelection();
            throw new Error('No file event after navigation. Check the recorder.');
        }
    } catch (err) {
        status.textContent = err.message;
        log(err.message, 'error');
    } finally {
        cancel.hidden = true;
        state.selectionPending = false;
        updateButtonStates();
    }
}

export function initNavigation() {
    const enabled = document.getElementById('controls-firmware');
    enabled.onchange = () => {
        for (const el of document.querySelectorAll('[data-extension], .device-control')) el.hidden = !enabled.checked;
        if (!enabled.checked) document.dispatchEvent(new CustomEvent('tp7-extension-off'));
        updateButtonStates();
    };
    document.addEventListener('tp7-extension-off', () => {
        files.replaceChildren();
        status.textContent = 'Read state or list the current folder.';
    });
    cancel.onclick = () => { cancelled = true; };
    elements.tp7PrevBtn.onclick = () => navigate(0);
    elements.tp7NextBtn.onclick = () => navigate(1);
    document.querySelectorAll('[data-remote]').forEach(btn => {
        const op = btn.dataset.remote;
        btn.onclick = () => navigate(op === 'list' ? op : Number(op));
    });
    document.querySelectorAll('[data-jump]').forEach(btn => {
        btn.onclick = () => tp7SeekTo(state.tp7CurrentPosition + Number(btn.dataset.jump))
            .catch(err => log(err.message, 'error'));
    });
    document.addEventListener('tp7-selection', () => {
        files.replaceChildren();
        status.textContent = 'Read state or list the current folder.';
    });
    document.addEventListener('tp7-controls', () => {
        for (const btn of files.querySelectorAll('[data-loadable]')) {
            btn.disabled = !state.sessionActive || !!state.transfer || state.selectionPending || state.tp7Recording || state.batching;
        }
        if (!state.sessionActive) {
            files.replaceChildren();
            status.textContent = 'File navigation needs the TP-7 Controls patch.';
        }
    });
}
