// Speech models that run inside the page, off the main thread (transformers.js on ONNX Runtime Web).
//   words: Whisper large-v3-turbo with word timestamps, on WebGPU
//   turns: who spoke when: pyannote segmentation finds speaker changes, WeSpeaker voice prints tell speakers apart
import {
    env, pipeline, Tensor, AutoProcessor, AutoModel, AutoModelForAudioFrameClassification
} from '../vendor/transformers/transformers.min.js';
import { clusterSpeakers, inheritShort } from './lib/diarize.js';

env.backends.onnx.wasm.wasmPaths = new URL('../vendor/transformers/', import.meta.url).href;
env.allowLocalModels = false;
// On the processor, several threads are the difference between slower and faster than real time. The browser
// only allows them on a cross-origin isolated page (two response headers, see serve.py).
// iPhone and iPad stay on one thread whatever the page says: the shared memory for more cannot be allocated there.
const IOS = /iPhone|iPad|iPod/.test(self.navigator?.userAgent || '') ||
    (/Macintosh/.test(self.navigator?.userAgent || '') && self.navigator?.maxTouchPoints > 1);
// Measured on an iPhone 17 Pro Max with Whisper small and the 2 GB reserve, 30 s of audio: 6 threads 19 s,
// 4 threads 20-22 s, 3 threads 28 s. Safari reports 4 cores there, the phone has 6.
let THREADS = !self.crossOriginIsolated ? 1 : IOS ? 6 : Math.max(1, Math.min(4, (self.navigator?.hardwareConcurrency || 4) - 1));
env.backends.onnx.wasm.numThreads = THREADS;
// The runtime reserves 4 GB of shared memory up front, which an iPhone refuses once threads are on.
// "1g" or "2g" picks a copy of its loader that reserves that much instead.
// iPhone refuses the runtime's default 4 GB reserve of shared memory ("RangeError: Out of memory"); 2 GB it gives.
let MEMORY_CAP = IOS ? '.cap2g' : '';
// Which build of the runtime drives WebGPU. The library only knows the "asyncify" one, whose very large
// functions send Safari's compiler into a loop (WebKit bug 304810). Where the browser has JSPI
// (Chrome, and Safari from iOS 26.6) the JSPI build of the same runtime version does the same job with
// smaller functions. "auto" picks JSPI on iPhone and iPad when it is there.
let GPU_RUNTIME = 'auto';
// Experiment knob: "encoder/decoder" weight formats (for example "q4/q4f16") in place of the table's.
let DTYPE = null;
// Experiment knob: how hard the runtime rewrites the model while loading it (disabled, basic, extended, all).
let OPTIMIZE = '';
// Experiment knob: false stops the runtime unpacking weights into full-size copies while it loads a model.
let FOLD = true;
// Experiment knob: "wasm" runs the decoder on the processor while the encoder stays on the GPU. The decoder
// is small and runs once per token, each time waiting for the GPU to hand the result back.
let DECODER = '';
// Experiment knob: the encoder comes cut into this many files (the first under the usual name, the rest as
// encoder_part2.onnx and so on). Safari kills its GPU process when work handed to the GPU has not finished
// within 3 seconds, and the turbo encoder in one go takes longer on an iPhone. Each part ends by reading
// its result back, which lets the GPU catch up before the next part is handed over.
let SPLIT = 0;
/** A file's bytes from the browser's model cache, downloaded into it on the first use. */
async function cached(url) {
    const cache = await caches.open(env.cacheKey || 'transformers-cache');
    let response = await cache.match(url);
    if (!response) {
        await cache.put(url, await fetch(url));
        response = await cache.match(url);
    }
    return new Uint8Array(await response.arrayBuffer());
}
async function chainEncoder(model, base, parts, extra) {
    const first = model.sessions.model;
    const rest = [];
    for (let i = 2; i <= parts; i++) {
        const name = `encoder_part${i}.onnx`;
        rest.push(await first.constructor.create(await cached(base + name), { executionProviders: ['webgpu'], preferredOutputLocation: 'cpu',
            externalData: [{ path: name + '_data', data: await cached(base + name + '_data') }], extra }));
    }
    model.sessions.model = {
        inputNames: first.inputNames,
        outputNames: rest.at(-1).outputNames,
        config: first.config,
        async run(feeds) {
            const t0 = performance.now();
            let out = await first.run(feeds);
            for (const part of rest) {
                const passed = Object.values(out)[0];
                out = await part.run({ [part.inputNames[0]]: passed });
                passed.dispose?.();
            }
            if (memoryNow) post('stage', { text: `encoder took ${Math.round(performance.now() - t0)} ms` });
            return out;
        },
        release: () => Promise.all([first, ...rest].map(session => session.release()))
    };
}
// Experiment knob: reload Whisper after this many pieces of speech, to give GPU memory back.
let FRESH = 0;
let pieces = 0;
// Every GPU buffer this worker has created and not destroyed, while FRESH is on.
const liveBuffers = new Set();
function trackBuffers() {
    if (!self.GPUDevice || GPUDevice.prototype.createBuffer.tracked) return;
    const create = GPUDevice.prototype.createBuffer;
    GPUDevice.prototype.createBuffer = function (descriptor) {
        const buffer = create.call(this, descriptor);
        liveBuffers.add(buffer);
        return buffer;
    };
    GPUDevice.prototype.createBuffer.tracked = true;
    const destroy = GPUBuffer.prototype.destroy;
    GPUBuffer.prototype.destroy = function () { liveBuffers.delete(this); return destroy.call(this); };
}
// Experiment knob: another address to take the models from, holding them with the weights in separate
// "_data" files. The runtime then sends weights to the GPU straight from the file, not through its own memory.
let HOST = '';
// Experiment knob: how the runtime keeps GPU buffers between uses (lazyRelease, simple, bucket).
let GPU_BUFFERS = '';

