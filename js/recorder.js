// Controls 1.1.17. Read state on demand, never write settings on connection.
import { state } from './state.js';
import { requestControl, updateButtonStates, tp7SeekTo } from './ble.js';
import { cmd, nextRid } from './lib/midi.js';
import { CMD } from './lib/constants.js';
import { log, formatTime } from './ui.js';

const byId = id => document.getElementById(id);
const options = byId('recorder-options');
const info = byId('recorder-info');
const cues = byId('cue-list');
const fields = [
    [1, 'playMode', 'play-mode', 2],
    [21, 'memo', 'memo-quality', 1],
    [24, 'rate', 'record-rate', 1],
    [25, 'bpm', 'record-tempo', 160]
];
let snapshot = null;

function locked() {
    return !byId('controls-firmware').checked || !state.sessionActive || state.selectionPending || !!state.transfer || state.batching;
}

function busy(item) {
    return !item || state.tp7Playing || state.tp7Recording || item.armed ||
        item.playing || item.recording || item.loop !== 0;
}

function update() {
    if (!state.sessionActive) reset();
    byId('read-info').disabled = locked();
    byId('read-cues').disabled = locked() || !state.pathBytes || state.tp7Recording;
    byId('apply-recorder').disabled = locked() || busy(snapshot);
    for (const btn of cues.children) btn.disabled = locked() || state.tp7Recording;
    for (const btn of document.querySelectorAll('[data-bars]')) {
        btn.disabled = locked() || !state.pathBytes || state.tp7Recording ||
            !snapshot || snapshot.tempo < 40 || snapshot.tempo > 200;
    }
}

function reset() {
    snapshot = null;
    options.hidden = true;
    cues.replaceChildren();
    info.textContent = 'Read the current take and recorder settings before making changes.';
}

function render(item) {
    snapshot = item;
    for (const [key, name, id] of fields) {
        if (key === 25) byId(id).value = item.bpm;
        else byId(id).selectedIndex = item[name];
    }
    const battery = item.battery == null ? 'unknown' : item.battery + '%';
    const free = item.freeBytes == null ? 'unknown' : (item.freeBytes / 2**30).toFixed(2) + ' GiB';
    const pairs = item.rate ? 3 : 6;
    const hz = item.rate ? 96000 : 48000;
    const minutes = tracks => Math.floor(item.freeBytes / (hz * 6 * tracks * 60));
    const estimate = item.freeBytes == null ? '' :
        ' · 24-bit PCM estimate ' + minutes(1) + ' min for one pair, ' + minutes(pairs) + ' min for ' + pairs +
        ' pairs at ' + hz / 1000 + ' kHz, before overhead';
    const loop = ['off', 'start set', 'active'][item.loop] ?? 'unknown';
    const tempo = item.tempo >= 40 && item.tempo <= 200 ? item.tempo + ' BPM · 4/4 jumps' : 'no file tempo';
    const transport = item.recording ? 'Recording' : item.armed ? 'Armed' : item.playing ? 'Playing' : 'Stopped';
    const start = item.loop && state.tp7SampleRate ? ' at ' + formatTime(item.loopFrame / state.tp7SampleRate) : '';
    info.textContent = [
        transport + ' · Battery ' + battery + ' · Free (cached) ' + free + estimate,
        item.cues + ' cues · Loop ' + loop + start + ' · ' + tempo,
        'Input mask 0x' + item.inputs.toString(16) + ' · Modes ' + item.modes.join('/') +
            ' · Gain steps ' + item.gains.join('/') + ' · Through ' + (item.through ? 'on' : 'off')
    ].join('\n');
    options.hidden = false;
}

function query(key = 0, value = 0) {
    return requestControl(cmd(CMD.LOAD_FILE, nextRid(), [123, key, value]),
        key ? 'Setting ' + key : 'Recorder info', e => e.type === 'device_info' && e.key === key);
}

async function run(action) {
    if (locked()) return;
    const { characteristic, revision } = state;
    const check = () => {
        if (revision !== state.revision || characteristic !== state.characteristic || !state.sessionActive) {
            throw new Error('File or session changed');
        }
    };
    state.selectionPending = true;
    updateButtonStates();
    try {
        await action(check);
    } catch (err) {
        reset();
        info.textContent = err.message + '. Read the recorder again.';
        log(info.textContent, 'error');
    } finally {
        state.selectionPending = false;
        updateButtonStates();
    }
}

async function listCues(check) {
    const item = await query();
    check();
    render(item);
    cues.replaceChildren();
    if (!state.tp7SampleRate || item.cues > 128) throw new Error('Invalid cue list');
    for (let i = 0; i < item.cues; i++) {
        const entry = await requestControl(cmd(CMD.LOAD_FILE, nextRid(), [122, i, 0]),
            'Cue ' + (i + 1), e => e.type === 'cue_point' && e.index === i);
        check();
        if (item.cues !== entry.count || entry.frame > state.tp7NumFrames) throw new Error('Cue list changed');
        const seconds = entry.frame / state.tp7SampleRate;
        const button = document.createElement('button');
        button.textContent = (i + 1) + ' · ' + formatTime(seconds) + (entry.note == null ? '' : ' · note ' + entry.note);
        button.disabled = true;
        button.onclick = () => tp7SeekTo(seconds).catch(err => log(err.message, 'error'));
        cues.append(button);
    }
}

async function apply(check) {
    if (busy(snapshot)) return;
    const pending = [];
    for (const [key, name, id, max] of fields) {
        const value = key === 25 ? byId(id).valueAsNumber : byId(id).selectedIndex;
        const raw = key === 25 ? value - 40 : value;
        if (!Number.isInteger(raw) || raw < 0 || raw > max) throw new Error('Invalid ' + name);
        if (value !== snapshot[name]) pending.push({ key, name, raw, value });
    }
    if (!pending.length) return;
    let item = await query();
    check();
    if (busy(item) || fields.some(([, name]) => item[name] !== snapshot[name])) {
        throw new Error('Recorder settings changed or recorder busy');
    }
    for (const { key, name, raw, value } of pending) {
        check();
        if (busy(item)) throw new Error('Recorder busy');
        item = await query(key, raw);
        check();
        if (item[name] !== value) throw new Error('Setting was not applied');
        log('Recorder confirmed ' + name + ' change');
    }
    render(item);
}

export function initRecorder() {
    byId('read-info').onclick = () => run(async check => {
        const item = await query();
        check();
        cues.replaceChildren();
        render(item);
    });
    byId('read-cues').onclick = () => run(listCues);
    byId('apply-recorder').onclick = () => run(apply);
    for (const btn of document.querySelectorAll('[data-bars]')) {
        btn.onclick = () => {
            if (!snapshot || btn.disabled) return;
            const bar = 240 / snapshot.tempo;
            const pos = state.tp7CurrentPosition / bar;
            const target = Number(btn.dataset.bars) > 0 ? Math.floor(pos + 0.001) + 1 : Math.ceil(pos - 0.001) - 1;
            tp7SeekTo(target * bar).catch(err => log(err.message, 'error'));
        };
    }
    document.addEventListener('tp7-controls', update);
    document.addEventListener('tp7-selection', reset);
    document.addEventListener('tp7-extension-off', reset);
}
