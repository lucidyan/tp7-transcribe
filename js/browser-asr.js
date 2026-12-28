// Speech recognition inside the page. Audio never leaves the browser; models download once into its cache.
//   voice detector (Silero VAD) → speech ranges → words (Whisper) → speakers (pyannote + WeSpeaker)
import { assignSpeakers, settleSpeakers, wordSegments, speakerText } from './lib/diarize.js';

const RATE = 16000;
// One worker per engine, kept between transcriptions so the models stay loaded.
const workers = {};

/** A worker whose replies are matched by id; `status` hears its progress. */
function engine(name, url, status) {
    if (workers[name]) {
        workers[name].status = status;
        return workers[name];
    }
    const worker = new Worker(url, { type: 'module' });
    const self = { worker, status, waiting: new Map(), shown: -1 };
    const fail = error => {
        for (const { reject } of self.waiting.values()) reject(error);
        self.waiting.clear();
    };
    worker.onmessage = ({ data }) => {
        if (data.type === 'progress') {
            // The first files are a few kilobytes of settings: "100% of 0 MB" says nothing useful.
            if (data.total < 2**20) return;
            const pct = Math.floor(data.done / data.total * 10) * 10;
            if (pct !== self.shown) self.status(`Downloading ${data.what || 'models'}: ${self.shown = pct}% of ${Math.round(data.total / 2**20)} MB`);
        } else if (data.type === 'stage') self.status(data.text);
        else if (data.type === 'error') fail(new Error(data.message));
        else if (data.type === 'done') self.waiting.get(data.id)?.resolve(data);
    };
    worker.onerror = e => fail(new Error(e.message || 'Speech worker failed to start'));
    self.fail = fail;
    self.call = (message, transfer = [], id = crypto.randomUUID()) => new Promise((resolve, reject) => {
        self.waiting.set(id, { resolve, reject });
        worker.postMessage({ ...message, id }, transfer);
    }).finally(() => self.waiting.delete(id));
    return workers[name] = self;
}

function stopAll() {
    for (const name of Object.keys(workers)) {
        workers[name].worker.terminate();
        // A terminated worker never answers: nobody may be left waiting for it.
        workers[name].fail(new Error('Speech worker stopped'));
        delete workers[name];
    }
}

const HOP = 512; // Silero VAD hears 32 ms at a time
const PAUSE = 0.5 * RATE / HOP;
const MIN_RANGE = 3 * RATE / HOP;
const PAD = 0.15 * RATE;

/** One voice flag per 32 ms of audio, from Silero VAD in the speaker worker (it stays loaded for the speakers). */
async function voiceFlags(wav, status) {
    const copy = wav.slice();
    const quiet = text => text.startsWith('Downloading') && status(text);
    return (await engine('voices', new URL('./asr-worker.js', import.meta.url), quiet).call({ type: 'voice', audio: copy }, [copy.buffer])).flags;
}

/** Voice flags → [start, end) sample ranges of speech: split at pauses, short phrases joined to their neighbour. */
export function speechRanges(flags, total) {
    const runs = [];
    let run = null;
    flags.forEach((voice, i) => {
        if (!voice) return;
        if (!run || i - run.last >= PAUSE) runs.push(run = { start: i, last: i, voiced: 0 });
        run.last = i;
        run.voiced++;
    });
    const ranges = [];
    let previous = null;
    // Under 0.2 s of voice is a click or a breath, not speech.
    for (const next of runs.filter(r => r.voiced >= 12)) {
        // A phrase under 3 s is cheaper and reads better together with what follows, unless that is far away.
        if (previous && previous.last - previous.start < MIN_RANGE && next.start - previous.last < 4 * PAUSE) {
            previous.last = next.last;
            ranges.at(-1)[1] = Math.min(total, (next.last + 1) * HOP + PAD);
            continue;
        }
        previous = next;
        ranges.push([Math.max(ranges.at(-1)?.[1] ?? 0, next.start * HOP - PAD), Math.min(total, (next.last + 1) * HOP + PAD)]);
    }
    return ranges;
}

/**
 * Join neighbouring speech ranges into windows of at most `seconds`. Whisper always computes a full 30 s
 * window, so six short phrases in one window cost a sixth of six windows. Ranges further apart than `gap`
 * stay separate: a long silence inside a window is where Whisper invents words.
 */
export function packRanges(ranges, seconds = 28, gap = 3) {
    const packed = [];
    for (const [from, to] of ranges) {
        const last = packed.at(-1);
        if (last && to - last[0] <= seconds * RATE && from - last[1] <= gap * RATE) last[1] = to;
        else packed.push([from, to]);
    }
    return packed;
}