// Debug only: counts the WebAssembly memory and the live GPU buffers this worker holds, to see what fills
// the 2 GB an iPhone gives a tab. Must start before the runtime creates either.
let memoryNow = null;
function startProbe() {
    if (memoryNow) return;
    const memories = new Set();
    const Memory = WebAssembly.Memory;
    WebAssembly.Memory = new Proxy(Memory, { construct(target, args) { const m = Reflect.construct(target, args); memories.add(m); return m; } });
    for (const name of ['instantiate', 'instantiateStreaming']) {
        const original = WebAssembly[name];
        WebAssembly[name] = async (...args) => {
            const result = await original(...args);
            for (const value of Object.values((result.instance ?? result).exports ?? {})) if (value instanceof Memory) memories.add(value);
            return result;
        };
    }
    let gpu = 0, peak = 0;
    if (self.GPUDevice) {
        const sizes = new WeakMap();
        const create = GPUDevice.prototype.createBuffer;
        GPUDevice.prototype.createBuffer = function (descriptor) {
            const buffer = create.call(this, descriptor);
            sizes.set(buffer, descriptor.size); gpu += descriptor.size; peak = Math.max(peak, gpu);
            return buffer;
        };
        const destroy = GPUBuffer.prototype.destroy;
        GPUBuffer.prototype.destroy = function () { gpu -= sizes.get(this) ?? 0; sizes.delete(this); return destroy.call(this); };
    }
    const mb = bytes => Math.round(bytes / 2 ** 20);
    memoryNow = () => `wasm ${mb([...memories].reduce((sum, m) => sum + m.buffer.byteLength, 0))} MB, GPU buffers ${mb(gpu)} MB (peak ${mb(peak)})`;
    setInterval(() => post('stage', { text: 'memory: ' + memoryNow() }), 500);
}
const HAS_JSPI = typeof WebAssembly === 'object' && 'Suspending' in WebAssembly;

