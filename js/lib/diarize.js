// Speaker bookkeeping: pure maths, no models and no DOM.

// Cosine distance under which two voice prints are the same person. Tuned on WeSpeaker ResNet34 prints.
const SAME_SPEAKER = 0.6;
// A print from less than this much speech is too noisy to found a speaker on.
const RELIABLE_SAMPLES = 1.5 * 16000;

function distance(a, b) {
    let dot = 0, aa = 0, bb = 0;
    for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; aa += a[i] * a[i]; bb += b[i] * b[i]; }
    return 1 - dot / (Math.sqrt(aa * bb) || 1);
}

/**
 * Voice prints → a speaker number for each, numbered in order of first appearance.
 * Long prints, longest first, each join the nearest existing speaker or found a new one; speakers that turn
 * out to be the same person are then merged. Short prints join the nearest speaker. The work grows with
 * prints × speakers, so an hour of dialogue takes a moment, not minutes.
 * @param {number[][]} prints
 * @param {number[]} samples - how much speech each print was taken from
 */
export function clusterSpeakers(prints, samples) {
    if (!prints.length) return [];
    const all = prints.map((_, i) => i);
    let reliable = all.filter(i => samples[i] >= RELIABLE_SAMPLES);
    // Nothing but short stretches (quick back-and-forth): they are all there is to tell voices by.
    if (!reliable.length) reliable = all;
    const groups = []; // { sum: centroid × count, members }
    const nearest = print => {
        let best = -1, d = Infinity;
        groups.forEach((g, k) => { const dk = distance(print, g.sum); if (dk < d) { d = dk; best = k; } });
        return [best, d];
    };
    const add = (g, i) => { g.members.push(i); for (let k = 0; k < g.sum.length; k++) g.sum[k] += prints[i][k]; };
    for (const i of [...reliable].sort((a, b) => samples[b] - samples[a])) {
        const [k, d] = nearest(prints[i]);
        if (d < SAME_SPEAKER) add(groups[k], i);
        else groups.push({ sum: [...prints[i]], members: [i] });
    }
    for (;;) {
        let best = SAME_SPEAKER, pair = null;
        for (let a = 0; a < groups.length; a++) {
            for (let b = a + 1; b < groups.length; b++) {
                const d = distance(groups[a].sum, groups[b].sum);
                if (d < best) { best = d; pair = [a, b]; }
            }
        }
        if (!pair) break;
        for (const i of groups.splice(pair[1], 1)[0].members) add(groups[pair[0]], i);
    }
    const group = new Array(prints.length);
    groups.forEach((g, k) => { for (const i of g.members) group[i] = k; });
    for (const i of all) if (group[i] === undefined) group[i] = nearest(prints[i])[0];
    const order = [];
    return group.map(g => (order.includes(g) ? order : (order.push(g), order)).indexOf(g));
}

/**
 * A short stretch of voice gives a noisy print. When it directly continues a longer stretch (the tail of a turn
 * cut by a window edge), trust the neighbour over the print.
 * Otherwise trust the segmenter, which heard it as the same local speaker as a longer stretch in its window.
 * @param {{start: number, end: number, samples: number, window: number, id: number}[]} stretches - in samples,
 *   one per print; `id` is the segmenter's speaker number, meaningful only inside its `window`
 * @param {number[]} labels - from clusterSpeakers
 */
export function inheritShort(stretches, labels, gap = 0.35 * 16000) {
    const order = [];
    return labels.map((label, i) => {
        const me = stretches[i];
        if (me.samples >= RELIABLE_SAMPLES) return label;
        const long = stretches.map((s, j) => j).filter(j => j !== i && stretches[j].samples >= RELIABLE_SAMPLES);
        const edge = j => Math.min(Math.abs(me.start - stretches[j].end), Math.abs(stretches[j].start - me.end));
        const acrossEdge = long.filter(j => stretches[j].window !== me.window && edge(j) <= gap)
            .sort((a, b) => edge(a) - edge(b))[0];
        if (acrossEdge !== undefined) return labels[acrossEdge];
        const same = long.filter(j => stretches[j].window === me.window && stretches[j].id === me.id)
            .sort((a, b) => Math.abs(stretches[a].start - me.start) - Math.abs(stretches[b].start - me.start))[0];
        return same !== undefined ? labels[same] : label;
    }).map(label => (order.includes(label) ? order : (order.push(label), order)).indexOf(label)); // no gaps in numbering
}

/** Give each word the speaker of the turn it overlaps most, else of the nearest turn. Words keep their order. */
export function assignSpeakers(words, turns) {
    if (!turns.length) return words;
    return words.map(word => {
        let best = null, score = -Infinity;
        for (const turn of turns) {
            const overlap = Math.min(word.end, turn.end) - Math.max(word.start, turn.start);
            if (overlap > score) { score = overlap; best = turn; }
        }
        return { ...word, speaker: best.speaker };
    });
}

/** "Привет." before "Как" ends a sentence; "т." before "е." or "1." before "пункт" does not. */
function endsSentence(text, next) {
    if (/[!?…]["»”)]*$/.test(text)) return true;
    if (!/\.["»”)]*$/.test(text)) return false;
    const first = next.match(/\p{L}/u)?.[0];
    return !first || first !== first.toLowerCase();
}

/**
 * Turn boundaries and word times are each off by a few hundred milliseconds, so a change of speaker can land
 * a word or two inside a sentence. People change at sentence ends and pauses: give each phrase (up to closing
 * punctuation or a pause) to whoever holds most of it. A phrase really shared by two voices, each with at
 * least `shared` seconds of it, keeps its word-by-word speakers.
 */
export function settleSpeakers(words, pause = 0.5, shared = 1.5) {
    const settled = [];
    let phrase = [];
    words.forEach((word, i) => {
        phrase.push(word);
        const next = words[i + 1];
        if (next && !endsSentence(word.text, next.text) && next.start - word.end < pause) return;
        const held = new Map();
        for (const w of phrase) held.set(w.speaker, (held.get(w.speaker) || 0) + Math.max(w.end - w.start, 0.05));
        const ranked = [...held].sort((a, b) => b[1] - a[1]);
        const split = ranked.length > 1 && ranked[1][1] >= shared;
        for (const w of phrase) settled.push(split ? w : { ...w, speaker: ranked[0][0] });
        phrase = [];
    });
    return settled;
}

/** Plain text of a transcript: one paragraph per speaker turn when speakers are known, named unless `labels` is off. */
export function speakerText(segments, labels = true) {
    if (!segments.some(s => s.speaker !== undefined)) return segments.map(s => s.text).join(' ');
    const lines = [];
    let previous;
    for (const s of segments) {
        const text = (s.text || s.word || '').trim();
        if (s.speaker === previous) lines[lines.length - 1] += ' ' + text;
        else lines.push((labels ? `Speaker ${s.speaker + 1}: ` : '') + text);
        previous = s.speaker;
    }
    return lines.join('\n');
}

/** Words → readable segments: a new one when the speaker changes, after a pause, or once it gets long. */
export function wordSegments(words, pause = 0.7, longest = 12) {
    const segments = [];
    for (const word of words) {
        const last = segments.at(-1);
        if (last && last.speaker === word.speaker && word.start - last.end < pause && word.end - last.start < longest) {
            last.text += ' ' + word.text;
            last.end = word.end;
        } else {
            segments.push({ text: word.text, start: word.start, end: word.end,
                ...(word.speaker === undefined ? {} : { speaker: word.speaker }) });
        }
    }
    return segments;
}
