import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clusterSpeakers, inheritShort, assignSpeakers, settleSpeakers, wordSegments, speakerText } from '../../js/lib/diarize.js';
import { packRanges, cutLong, timeLeft, chooseModel, chooseDevice } from '../../js/browser-asr.js';

const S = 16000;
// Three voices as directions in space, with a little per-print noise.
const voice = (which, noise) => [0, 1, 2].map(axis => (axis === which ? 1 : 0) + noise * (axis + 1) / 10);

test('voice prints cluster into speakers numbered by first appearance', () => {
    const prints = [voice(2, 0.1), voice(0, 0.2), voice(2, -0.1), voice(1, 0.1), voice(0, -0.2)];
    assert.deepEqual(clusterSpeakers(prints, prints.map(() => 5 * S)), [0, 1, 0, 2, 1]);
    assert.deepEqual(clusterSpeakers([], []), []);
    assert.deepEqual(clusterSpeakers([voice(0, 0)], [S / 10]), [0]);
});

test('a short print joins the nearest speaker instead of founding one', () => {
    const prints = [voice(0, 0), voice(1, 0), [0.6, 0.5, 0.4]];
    assert.deepEqual(clusterSpeakers(prints, [5 * S, 5 * S, S / 2]), [0, 1, 0]);
});

test('a tail cut by a window edge follows the turn it continues', () => {
    const stretches = [
        { start: 15 * S, end: 20 * S, samples: 5 * S, window: 10 * S, id: 1 },
        { start: 20 * S, end: 20.9 * S, samples: 0.9 * S, window: 20 * S, id: 2 },   // the tail, misheard as speaker 2…
        { start: 26 * S, end: 30 * S, samples: 4 * S, window: 20 * S, id: 2 }        // …of its own window
    ];
    assert.deepEqual(inheritShort(stretches, [0, 1, 1]), [0, 0, 1]);
});

test('a short phrase follows the longer stretch the segmenter heard as the same voice', () => {
    const stretches = [
        { start: 21 * S, end: 25 * S, samples: 4 * S, window: 20 * S, id: 1 },
        { start: 25 * S, end: 26 * S, samples: S, window: 20 * S, id: 2 },
        { start: 26.3 * S, end: 30 * S, samples: 3.7 * S, window: 20 * S, id: 2 }
    ];
    assert.deepEqual(inheritShort(stretches, [0, 0, 1]), [0, 1, 1]);
    // Nothing to lean on: the print's own label stands, and numbering stays without gaps.
    assert.deepEqual(inheritShort([{ start: 0, end: S, samples: S, window: 0, id: 1 }], [3]), [0]);
});

test('words take the speaker of the turn they overlap most', () => {
    const turns = [{ start: 0, end: 5, speaker: 0 }, { start: 5, end: 9, speaker: 1 }];
    const words = [{ text: 'a', start: 1, end: 1.5 }, { text: 'b', start: 4.8, end: 5.6 }, { text: 'c', start: 9.5, end: 9.9 }];
    assert.deepEqual(assignSpeakers(words, turns).map(w => w.speaker), [0, 1, 1]);
    assert.deepEqual(assignSpeakers(words, []), words);
});

test('words become segments that break on speaker change, pause and length', () => {
    const words = [
        { text: 'Hello', start: 0, end: 0.4, speaker: 0 }, { text: 'there.', start: 0.5, end: 0.9, speaker: 0 },
        { text: 'Hi.', start: 1.0, end: 1.3, speaker: 1 },
        { text: 'Later', start: 3, end: 3.4, speaker: 1 }
    ];
    assert.deepEqual(wordSegments(words), [
        { text: 'Hello there.', start: 0, end: 0.9, speaker: 0 },
        { text: 'Hi.', start: 1.0, end: 1.3, speaker: 1 },
        { text: 'Later', start: 3, end: 3.4, speaker: 1 }
    ]);
    const long = Array.from({ length: 40 }, (_, i) => ({ text: 'w', start: i * 0.5, end: i * 0.5 + 0.4 }));
    const segments = wordSegments(long);
    assert.ok(segments.length > 1 && segments.every(s => s.end - s.start <= 12 && !('speaker' in s)));
    assert.equal(speakerText(wordSegments(words)), 'Speaker 1: Hello there.\nSpeaker 2: Hi. Later');
    assert.equal(speakerText(wordSegments(words), false), 'Hello there.\nHi. Later');
    assert.equal(speakerText(segments.slice(0, 2)), segments.slice(0, 2).map(s => s.text).join(' '));
});