/** Experiment knobs from the page, applied before the first model starts: thread count and memory reserve. */
function tune({ threads, cap, runtime, dtype, optimize, fold, probe, buffers, host, fresh, split, decoder }) {
    if (Number.isInteger(fresh)) { FRESH = fresh; if (fresh) trackBuffers(); }
    else if (FRESH && !self.GPUDevice?.prototype.createBuffer.tracked) trackBuffers();
    if (decoder) DECODER = decoder;
    if (Number.isInteger(split)) SPLIT = split;
    if (host) { HOST = host; env.remoteHost = host; }
    if (buffers) GPU_BUFFERS = buffers;
    if (optimize) OPTIMIZE = optimize;
    if (fold === false) FOLD = false;
    if (probe) startProbe();
    if (typeof dtype === 'string' && /^\w+\/\w+$/.test(dtype)) DTYPE = dtype.split('/');
    if (runtime === 'jspi' || runtime === 'asyncify') GPU_RUNTIME = runtime;
    if (Number.isInteger(threads) && threads > 0) {
        THREADS = self.crossOriginIsolated ? threads : 1;
        env.backends.onnx.wasm.numThreads = THREADS;
    }
    if (cap === '1g' || cap === '2g') MEMORY_CAP = '.cap' + cap;
}

/**
 * The library's default runtime file is the one built for WebGPU, used even when the work runs on the
 * processor. Safari 26.2 and later loops forever compiling that file (WebKit bug 304810): the page hangs at
 * full CPU and iOS kills it. The plain processor-only build of the same runtime version compiles fine
 * everywhere, so every worker that does not need WebGPU uses it.
 */
function usePlainRuntime(cap = MEMORY_CAP) {
    const base = new URL('../vendor/transformers/', import.meta.url).href;
    env.backends.onnx.wasm.wasmPaths = { mjs: base + `ort-wasm-simd-threaded${cap}.mjs`, wasm: base + 'ort-wasm-simd-threaded.wasm' };
}

const RATE = 16000;
const WINDOW = 10 * RATE; // pyannote was trained on 10 s windows and names at most 3 speakers in each
// Each model is pinned to one commit of its repository: a later change there, wanted or hostile, cannot reach
// users until the hash is changed here. To update, copy the new commit hash from the model's "Files" page.
const WHISPER = {
    // Best quality. 704 MB on disk and two to three times that while it loads: a computer, not a phone.
    turbo: ['onnx-community/whisper-large-v3-turbo_timestamped', 'b3f77bf9a8c4d5ea3415827033d1ffea7955fd9a',
        { encoder_model: 'q4f16', decoder_model_merged: 'q4' },
        ['onnx/encoder_model_q4f16.onnx', 'onnx/decoder_model_merged_q4.onnx']],
    // 286 MB. Fits the memory a phone gives one browser tab (iOS kills the tab without an error above it),
    // and is light enough to run on the CPU where there is no WebGPU.
    small: ['onnx-community/whisper-small_timestamped', '65caa70f294b46e1c33ff820aae6b16d048ab818',
        { encoder_model: 'q4', decoder_model_merged: 'q4' },
        ['onnx/encoder_model_q4.onnx', 'onnx/decoder_model_merged_q4.onnx']],
    // 136 MB and about three times less work than small: for a processor that small is too slow on.
    // Noticeably more mistakes, most of all outside English.
    base: ['onnx-community/whisper-base_timestamped', '608c49e61301901684bc36cac8f74b95ff6b5a8e',
        { encoder_model: 'q4', decoder_model_merged: 'q4' },
        ['onnx/encoder_model_q4.onnx', 'onnx/decoder_model_merged_q4.onnx']]
};
// Turbo for iPhone and iPad: the same q4f16 weights as above, repacked so Safari can run them on WebGPU.
// Weights sit in separate "_data" files (the runtime then sends them to the GPU without a copy in its own
// memory, which the tab's 2 GB limit has no room for), and the encoder is cut into 8 files (see chainEncoder).
const TURBO_IOS = ['Ilba/whisper-large-v3-turbo_timestamped-webgpu-ios', 'e7bc882c123136dacff203fb3aa2cda1406276a0',
    { encoder_model: 'q4f16', decoder_model_merged: 'q4f16' },
    ['encoder_model_q4f16', ...[2, 3, 4, 5, 6, 7, 8].map(i => `encoder_part${i}`), 'decoder_model_merged_q4f16']
        .flatMap(name => [`onnx-split/${name}.onnx`, `onnx-split/${name}.onnx_data`]),
    { subfolder: 'onnx-split', parts: 8 }];
