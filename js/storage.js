// Encrypted Transcription Storage
// ================================

import { encrypt, decrypt } from './crypto.js';

const PASSPHRASE = location.origin + ':tp7-transcriptions';
const STORAGE_KEY = 'tp7_transcriptions_enc';

export async function loadTranscriptions() {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const json = await decrypt(raw, PASSPHRASE);
    if (!json) return {};
    try { return JSON.parse(json); } catch { return {}; }
}

export async function saveTranscription(filename, data) {
    const all = await loadTranscriptions();
    all[filename] = data;
    const encrypted = await encrypt(JSON.stringify(all), PASSPHRASE);
    localStorage.setItem(STORAGE_KEY, encrypted);
}

export async function deleteTranscription(filename) {
    const all = await loadTranscriptions();
    delete all[filename];
    const encrypted = await encrypt(JSON.stringify(all), PASSPHRASE);
    localStorage.setItem(STORAGE_KEY, encrypted);
}

export async function registerSeenFile(filename, metadata) {
    const all = await loadTranscriptions();
    const existing = all[filename];
    if (!existing || existing.text === null) {
        all[filename] = { text: null, ...metadata };
        const encrypted = await encrypt(JSON.stringify(all), PASSPHRASE);
        localStorage.setItem(STORAGE_KEY, encrypted);
    }
}

export async function exportTranscriptions() {
    const all = await loadTranscriptions();
    const blob = new Blob([JSON.stringify(all, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'tp7-transcriptions.json';
    a.click();
    URL.revokeObjectURL(url);
}

export async function importTranscriptions(file) {
    const text = await file.text();
    const imported = JSON.parse(text);
    const all = await loadTranscriptions();
    Object.assign(all, imported);
    const encrypted = await encrypt(JSON.stringify(all), PASSPHRASE);
    localStorage.setItem(STORAGE_KEY, encrypted);
}
