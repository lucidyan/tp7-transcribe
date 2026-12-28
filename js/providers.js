// Provider Management & Local Key Storage
// =======================================

import { encrypt, decrypt } from './crypto.js';

/**
 * @typedef {Object} ProviderConfig
 * @property {string} name - Display name
 * @property {string|null} info - Description/help text
 * @property {string} endpoint - API endpoint URL
 * @property {string} keyHeader - Header name for API key
 * @property {Object} defaultParams - Default request parameters
 * @property {string} [adapter] - Name of a flow in lib/asr-adapters.js
 */

/**
 * @typedef {Object.<string, ProviderConfig>} Providers
 */

/**
 * Built-in providers: local first, then cloud APIs by accuracy of their best model
 * (Artificial Analysis AA-WER v2.2, December 2026). OpenRouter is a gateway and goes last.
 * `adapter` names a flow in lib/asr-adapters.js; without it the provider takes
 * one multipart upload (field `file`) and answers with { text, words | segments }.
 * @type {Providers}
 */
export const BUILTIN_PROVIDERS = {
    'browser-whisper': {
        name: 'In browser · Whisper · picks the model for this device',
        info: 'Runs on this device inside the page: no API key, no upload. Gives a time for every word and labels speakers. It picks the model for the device. A computer with WebGPU (Chrome, Edge, Brave): Whisper turbo, about 740 MB downloaded once. iPhone and iPad with a current Safari: Whisper turbo too, about 570 MB, about as fast as the recording plays. Android, or no WebGPU: Whisper small, about 320 MB, more mistakes; on an Android phone a long recording can take about twice its own length. To choose yourself, pick one of the three entries below this one. "language" is "auto" or a code such as "ru" or "en". Set "speakers" to false to skip speaker labels. "device" ("auto", "webgpu" or "wasm") overrides where it runs.',
        endpoint: 'browser:whisper',
        keyHeader: 'Authorization',
        defaultParams: {
            language: 'auto',
            speakers: true,
            model: 'auto'
        }
    },
    'browser-whisper-turbo': {
        name: 'In browser · Whisper turbo · best quality',
        info: 'The same as "In browser · Whisper", always with Whisper turbo: the fewest mistakes, the heaviest. Fine on a computer with WebGPU and on a recent iPhone; on an Android phone expect about three times the length of the recording.',
        endpoint: 'browser:whisper',
        keyHeader: 'Authorization',
        defaultParams: { language: 'auto', speakers: true, model: 'turbo' }
    },
    'browser-whisper-small': {
        name: 'In browser · Whisper small · faster',
        info: 'The same as "In browser · Whisper", always with Whisper small: about 320 MB, more mistakes than turbo, most of all outside English. Runs on the processor on phones.',
        endpoint: 'browser:whisper',
        keyHeader: 'Authorization',
        defaultParams: { language: 'auto', speakers: true, model: 'small' }
    },
    'browser-whisper-base': {
        name: 'In browser · Whisper base · fastest',
        info: 'The same as "In browser · Whisper", always with Whisper base: about 170 MB, the fastest and the one with the most mistakes. For a slow phone or a quick rough read.',
        endpoint: 'browser:whisper',
        keyHeader: 'Authorization',
        defaultParams: { language: 'auto', speakers: true, model: 'base' }
    },
    local: {
        name: 'Local Whisper (whisper.cpp)',
        info: 'Runs fully offline on your machine — no API key needed (localhost endpoints skip auth). Start it with: whisper-server -m ggml-large-v3-turbo.bin --host 127.0.0.1 --port 8080 (brew install whisper-cpp; model at https://huggingface.co/ggerganov/whisper.cpp). Set "language" to "" for auto-detect.',
        endpoint: 'http://localhost:8080/inference',
        keyHeader: 'Authorization',
        defaultParams: {
            response_format: 'verbose_json',
            temperature: 0
        }
    },
    speaches: {
        keyHeader: 'Authorization',
        name: 'Local Speaches (faster-whisper, Parakeet)',
        info: 'Offline, no API key. OpenAI-compatible server; vLLM uses the same URL. Allow this page origin in the server CORS settings (ALLOW_ORIGINS). Docs: https://speaches.ai',
        endpoint: 'http://localhost:8000/v1/audio/transcriptions',
        defaultParams: { model: 'Systran/faster-whisper-large-v3', response_format: 'verbose_json' }
    },
    elevenlabs: {
        name: 'ElevenLabs Scribe',
        info: 'Best quality & punctuation. Detects audio events (laughter, music). 90+ languages. Docs: https://elevenlabs.io/docs/api-reference/speech-to-text/convert',
        endpoint: 'https://api.elevenlabs.io/v1/speech-to-text',
        keyHeader: 'xi-api-key',
        defaultParams: {
            model_id: 'scribe_v2',
            timestamps_granularity: 'word',
            tag_audio_events: true,
            num_speakers: 1,
            temperature: 0
        }
    },
    mistral: {
        name: 'Mistral Voxtral',
        info: 'Segment timestamps. Mistral rejects "language" together with timestamp_granularities: remove one to use the other. Docs: https://docs.mistral.ai/api/endpoint/audio/transcriptions',
        endpoint: 'https://api.mistral.ai/v1/audio/transcriptions',
        keyHeader: 'Authorization',
        defaultParams: { model: 'voxtral-mini-latest', timestamp_granularities: 'segment' }
    },
    assemblyai: {
        name: 'AssemblyAI',
        info: 'Uploads the audio, then waits for the job. Params are the transcript request body. Docs: https://www.assemblyai.com/docs/api-reference/transcripts/submit',
        endpoint: 'https://api.assemblyai.com/v2',
        keyHeader: 'Authorization',
        adapter: 'assemblyai',
        defaultParams: { language_detection: true }
    },
    gladia: {
        name: 'Gladia',
        info: 'Uploads the audio, then waits for the job. Language is detected automatically. Params are the pre-recorded request body. Docs: https://docs.gladia.io/api-reference/v2/pre-recorded/init',
        endpoint: 'https://api.gladia.io/v2',
        keyHeader: 'x-gladia-key',
        adapter: 'gladia',
        defaultParams: {}
    },
    openai: {
        name: 'OpenAI Whisper',
        info: 'Good quality, fast. 57 languages. Max 25MB. Docs: https://platform.openai.com/docs/api-reference/audio/createTranscription',
        endpoint: 'https://api.openai.com/v1/audio/transcriptions',
        keyHeader: 'Authorization',
        defaultParams: {
            model: 'whisper-1',
            response_format: 'verbose_json',
            timestamp_granularities: ['segment']
        }
    },
    deepgram: {
        name: 'Deepgram Nova',
        info: 'Fast, word timestamps. Params go into the query string. "language": "multi" covers mixed-language speech; set a code such as "ru" for one language. Docs: https://developers.deepgram.com/reference/speech-to-text/listen-pre-recorded',
        endpoint: 'https://api.deepgram.com/v1/listen',
        keyHeader: 'Authorization',
        adapter: 'deepgram',
        defaultParams: { model: 'nova-3', language: 'multi', smart_format: true }
    },
    speechmatics: {
        name: 'Speechmatics',
        info: 'Creates a batch job, then waits for it. Params are the transcription_config. Docs: https://docs.speechmatics.com/speech-to-text/batch/input',
        endpoint: 'https://asr.api.speechmatics.com/v2',
        keyHeader: 'Authorization',
        adapter: 'speechmatics',
        defaultParams: { language: 'auto', operating_point: 'enhanced' }
    },
    groq: {
        name: 'Groq Whisper',
        info: 'Fastest inference, FREE tier. 57 languages. Docs: https://console.groq.com/docs/speech-text',
        endpoint: 'https://api.groq.com/openai/v1/audio/transcriptions',
        keyHeader: 'Authorization',
        defaultParams: {
            model: 'whisper-large-v3-turbo',
            response_format: 'verbose_json'
        }
    },
    openrouter: {
        name: 'OpenRouter',
        info: 'One key for many speech models: change "model" to any transcription model from the catalogue. Requests time out after 60 s, so long takes can fail. Docs: https://openrouter.ai/docs/api/api-reference/stt/create-transcription',
        endpoint: 'https://openrouter.ai/api/v1/audio/transcriptions',
        keyHeader: 'Authorization',
        adapter: 'openrouter',
        defaultParams: { model: 'openai/whisper-1' }
    }
};