const VOICE = ['onnx-community/silero-vad', 'e71cae966052b992a7eca6b17738916ce0eca4ec'];
const SEGMENTATION = ['onnx-community/pyannote-segmentation-3.0', '733a93b6473d019a773298e08cefa686894b1854'];
const VOICEPRINT = ['onnx-community/wespeaker-voxceleb-resnet34-LM', '6a61a1833ff2583aabeba044f5c8221f00b67ceb'];

// The library's pipeline loads the tokenizer and preprocessor settings from the repository's moving "main"
// branch even when a revision is given. Every request it makes for one of our repositories is therefore
// redirected to the pinned commit, so that no file, large or small, comes from anywhere else.
const PINNED = Object.fromEntries([...Object.values(WHISPER), TURBO_IOS, VOICE, SEGMENTATION, VOICEPRINT].map(([id, revision]) => [id, revision]));
env.fetch = (input, init) => {
    let url = typeof input === 'string' ? input : input.url;
    for (const [id, revision] of Object.entries(PINNED)) {
        url = url.replace(`huggingface.co/${id}/resolve/main/`, `huggingface.co/${id}/resolve/${revision}/`);
    }
    return fetch(typeof input === 'string' ? url : new Request(url, input), init);
};

const post = (type, data = {}) => self.postMessage({ type, ...data });
const loading = new Map();
let what = 'models'; // what this worker is downloading, for the log
function progress(p) {
    if (p.status !== 'progress' || !p.total) return;
    loading.set((p.name || '') + '/' + p.file, [p.loaded, p.total]); // two models both call their file model.onnx
    let done = 0, total = 0;
    for (const [a, b] of loading.values()) { done += a; total += b; }
    post('progress', { done, total, what });
}

let whisper = null; // { size, device, pipeline }: one model at a time
let voices = null;

/**
 * Download the big model files straight into the browser cache, one at a time, without holding them in memory.
 * Left to itself the library downloads all files at once, each into a buffer, and then copies every buffer
 * into the cache: for a moment the model sits in memory two to three times, and a phone kills the tab for it.
 * The library then finds the files already cached. Any failure here is left for it to retry and report.
 */
async function prefetch(origin, id, revision, files) {
    try {
        const cache = await caches.open(env.cacheKey || 'transformers-cache');
        const urls = files.map(file => `${origin}${id}/resolve/${revision}/${file}`);
        const missing = [];
        for (const url of urls) if (!await cache.match(url)) missing.push(url);
        if (!missing.length) return post('stage', { text: `${what}: already downloaded` });
        // Sizes first, so the progress is out of the whole download and not of whichever file is on its way.
        const sizes = await Promise.all(missing.map(url => fetch(url, { method: 'HEAD' })
            .then(r => Number(r.headers.get('content-length')) || 0, () => 0)));
        const total = sizes.reduce((a, b) => a + b, 0);
        let done = 0;
        for (const url of missing) {
            const response = await fetch(url);
            if (!response.ok || !response.body) return;
            const counted = response.body.pipeThrough(new TransformStream({
                transform(chunk, controller) {
                    done += chunk.length;
                    if (total) post('progress', { done, total, what });
                    controller.enqueue(chunk);
                }
            }));
            await cache.put(url, new Response(counted, { headers: response.headers }));
        }
        post('stage', { text: `${what}: download finished` });
    } catch (e) {
        post('stage', { text: 'Direct download to the cache failed, using the slower path: ' + (e?.message || e) });
    }
}