test('speech ranges pack into windows no longer than Whisper hears at once', () => {
    const ranges = [[0, 6], [7, 12], [13, 27], [29, 40], [41, 95]].map(r => r.map(v => v * S));
    assert.deepEqual(packRanges(ranges).map(r => r.map(v => v / S)), [[0, 27], [29, 40], [41, 95]]);
});

test('speech longer than one window is cut at its quietest moment', () => {
    const wav = new Float32Array(70 * S).fill(0.5);
    wav.fill(0, 25 * S, 25.2 * S);                       // a breath inside the first window's last third
    const pieces = cutLong(wav, 0, wav.length);
    assert.ok(Math.abs(pieces[0][1] / S - 25.1) < 0.1);
    assert.ok(pieces.every(([a, b]) => b - a <= 30 * S));
    assert.deepEqual([pieces[0][0], pieces.at(-1)[1]], [0, wav.length]);
    assert.ok(pieces.every(([a], i) => !i || a === pieces[i - 1][1]));
    assert.deepEqual(cutLong(wav, S, 9 * S), [[S, 9 * S]]);
});

test('a speaker change that lands inside a sentence moves to its end', () => {
    // Heard: "Поезд уже 6 минут стоит. Мы ждём." The turn boundary fell two words early.
    const said = [['Поезд', 1], ['уже', 1], ['6', 1], ['минут', 1], ['стоит.', 0], ['Мы', 0], ['ждём.', 0]];
    const words = said.map(([text, speaker], i) => ({ text, speaker, start: i * 0.4, end: i * 0.4 + 0.35 }));
    assert.deepEqual(settleSpeakers(words).map(w => w.speaker), [1, 1, 1, 1, 1, 0, 0]);
    // And one word late: "Нет я же не трогал чайник." belongs to whoever says most of it.
    const late = [['Нет', 1], ['я', 1], ['же', 1], ['не', 1], ['трогал', 0], ['чайник.', 0], ['Он', 0], ['уже', 0], ['остыл.', 0]]
        .map(([text, speaker], i) => ({ text, speaker, start: i * 0.4, end: i * 0.4 + 0.35 }));
    assert.deepEqual(settleSpeakers(late).map(w => w.speaker), [1, 1, 1, 1, 1, 1, 0, 0, 0]);
});

test('a pause ends a phrase, and a phrase truly shared by two voices is left alone', () => {
    const word = (text, speaker, start) => ({ text, speaker, start, end: start + 0.4 });
    // No punctuation: the pause between "да" and "нет" keeps the two one-word answers apart.
    assert.deepEqual(settleSpeakers([word('да', 0, 0), word('нет', 1, 2)]).map(w => w.speaker), [0, 1]);
    // Two seconds each without a pause or a full stop: nobody is outvoted.
    const shared = Array.from({ length: 10 }, (_, i) => word('слово', i < 5 ? 0 : 1, i * 0.45));
    assert.deepEqual(settleSpeakers(shared).map(w => w.speaker), [0, 0, 0, 0, 0, 1, 1, 1, 1, 1]);
    assert.deepEqual(settleSpeakers([]), []);
});

test('a long silence keeps speech ranges in separate windows', () => {
    const ranges = [[0, 1], [25, 27], [28, 29]].map(r => r.map(v => v * S));
    assert.deepEqual(packRanges(ranges).map(r => r.map(v => v / S)), [[0, 1], [25, 29]]);
});

test('a cut never leaves a sliver for the model to invent words in', () => {
    for (const seconds of [30.01, 30.2, 31, 60.1, 61.9, 95]) {
        const wav = new Float32Array(Math.round(seconds * S)).fill(0.3);
        const pieces = cutLong(wav, 0, wav.length);
        assert.ok(pieces.every(([a, b]) => b - a >= 2 * S && b - a <= 30 * S), `${seconds} s → ${pieces.map(([a, b]) => (b - a) / S)}`);
        assert.equal(pieces.at(-1)[1], wav.length);
    }
});

test('time left is estimated from finished pieces only', () => {
    assert.equal(timeLeft(0, 10, 0), '');
    assert.equal(timeLeft(2, 10, 10000), ' · about 40 s left');
    assert.equal(timeLeft(1, 60, 5000), ' · about 5 min left');
    assert.equal(timeLeft(10, 10, 50000), '');
});

test('an hour of dialogue clusters at once, and quick back-and-forth still tells voices apart', () => {
    const prints = Array.from({ length: 1500 }, (_, i) => {
        const print = new Array(256).fill(0).map((_, k) => Math.sin(i * 7 + k) * 0.05);
        print[i % 4] += 1;
        return print;
    });
    const t0 = Date.now();
    const labels = clusterSpeakers(prints, prints.map(() => 5 * S));
    assert.ok(Date.now() - t0 < 2000, `took ${Date.now() - t0} ms`);
    assert.deepEqual(labels.slice(0, 8), [0, 1, 2, 3, 0, 1, 2, 3]);
    assert.equal(new Set(labels).size, 4);
    // Every stretch under 1.5 s: still two speakers, not one.
    assert.deepEqual(clusterSpeakers([voice(0, 0.1), voice(1, 0.1), voice(0, -0.1)], [S / 2, S / 2, S / 2]), [0, 1, 0]);
});

