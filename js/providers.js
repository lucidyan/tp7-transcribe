// Provider Management & Encrypted Key Storage
// ============================================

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
        info: 'High-quality multilingual ASR. Models: scribe_v1, scribe_v2. Word timestamps, audio events. ~$0.40/hr.',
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
        info: 'Models: whisper-1, gpt-4o-transcribe. Key format: Bearer sk-xxx. Max 25MB.',
        endpoint: 'https://api.openai.com/v1/audio/transcriptions',
        keyHeader: 'Authorization',
        defaultParams: {
            model: 'whisper-1',
            response_format: 'verbose_json',
            timestamp_granularities: ['word']
        }
    },
    groq: {
        name: 'Groq Whisper',
        info: 'Fastest inference. Models: whisper-large-v3-turbo. Free tier. Key: Bearer gsk_xxx',
        endpoint: 'https://api.groq.com/openai/v1/audio/transcriptions',
        keyHeader: 'Authorization',
        defaultParams: {
            model: 'whisper-large-v3-turbo',
            response_format: 'verbose_json'
        }
    }
};

/**
 * Get crypto key derived from origin for AES-GCM encryption
 * @returns {Promise<CryptoKey>}
 */
async function getCryptoKey() {
    const enc = new TextEncoder();
    const material = await crypto.subtle.importKey('raw', enc.encode(location.origin + ':tp7-keys'), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey(
        { name: 'PBKDF2', salt: enc.encode('tp7-salt-v1'), iterations: 100000, hash: 'SHA-256' },
        material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']
    );
}

/**
 * Encrypt API key using AES-GCM
 * @param {string} plaintext - API key to encrypt
 * @returns {Promise<string>} JSON string with IV and encrypted data
 */
async function encryptKey(plaintext) {
    const key = await getCryptoKey();
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(plaintext));
    return JSON.stringify({ iv: Array.from(iv), data: Array.from(new Uint8Array(encrypted)) });
}

/**
 * Decrypt API key using AES-GCM
 * @param {string|null} stored - Encrypted JSON string
 * @returns {Promise<string>} Decrypted API key or empty string
 */
async function decryptKey(stored) {
    if (!stored) return '';
    try {
        const { iv, data } = JSON.parse(stored);
        const key = await getCryptoKey();
        const decrypted = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: new Uint8Array(iv) }, key, new Uint8Array(data));
        return new TextDecoder().decode(decrypted);
    } catch {
        return '';
    }
}

/**
 * Save encrypted API key to localStorage
 * @param {string} providerId - Provider ID
 * @param {string} value - API key to save
 */
export async function saveApiKey(providerId, value) {
    if (!value) {
        localStorage.removeItem(`${providerId}_api_key_enc`);
        localStorage.removeItem(`${providerId}_api_key`);
        return;
    }
    const encrypted = await encryptKey(value);
    localStorage.setItem(`${providerId}_api_key_enc`, encrypted);
    localStorage.removeItem(`${providerId}_api_key`);
}

/**
 * Load and decrypt API key from localStorage
 * @param {string} providerId - Provider ID
 * @returns {Promise<string>} Decrypted API key or empty string
 */
export async function loadApiKey(providerId) {
    const enc = localStorage.getItem(`${providerId}_api_key_enc`);
    if (enc) return await decryptKey(enc);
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
    const custom = JSON.parse(localStorage.getItem('custom_providers') || '{}');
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