async function loadWhisper(size = 'turbo', device = self.navigator?.gpu ? 'webgpu' : 'wasm') {
    if (whisper?.size !== size || whisper.device !== device) {
        let [id, revision, dtype, files, layout] = (IOS && size === 'turbo' && device === 'webgpu' && !DTYPE ? TURBO_IOS : WHISPER[size]) || WHISPER.turbo;
        const origin = HOST || 'https://huggingface.co/';
        const subfolder = layout?.subfolder || 'onnx';
        if (layout) {
            // Measured on an iPhone 17 Pro Max: without these the tab is killed at its 2 GB limit.
            FOLD = false;
            if (!FRESH) FRESH = 2;
            trackBuffers();
        }
        if (DTYPE) {
            dtype = { encoder_model: DTYPE[0], decoder_model_merged: DTYPE[1] };
            files = [`onnx/encoder_model_${DTYPE[0]}.onnx`, `onnx/decoder_model_merged_${DTYPE[1]}.onnx`];
        }
        what = `Whisper ${WHISPER[size] ? size : 'turbo'} (speech recognition)`;
        if (device === 'wasm') usePlainRuntime();
        else {
            // In Chromium 159 (Brave on a Mac, Brave on a Pixel 7 Pro) the asyncify build with several threads
            // never finishes starting a model on WebGPU; in Chromium 145 it did. The JSPI build starts in both,
            // so it is used wherever the browser has JSPI.
            const build = GPU_RUNTIME === 'jspi' || (GPU_RUNTIME === 'auto' && HAS_JSPI) ? 'jspi' : 'asyncify';
            // The library's own default is the asyncify build with the full 4 GB reserve: only spell the
            // paths out when something else is wanted. A smaller reserve exists for these builds as 2 GB only.
            const cap = MEMORY_CAP ? '.cap2g' : '';
            if (build === 'jspi' || cap) {
                const base = new URL('../vendor/transformers/', import.meta.url).href;
                env.backends.onnx.wasm.wasmPaths = { mjs: base + `ort-wasm-simd-threaded.${build}${cap}.mjs`,
                    wasm: base + `ort-wasm-simd-threaded.${build}.wasm` };
            }
        }
        whisper = { size, device, pipeline: (HOST && !layout ? Promise.resolve() : prefetch(origin, id, revision, files)).then(async () => {
            // Each step is announced before it starts: if the browser kills the page, the last one shown is where.
            post('stage', { text: `${what}: starting on ${device === 'webgpu' ? 'the graphics processor (WebGPU)' + (HAS_JSPI ? ', JSPI available' : ', no JSPI') + (MEMORY_CAP ? ', memory reserve 2g' : '') : `the processor, ${THREADS} thread${THREADS > 1 ? 's' : ''}${MEMORY_CAP ? ', memory reserve ' + MEMORY_CAP.slice(4) : ''}`}` });
            // The big files are already in the cache; what is left for the library to fetch is a few small settings files.
            const session_options = {};
            if (OPTIMIZE) session_options.graphOptimizationLevel = OPTIMIZE;
            if (device === 'webgpu' && GPU_BUFFERS) session_options.executionProviders = [{ name: 'webgpu', storageBufferCacheMode: GPU_BUFFERS }];
            if (!FOLD) session_options.extra = { 'optimization.disable_specified_optimizers': 'ConstantFolding' };
            const ready = await pipeline('automatic-speech-recognition', id, { revision, dtype, session_options,
                device: device === 'webgpu' && DECODER ? { encoder_model: 'webgpu', decoder_model_merged: DECODER } : device,
                subfolder, use_external_data_format: !!HOST || !!layout });
            if ((layout?.parts || SPLIT) > 1) await chainEncoder(ready.model, `${origin}${id}/resolve/${revision}/${subfolder}/`, layout?.parts || SPLIT, session_options.extra);
            // Which runtime file was really loaded: the one thing that tells a Safari hang from plain slowness.
            const runtime = performance.getEntriesByType('resource').map(e => e.name.split('/').pop())
                .filter(name => name.endsWith('.wasm')).join(', ');
            post('stage', { text: `${what}: ready (runtime ${runtime || 'unknown'})` });
            return ready;
        }) };
    }
    return whisper.pipeline;
}