/**
 * Whisper hears 30 s at a time. A stretch of speech with no pause that long is cut at its quietest 50 ms,
 * so a cut rarely lands inside a word. No piece is left shorter than two seconds: a sliver of audio is
 * another place where Whisper invents words.
 * @returns {[number, number][]} sample ranges, each at most `seconds` long
 */
export function cutLong(wav, from, to, seconds = 30) {
    const pieces = [];
    const step = RATE / 20;
    while (to - from > seconds * RATE) {
        const lo = from + Math.floor(seconds * RATE * 2 / 3);
        const hi = Math.min(from + seconds * RATE, to - 2 * RATE);
        let best = hi, quietest = Infinity;
        for (let at = lo; at + step <= hi; at += step) {
            let energy = 0;
            for (let i = at; i < at + step; i++) energy += wav[i] * wav[i];
            if (energy < quietest) { quietest = energy; best = at + step / 2; }
        }
        pieces.push([from, best]);
        from = best;
    }
    pieces.push([from, to]);
    return pieces;
}

/** "about 40 s left" from how long the finished pieces took; nothing until one piece is done. */
export function timeLeft(done, total, elapsedMs) {
    if (!done || done >= total) return '';
    const seconds = Math.round(elapsedMs / done * (total - done) / 1000);
    return seconds < 90 ? ` · about ${Math.max(5, Math.round(seconds / 5) * 5)} s left`
        : ` · about ${Math.round(seconds / 60)} min left`;
}

/**
 * Which Whisper to run. A phone gives a browser tab far less memory than the large model needs while
 * loading, and without WebGPU only the small one is bearable on the CPU. "turbo" or "small" forces one.
 */
export function chooseModel(wanted, { gpu, userAgent, touchPoints, isolated, jspi }) {
    if (wanted === 'turbo' || wanted === 'small' || wanted === 'base') return wanted;
    // iPhone and iPad: turbo on WebGPU where Safari has JSPI (see chooseDevice), about as fast as the recording
    // plays. Otherwise the processor: with threads (an isolated page) small takes about 0.7 of the recording's
    // length; on one thread it takes as long as the recording, so base there.
    if (/iPhone|iPad|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && touchPoints > 1)) return gpu && jspi ? 'turbo' : isolated ? 'small' : 'base';
    return /Android/.test(userAgent) || !gpu ? 'small' : 'turbo';
}

/**
 * Where Whisper runs. Safari on iPhone and iPad offers WebGPU but kills the page when a model starts or
 * first runs on it: seen on an iPhone 17 Pro Max with base, small and turbo, with both the asyncify and
 * the JSPI build of the runtime. So there it runs on the processor: slower, but it runs. "webgpu" or "wasm" forces one.
 */
export function chooseDevice(wanted, { gpu, userAgent, touchPoints, jspi }, model) {
    if (wanted === 'webgpu' || wanted === 'wasm') return wanted;
    const ios = /iPhone|iPad|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && touchPoints > 1);
    // The one exception is turbo, which comes repacked for Safari's WebGPU and needs JSPI (asr-worker.js).
    if (ios) return gpu && jspi && model === 'turbo' ? 'webgpu' : 'wasm';
    // Android stays on WebGPU too. Measured on a Pixel 7 Pro with small: 30 s of audio takes 39 s on the
    // processor and 56 s on the GPU, but three minutes take 585 s on the processor, which overheats and slows
    // down, and 323 s on the GPU, which keeps its pace.
    return gpu ? 'webgpu' : 'wasm';
}

/** Whisper: every piece comes back as words with their own times. */
async function hearWords(wav, ranges, language, [model, device, tuning], status, partial) {
    const tjs = engine('tjs', new URL('./asr-worker.js', import.meta.url), status);
    status(`Model: Whisper ${model}`);
    await tjs.call({ type: 'load', words: true, model, device, ...tuning });
    const pieces = packRanges(ranges).flatMap(([from, to]) => cutLong(wav, from, to));
    const words = [];
    const t0 = Date.now();
    for (const [i, [start, end]] of pieces.entries()) {
        const step = `Recognizing ${i + 1} of ${pieces.length}` + timeLeft(i, pieces.length, Date.now() - t0);
        status(step);
        // One piece can take most of a minute on a phone: show that it is alive, and for how long.
        const began = Date.now();
        const alive = setInterval(() => status(`${step} · working ${Math.round((Date.now() - began) / 1000)} s`), 10000);
        const heard = await tjs.call({ type: 'words', audio: wav.slice(start, end), language, model, device })
            .finally(() => clearInterval(alive));
        // One language per recording, taken from its first window: short later windows are easy to
        // mistake for a neighbouring language, and detecting costs an extra pass each time.
        if (language === 'auto') status(`Language: ${language = heard.language}`);
        for (const w of heard.words) words.push({ text: w.text, start: start / RATE + w.start, end: start / RATE + w.end });
        partial(words);
    }
    return words;
}