test('abbreviations and numbered items do not end a sentence', () => {
    const word = (text, speaker, i) => ({ text, speaker, start: i * 0.3, end: i * 0.3 + 0.25 });
    const said = [['Это', 0], ['т.', 0], ['е.', 1], ['всё.', 1], ['Да.', 1]].map(([t, s], i) => word(t, s, i));
    assert.deepEqual(settleSpeakers(said).map(w => w.speaker), [0, 0, 0, 0, 1]);
});

test('a short stretch at a window edge follows its nearest neighbour, not the first listed', () => {
    const stretches = [
        { start: 0, end: 9.7 * S, samples: 9.7 * S, window: 0, id: 1 },          // 0.3 s away
        { start: 5 * S, end: 9.95 * S, samples: 4.95 * S, window: 0, id: 2 },    // 0.05 s away: the real neighbour
        { start: 10 * S, end: 10.8 * S, samples: 0.8 * S, window: 10 * S, id: 1 }
    ];
    assert.deepEqual(inheritShort(stretches, [0, 1, 0]), [0, 1, 1]);
});

test('a phone or a browser without WebGPU gets the small model, unless one is forced', () => {
    const mac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/140 Safari/537.36';
    const iphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 Version/26.0 Mobile Safari/604.1';
    assert.equal(chooseModel('auto', { gpu: true, userAgent: mac, touchPoints: 0 }), 'turbo');
    assert.equal(chooseModel('auto', { gpu: true, userAgent: iphone, touchPoints: 5 }), 'base');
    assert.equal(chooseModel('auto', { gpu: true, jspi: true, userAgent: iphone, touchPoints: 5 }), 'turbo');
    assert.equal(chooseModel('auto', { gpu: true, isolated: true, userAgent: iphone, touchPoints: 5 }), 'small');
    assert.equal(chooseModel('auto', { gpu: true, userAgent: mac, touchPoints: 5 }), 'base');   // an iPad says it is a Mac
    assert.equal(chooseModel('auto', { gpu: true, userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9)', touchPoints: 5 }), 'small');
    assert.equal(chooseModel('auto', { gpu: false, userAgent: mac, touchPoints: 0 }), 'small');
    assert.equal(chooseModel('turbo', { gpu: true, userAgent: iphone, touchPoints: 5 }), 'turbo');
    assert.equal(chooseModel('small', { gpu: true, userAgent: mac, touchPoints: 0 }), 'small');
    assert.equal(chooseModel('nonsense', { gpu: true, userAgent: mac, touchPoints: 0 }), 'turbo');
});

test('an iPhone or iPad runs the model on the processor even though it offers WebGPU', () => {
    const mac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/140 Safari/537.36';
    const iphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 Version/26.0 Mobile Safari/604.1';
    const android = 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/140 Mobile Safari/537.36';
    assert.equal(chooseDevice('auto', { gpu: true, userAgent: iphone, touchPoints: 5 }), 'wasm');
    assert.equal(chooseDevice('auto', { gpu: true, userAgent: mac, touchPoints: 5 }), 'wasm');      // iPad
    assert.equal(chooseDevice('auto', { gpu: true, userAgent: android, touchPoints: 5 }, 'small'), 'webgpu'); // keeps its pace on long recordings
    assert.equal(chooseDevice('auto', { gpu: true, userAgent: android, touchPoints: 5 }, 'turbo'), 'webgpu');
    assert.equal(chooseDevice('auto', { gpu: true, userAgent: mac, touchPoints: 0 }), 'webgpu');
    assert.equal(chooseDevice('auto', { gpu: false, userAgent: mac, touchPoints: 0 }), 'wasm');
    assert.equal(chooseDevice('webgpu', { gpu: true, userAgent: iphone, touchPoints: 5 }), 'webgpu');
    assert.equal(chooseDevice('auto', { gpu: true, jspi: true, userAgent: iphone, touchPoints: 5 }, 'turbo'), 'webgpu');
    assert.equal(chooseDevice('auto', { gpu: true, jspi: true, userAgent: iphone, touchPoints: 5 }, 'small'), 'wasm');
    assert.equal(chooseDevice('auto', { gpu: true, jspi: false, userAgent: iphone, touchPoints: 5 }, 'turbo'), 'wasm');
});