/**
 * One voice flag per 32 ms of audio, from Silero VAD (2 MB, on the processor). It hears 512 samples at a
 * time, with the 64 before them for context, and carries its state from one window to the next.
 */
let voiceModel = null;
async function voiceFlags({ audio }) {
    if (!voiceModel) {
        usePlainRuntime(IOS ? '.cap1g' : MEMORY_CAP);
        what = 'voice detector (Silero VAD)';
        voiceModel = AutoModel.from_pretrained(VOICE[0], { revision: VOICE[1], config: { model_type: 'custom' },
            device: 'wasm', dtype: 'fp32', progress_callback: progress });
    }
    const model = await voiceModel;
    const WINDOW = 512, CONTEXT = 64;
    const flags = new Uint8Array(Math.floor(audio.length / WINDOW));
    const sr = new Tensor('int64', BigInt64Array.of(16000n), []);
    let state = new Tensor('float32', new Float32Array(2 * 128), [2, 1, 128]);
    const frame = new Float32Array(CONTEXT + WINDOW);
    for (let i = 0; i < flags.length; i++) {
        const at = i * WINDOW;
        frame.fill(0, 0, CONTEXT);
        frame.set(audio.subarray(Math.max(0, at - CONTEXT), at), CONTEXT - Math.min(CONTEXT, at));
        frame.set(audio.subarray(at, at + WINDOW), CONTEXT);
        const { output, stateN } = await model({ input: new Tensor('float32', frame, [1, frame.length]), sr, state });
        flags[i] = output.data[0] > 0.5 ? 1 : 0;
        state = stateN;
    }
    return flags;
}

async function loadVoices() {
    // Both are small and convolutional or recurrent: the CPU build is enough and avoids WebGPU operator gaps.
    const options = { device: 'wasm', dtype: 'fp32', progress_callback: progress };
    if (!voices) {
        // The two speaker models are 33 MB together: on iPhone a 1 GB reserve is plenty, and a second 2 GB
        // one next to Whisper's is refused ("RangeError: Out of memory").
        usePlainRuntime(IOS ? '.cap1g' : MEMORY_CAP);
        what = 'speaker models (pyannote + WeSpeaker)';
        post('stage', { text: `${what}: starting` });
    }
    voices ??= Promise.all([
        AutoProcessor.from_pretrained(SEGMENTATION[0], { revision: SEGMENTATION[1] }),
        AutoModelForAudioFrameClassification.from_pretrained(SEGMENTATION[0], { ...options, revision: SEGMENTATION[1] }),
        AutoProcessor.from_pretrained(VOICEPRINT[0], { revision: VOICEPRINT[1] }),
        AutoModel.from_pretrained(VOICEPRINT[0], { ...options, revision: VOICEPRINT[1] })
    ]);
    return voices;
}

/** The pipeline does not detect the language itself and would translate into English: ask the decoder's first step. */
async function detectLanguage(transcriber, audio) {
    const config = transcriber.model.generation_config;
    const { input_features } = await transcriber.processor(audio);
    const start = new Tensor('int64', [BigInt(config.decoder_start_token_id)], [1, 1]);
    const output = await transcriber.model({ input_features, decoder_input_ids: start });
    const { logits } = output;
    let best = null;
    for (const [name, id] of Object.entries(config.lang_to_id)) {
        if (!best || logits.data[id] > logits.data[best[1]]) best = [name, id];
    }
    // The decoder's cache comes back as GPU buffers nobody else will free.
    for (const tensor of [input_features, start, ...Object.values(output)]) tensor?.dispose?.();
    return best[0].slice(2, -2); // "<|ru|>" → "ru"
}