/**
 * @param {Blob} wavBlob - 16 kHz mono 16-bit WAV as createWavBlob writes it
 * @param {{language?: string, speakers?: boolean, model?: 'auto'|'turbo'|'small'|'base', device?: 'auto'|'webgpu'|'wasm',
 *   threads?: number, cap?: '1g'|'2g', runtime?: 'jspi'|'asyncify'}} options - the last three are
 *   experiment knobs, see asr-worker.js
 * @param {AbortSignal} signal
 * @param {(text: string) => void} status
 * @param {(segments: object[]) => void} [partial] - everything recognized so far, after each piece
 * @param {(ranges: {start: number, end: number}[], duration: number) => void} [speech] - where speech was
 *   detected, in seconds, before any of it is recognized
 * @returns {Promise<{text: string, segments: object[], words: object[]}>}
 */
export async function transcribeInBrowser(wavBlob, { language = 'auto', speakers = true, model = 'auto', device = 'auto', threads, cap, runtime, dtype, optimize, fold, probe, buffers, host, fresh, split, decoder }, signal, status,
    partial = () => {}, speech = () => {}) {
    signal.throwIfAborted();
    const here = { gpu: !!navigator.gpu, userAgent: navigator.userAgent, touchPoints: navigator.maxTouchPoints,
        isolated: self.crossOriginIsolated, jspi: 'Suspending' in WebAssembly };
    model = chooseModel(model, here);
    device = chooseDevice(device, here, model);
    const bytes = await wavBlob.slice(44).arrayBuffer();
    const samples = new Int16Array(bytes, 0, bytes.byteLength >> 1);
    const run = async () => {
        const t0 = Date.now();
        status('Finding speech');
        const wav = Float32Array.from(samples, v => v / 32768);
        const ranges = speechRanges(await voiceFlags(wav, status), samples.length);
        speech(ranges.map(([from, to]) => ({ start: from / RATE, end: to / RATE })), samples.length / RATE);
        // Silence: nothing to recognize, so no model is loaded or downloaded for it.
        if (!ranges.length) return { text: '', segments: [], words: [] };
        // Speakers are found on the CPU in a worker of their own, while the GPU recognizes the words.
        const findSpeakers = quiet => {
            const copy = wav.slice(); // handed over to the worker, not cloned a second time
            const found = engine('voices', new URL('./asr-worker.js', import.meta.url), quiet ? text => text.startsWith('Downloading') && status(text) : status)
                .call({ type: 'turns', audio: copy, ranges }, [copy.buffer]).then(r => r.turns);
            found.catch(() => {}); // a failure is reported once, where the result is awaited
            return found;
        };
        // On a computer, speakers are found on the CPU while the GPU recognizes the words; the step-by-step
        // progress of the two would interleave, so only the speaker models' download is shown. Where memory
        // is tight (the small model) the two run one after the other instead.
        const together = model === 'turbo';
        let turns = speakers && together ? findSpeakers(true) : null;
        let words = await hearWords(wav, ranges, language, [model, device, { threads, cap, runtime, dtype, optimize, fold, probe, buffers, host, fresh, split, decoder }], status, heard => partial(wordSegments(heard)));
        if (speakers && !together) turns = findSpeakers(false);
        if (turns) {
            status('Finding speakers');
            // The words are already recognized: a failure here costs the labels, not the transcript.
            const found = await turns.catch(err => (status('Speakers not found: ' + err.message), null));
            if (found) words = settleSpeakers(assignSpeakers(words, found));
        }
        const segments = wordSegments(words);
        status(`Recognized ${Math.round(samples.length / RATE)} s of audio in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
        // The text is one paragraph per turn. Who spoke lives on each segment and word.
        return { text: speakerText(segments, false), segments, words };
    };
    let onAbort;
    const aborted = new Promise((_, reject) => {
        onAbort = () => {
            stopAll(); // a running GPU job cannot be interrupted any other way
            reject(new DOMException('Aborted', 'AbortError'));
        };
        signal.addEventListener('abort', onAbort, { once: true });
    });
    // A phone that puts its screen to sleep freezes the page: seen on a Pixel 7 Pro one second before the end
    // of a three-minute recording. Refused requests (no support, page hidden) change nothing.
    const awake = await navigator.wakeLock?.request('screen').catch(() => null);
    try {
        return await Promise.race([run(), aborted]);
    } catch (err) {
        if (err.name !== 'AbortError') stopAll();
        throw err;
    } finally {
        awake?.release().catch(() => {});
        // A later abort of this finished run must not stop the workers of the next one.
        signal.removeEventListener('abort', onAbort);
    }
}
