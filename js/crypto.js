// Shared AES-GCM Obfuscation
// ==========================

const PBKDF2_ITERATIONS = 100000;
const AES_KEY_LENGTH = 256;
const AES_GCM_IV_SIZE = 12;

export async function getCryptoKey(passphrase) {
    const enc = new TextEncoder();
    const material = await crypto.subtle.importKey('raw', enc.encode(passphrase), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey(
        { name: 'PBKDF2', salt: enc.encode('tp7-salt-v1'), iterations: PBKDF2_ITERATIONS, hash: 'SHA-256' },
        material, { name: 'AES-GCM', length: AES_KEY_LENGTH }, false, ['encrypt', 'decrypt']
    );
}

export async function encrypt(plaintext, passphrase) {
    const key = await getCryptoKey(passphrase);
    const iv = crypto.getRandomValues(new Uint8Array(AES_GCM_IV_SIZE));
    const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(plaintext));
    return JSON.stringify({ iv: Array.from(iv), data: Array.from(new Uint8Array(encrypted)) });
}

export async function decrypt(stored, passphrase) {
    if (!stored) return '';
    try {
        const { iv, data } = JSON.parse(stored);
        const key = await getCryptoKey(passphrase);
        const decrypted = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: new Uint8Array(iv) }, key, new Uint8Array(data));
        return new TextDecoder().decode(decrypted);
    } catch (err) {
        throw new Error('Stored data could not be decrypted', { cause: err });
    }
}