/** audio: Float32Array of one piece (at most 30 s) → words with times relative to the piece. */
async function words({ audio, language, model, device }) {
    const transcriber = await loadWhisper(model, device);
    if (!language || language === 'auto') language = await detectLanguage(transcriber, audio);
    const result = await transcriber(audio, { return_timestamps: 'word', language: language.toLowerCase(), task: 'transcribe' });
    // The runtime keeps every GPU buffer size it has used, and each piece of speech adds new sizes: on an
    // iPhone a few pieces fill the tab's 2 GB. Dropping the model gives it all back; loading again from the
    // browser's cache takes a couple of seconds.
    if (FRESH && ++pieces >= FRESH) {
        pieces = 0;
        whisper = null;
        await transcriber.dispose();
        // What the library still holds after that (about 200 MB a piece) is never freed otherwise.
        for (const buffer of liveBuffers) buffer.destroy();
    }
    return {
        language,
        text: result.text.trim(),
        words: (result.chunks || [])
            .filter(c => c.text.trim() && Number.isFinite(c.timestamp[0]))
            .map(c => ({ text: c.text.trim(), start: c.timestamp[0], end: c.timestamp[1] ?? c.timestamp[0] }))
    };
}

/** audio: the whole recording, ranges: [start, end) samples of speech → [{start, end, speaker}] in seconds. */
async function turns({ audio, ranges }) {
    const [segmenter, segmentation, fbank, voiceprint] = await loadVoices();
    const local = [];
    for (const [from, to] of ranges) {
        for (let at = from; at < to; at += WINDOW) {
            const window = audio.subarray(at, Math.min(to, at + WINDOW));
            if (window.length < RATE / 2) continue;
            const { logits } = await segmentation(await segmenter(window));
            const found = segmenter.post_process_speaker_diarization(logits, window.length)[0];
            // Class 0 is silence, 1..3 one speaker; above that two people talk at once and no one owns the words.
            // Only the change points are kept: within a window pyannote can give one number to two similar voices,
            // so each unbroken stretch gets its own voice print below.
            for (const s of found) {
                if (s.id < 1 || s.id > 3 || s.end - s.start < 0.25) continue;
                const start = at + Math.round(s.start * RATE);
                const end = at + Math.round(s.end * RATE);
                local.push({ start, end, samples: end - start, window: at, id: s.id });
            }
        }
        post('stage', { text: `Finding speakers ${Math.round(to / audio.length * 100)}%` });
    }
    const prints = [];
    for (const { start, end } of local) {
        // Four seconds from the middle tell a voice as well as ten, at under half the work.
        const middle = (start + end) >> 1;
        const from = Math.max(start, middle - 2 * RATE);
        const output = await voiceprint(await fbank(audio.subarray(from, Math.min(end, from + 4 * RATE))));
        prints.push(Array.from(Object.values(output).find(t => t.dims.length === 2).data));
        if (prints.length % 20 === 0) post('stage', { text: `Comparing voices ${Math.round(prints.length / local.length * 100)}%` });
    }
    const labels = inheritShort(local, clusterSpeakers(prints, local.map(s => s.samples)));
    return local.map((s, i) => ({ start: s.start / RATE, end: s.end / RATE, speaker: labels[i] }));
}

self.onmessage = async ({ data }) => {
    try {
        if (data.type === 'load') {
            tune(data);
            await Promise.all([data.words && loadWhisper(data.model, data.device), data.turns && loadVoices()]);
            post('done', { id: data.id });
        } else if (data.type === 'words') post('done', { id: data.id, ...await words(data) });
        else if (data.type === 'voice') post('done', { id: data.id, flags: await voiceFlags(data) });
        else if (data.type === 'turns') post('done', { id: data.id, turns: await turns(data) });
    } catch (e) {
        post('error', { id: data.id, where: data.type, message: String(e?.message ?? e) });
    }
};
