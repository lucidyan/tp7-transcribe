import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cmd, fileTransferPath, loadFileArgs, midi7bitUnpack, requestAudioArgs, uint32ToLE, wrapMidiMessage } from '../../js/lib/midi.js';
import { parsePacket } from '../../js/lib/protocol.js';
import { previewRange, previewStream } from '../../js/lib/preview.js';
import { transcribePieces } from '../../js/browser-asr.js';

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

test('Bluetooth blocks align with or without the sequence and opcode bytes', () => {
    for (const lead of [[], [0x47], [9, 0x47]]) {
        const s = previewStream(previewRange(48000,48000,0,0));
        for (let i=0;i<4;i++) {
            const bytes = [...lead, ...block(i*250)];
            s.receive({type:'data_first', payload:bytes.slice(0, 246)});
            s.receive({type:'data_cont', payload:bytes.slice(246, 1975)});
            s.receive(parsePacket(Uint8Array.from([4, ...bytes.slice(1975)])));
        }
        assert.equal(s.finish(false).length, 16000);
    }
    const s = previewStream(previewRange(48000,48000,0,0));
    s.receive({type:'data_first', payload:block(250)});
    assert.throws(() => s.receive({type:'data_first', payload:[1]}), /gap/);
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

test('embedded status bytes cannot report a successful session', () => {
    const frame = cmd(0x40, 1, [127, 0, 0x42, 1]);
    assert.equal(parsePacket(wrapMidiMessage(frame)), null);
    const wrong = cmd(0x42, 1, [1]);
    wrong[4] = 0x18;
    assert.equal(parsePacket(wrapMidiMessage(wrong)), null);
    assert.equal(parsePacket(wrapMidiMessage(cmd(0x42, 1, [1]).slice(0,-1))), null);
});


test('in-browser recognition times each piece and skips silence', async () => {
    const samples = new Int16Array(16000 * 70);
    samples.fill(8000, 0, 16000 * 25);          // speech, then 20 s of silence, then speech
    samples.fill(8000, 16000 * 45);
    const heard = [];
    const result = await transcribePieces(samples, async piece => { heard.push(piece.length); return ' text '; });
    assert.equal(heard.reduce((a, b) => a + b, 0) <= samples.length, true);
    assert.equal(result.segments[0].start, 0);
    assert.equal(result.segments.at(-1).end, 70);
    assert.ok(result.segments.every((s, i, all) => s.end > s.start && s.end <= 70 && (!i || s.start >= all[i-1].end)));
    assert.equal(result.text, result.segments.map(() => 'text').join(' '));
    assert.deepEqual(await transcribePieces(new Int16Array(16000), async () => 'ghost'), { text: '', segments: [] });
});
