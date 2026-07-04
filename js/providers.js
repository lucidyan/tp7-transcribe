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
 */

/**
 * @typedef {Object.<string, ProviderConfig>} Providers
 */

/**
 * Built-in providers (ElevenLabs first = default)
 * @type {Providers}
 */
export const BUILTIN_PROVIDERS = {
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
    local: {
        name: 'Local Whisper (whisper.cpp)',
        info: 'Runs fully offline on your machine — no API key needed (localhost endpoints skip auth). Start it with: whisper-server -m ggml-large-v3-turbo.bin --host 127.0.0.1 --port 8080 (brew install whisper-cpp; model at https://huggingface.co/ggerganov/whisper.cpp). Set "language" to "" for auto-detect.',
        endpoint: 'http://localhost:8080/inference',
        keyHeader: 'Authorization',
        defaultParams: {
            response_format: 'verbose_json',
            temperature: 0
        }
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