const PASSPHRASE = location.origin + ':tp7-keys';

/**
 * Save obfuscated API key to localStorage.
 *
 * This keeps casual localStorage inspection from showing the raw key, but the
 * passphrase is app-derived and is not a security boundary for browser-profile
 * compromise.
 * @param {string} providerId - Provider ID
 * @param {string} value - API key to save
 */
export async function saveApiKey(providerId, value) {
    if (!value) {
        localStorage.removeItem(`${providerId}_api_key_enc`);
        localStorage.removeItem(`${providerId}_api_key`);
        return;
    }
    const encrypted = await encrypt(value, PASSPHRASE);
    localStorage.setItem(`${providerId}_api_key_enc`, encrypted);
    localStorage.removeItem(`${providerId}_api_key`);
}

/**
 * Load API key from localStorage
 * @param {string} providerId - Provider ID
 * @returns {Promise<string>} Decrypted API key or empty string
 */
export async function loadApiKey(providerId) {
    const enc = localStorage.getItem(`${providerId}_api_key_enc`);
    if (enc) {
        try {
            return await decrypt(enc, PASSPHRASE);
        } catch (err) {
            console.warn(`Stored API key for ${providerId} could not be decrypted`, err);
            return '';
        }
    }
    const old = localStorage.getItem(`${providerId}_api_key`);
    if (old) {
        await saveApiKey(providerId, old);
        return old;
    }
    return '';
}

/**
 * Load all providers (built-in + custom)
 * @returns {Providers}
 */
export function loadProviders() {
    let custom = {};
    try {
        const parsed = JSON.parse(localStorage.getItem('custom_providers') || '{}');
        if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
            custom = parsed;
        }
    } catch {
        // Corrupt localStorage value — ignore
    }
    return { ...BUILTIN_PROVIDERS, ...custom };
}

/**
 * Save custom providers to localStorage
 * @param {Providers} providers - All providers
 */
export function saveCustomProviders(providers) {
    const custom = {};
    for (const [id, config] of Object.entries(providers)) {
        if (!BUILTIN_PROVIDERS[id]) custom[id] = config;
    }
    localStorage.setItem('custom_providers', JSON.stringify(custom));
}
