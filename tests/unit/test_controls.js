import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cmd, fileTransferPath, loadFileArgs, midi7bitUnpack, requestAudioArgs, uint32ToLE, wrapMidiMessage } from '../../js/lib/midi.js';
import { parsePacket } from '../../js/lib/protocol.js';
import { previewRange, previewStream } from '../../js/lib/preview.js';
import { readPcm, exportPcm } from '../../js/lib/pcm.js';

const packet = (command, args) => parsePacket(wrapMidiMessage(cmd(command, 0, args)));

test('LOAD_FILE packs the entire command, including long UTF-8 fields', () => {
    for (const name of ['Пример.wav', 'café.wav', 'cafe\u0301.wav', '日本語.flac', 'take🎙.wav']) {
        const path = loadFileArgs('library/音楽', name);
        const raw = cmd(74, 0xabc, path);
        assert.deepEqual(Array.from(raw.slice(6, 9)), [0x75, 0x3c, 127]);
        assert.ok(raw.slice(1, -1).every(n => n < 128));
        assert.deepEqual(midi7bitUnpack(raw.slice(9, -1)), [74, ...path]);
        const evt = packet(75, [...uint32ToLE(48000), ...uint32ToLE(480000), 2, 46, 1, 5, 15, 10, 0, ...path]);
        assert.equal(evt.filename, name);
        assert.equal(evt.folder, 'library/音楽');
        assert.deepEqual(fileTransferPath(evt.pathBytes, 1), [1, ...path]);
    }
    assert.deepEqual(Array.from(cmd(74, 128, loadFileArgs('library', 'a'))).slice(9),
        [0, 74, 108, 105, 98, 114, 97, 114, 0, 121, 0, 97, 0, 247]);
});

test('REQUEST_AUDIO carries LE32 seconds and length, no track byte', () => {
    assert.deepEqual(requestAudioArgs(300, 128), [44, 1, 0, 0, 128, 0, 0, 0]);
    assert.deepEqual(Array.from(cmd(70, 0, requestAudioArgs(300, 128))).slice(9),
        [32, 70, 44, 1, 0, 0, 0, 0, 0, 0, 0, 247]);
    assert.throws(() => requestAudioArgs(-1));
    assert.throws(() => fileTransferPath([0], 6));
});

test('parse action state, including empty folder and a catalogue entry', () => {
    const status = packet(86, [9, 1, 0, 0, 0, 0, 0, ...new Array(20).fill(0)]);
    assert.equal(status.mode, 'library');
    assert.equal(status.selected, false);
    assert.equal(status.count, 0);
    const entry = packet(87, [128, 1, 0, 1, 0, 0, 0, ...new TextEncoder().encode('Пример.wav\0library/a\0')]);
    assert.equal(entry.index, 384);
    assert.equal(entry.filename, 'Пример.wav');
    assert.equal(entry.folder, 'library/a');
    assert.equal(packet(87, [1,2,3]), null);
});

const block = ms => Uint8Array.from([...uint32ToLE(ms), 1,0,0, ...new Uint8Array(2000)]);
test('complete blocks and resume at both recording rates', () => {
    for (const rate of [48000,96000]) {
        const range = previewRange(rate, rate*32+1, 30, 0);
        assert.equal(range.blocks, 8);
        assert.ok(range.tail > 0);
        const first = previewStream(range);
        for (let i=0;i<5;i++) first.receive({type:'audio_block', payload:block(30000 + i*250)});
        assert.throws(() => first.finish(true), /Incomplete/);
        assert.equal(first.checkpoint().length, 4);
        const next = previewStream(range, first.checkpoint());
        for (let i=4;i<8;i++) {
            const bytes = block(30000+i*250);
            next.receive({type:'data_first', payload:bytes.slice(0, 111)});
            next.receive({type:'data_cont', payload:bytes.slice(111)});
        }
        assert.equal(next.finish(false).length, 32000);
        assert.equal(next.finish(false)[0], 256);
        assert.equal(next.finish(true)[0], 0);
    }
});

test('reject missing first, middle, tail, malformed and duplicate blocks', () => {
    const s = previewStream(previewRange(48000,480000,0,0));
    const add = ms => s.receive({type:'audio_block',payload:block(ms)});
    assert.throws(() => add(250), /gap/);
    assert.throws(() => s.receive({type:'audio_block',payload:block(0).slice(0,207)}), /Malformed/);
    add(0);
    assert.throws(() => add(500), /gap/);
    assert.throws(() => add(0), /gap/);
    assert.throws(() => s.finish(false), /Incomplete/);
    assert.throws(() => s.receive({type:'data_cont',payload:[1]}), /first/);
    assert.throws(() => previewRange(48000,480000,9,2));
});

test('PCM exports preserve separate left and right, bit depth, range and source bytes', async () => {
    for (const width of [2,3,4]) {
        const fmt = { rate:48000, channels:2, frames:96000, stride:width*2, offset:0, width };
        const data = new Uint8Array(fmt.frames*fmt.stride);
        for (let i=0;i<data.length;i+=fmt.stride) {
            data[i] = 42;
            data.fill(255,i+width,i+fmt.stride);
            data[i+width] = 214;
        }
        const source = new Blob([data]);
        const stereo = await exportPcm(source, fmt, [0,1]);
        const actual = await readPcm(stereo);
        assert.deepEqual(actual,{...fmt, offset:44});
        assert.deepEqual(new Uint8Array(await stereo.slice(44).arrayBuffer()),data);
        for (const [which,expected] of [[0,42],[1,214]]) {
            const side = await exportPcm(stereo, actual, [which], false, 1, 1);
            assert.equal((await readPcm(side)).frames, 48000);
            assert.equal(new Uint8Array(await side.slice(44,45).arrayBuffer())[0], expected);
        }
        const mix = await exportPcm(stereo, actual, [0,1], true);
        assert.ok(new Uint8Array(await mix.slice(44).arrayBuffer()).every(v=>v===0));
        await assert.rejects(readPcm(stereo.slice(0,-1)),/Truncated/);
    }
});

test('embedded status bytes cannot report a successful session', () => {
    const frame = cmd(0x40, 1, [127, 0, 0x42, 1]);
    assert.equal(parsePacket(wrapMidiMessage(frame)), null);
    const wrong = cmd(0x42, 1, [1]);
    wrong[4] = 0x18;
    assert.equal(parsePacket(wrapMidiMessage(wrong)), null);
    assert.equal(parsePacket(wrapMidiMessage(cmd(0x42, 1, [1]).slice(0,-1))), null);
});

test('empty fuel gauge and invalid free cluster cache are unknown', () => {
    const args = new Array(43).fill(0);
    args[1] = 255;
    args[2] = 3;
    args.fill(255, 3, 7);
    args[8] = 16;
    args[11] = 8;
    const info = packet(88, args);
    assert.equal(info.battery, null);
    assert.equal(info.freeBytes, null);
    assert.equal(packet(89, [1, 1, 2, 0, 0, 0, 0]), null);
});
