// Local Transcription Storage
// ===========================

import { encrypt, decrypt } from './crypto.js';

const PASSPHRASE = location.origin + ':tp7-transcriptions';
const STORAGE_KEY = 'tp7_transcriptions_enc';

function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// Serialize read-modify-write cycles so concurrent saves (e.g. batch mode +
// import) don't clobber each other. Cross-TAB races are out of scope.
let storageLock = Promise.resolve();
function withStorageLock(fn) {
    const run = storageLock.then(fn, fn);
    storageLock = run.catch(() => {});
    return run;
}

export async function loadTranscriptions() {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    let json;
    try {
        json = await decrypt(raw, PASSPHRASE);
    } catch (err) {
        console.warn('Stored transcriptions could not be decrypted', err);
        return {};
    }
    if (!json) return {};
    try {
        const parsed = JSON.parse(json);
        return isPlainObject(parsed) ? parsed : {};
    } catch {
        return {};
    }
}

const TAKE_PREFIX = 'tp7-take-v1:';

function takeKey(take) {
    return TAKE_PREFIX + JSON.stringify([
        take.recorder, take.filename, take.sampleRate, take.numFrames, take.numTracks, take.recordedTime
    ]);
}

export function describeTake(evt, recorder) {
    const take = {
        filename: evt.folder + '/' + evt.filename, recorder, recordedTime: Array.from(evt.dateBytes),
        date: evt.date.toISOString(), duration: evt.duration, sampleRate: evt.sampleRate,
        numFrames: evt.numFrames, numTracks: evt.numTracks
    };
    return { ...take, key: takeKey(take) };
}

export function transcriptionPath(key, data) {
    return key.startsWith(TAKE_PREFIX) ? data.filename : key;
}

// Preserve a path-only record as history. Linking it never replaces a take-specific transcript.
export function associateLegacy(take) {
    return withStorageLock(async () => {
        const all = await loadTranscriptions();
        if (!all[take.filename]?.text || all[take.key]?.text) return null;
        all[take.key] = { ...all[take.filename], ...take };
        localStorage.setItem(STORAGE_KEY, await encrypt(JSON.stringify(all), PASSPHRASE));
        return all[take.key];
    });
}

export function saveTranscription(key, data) {
    return withStorageLock(async () => {
        const all = await loadTranscriptions();
        all[key] = data;
        const encrypted = await encrypt(JSON.stringify(all), PASSPHRASE);
        localStorage.setItem(STORAGE_KEY, encrypted);
    });
}

export function deleteTranscription(key) {
    return withStorageLock(async () => {
        const all = await loadTranscriptions();
        delete all[key];
        const encrypted = await encrypt(JSON.stringify(all), PASSPHRASE);
        localStorage.setItem(STORAGE_KEY, encrypted);
    });
}

// In-memory tracking of seen files (for batch discovery, not persisted)
const seenFiles = new Map();

export function registerSeenFile(filename, metadata) {
    seenFiles.set(filename, metadata);
}

export function getSeenFiles() {
    return seenFiles;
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

/**
 * Import transcriptions from parsed data with a decisions map for conflicts.
 * @param {Object} imported - Parsed JSON object of transcriptions to import
 * @param {Map<string, 'keep'|'replace'>} decisions - Per-file conflict resolution decisions
 * @returns {Promise<{added: number, replaced: number, skipped: number, total: number}>}
 */
function isValidWordArray(words) {
    return Array.isArray(words) && words.every(w =>
        isPlainObject(w) && Number.isFinite(w.start) && Number.isFinite(w.end));
}

export function importTranscriptions(imported, decisions) {
    return withStorageLock(async () => {
        if (!isPlainObject(imported)) {
            throw new Error('Import file must contain an object');
        }
        const all = await loadTranscriptions();
        const keys = Object.keys(imported);
        let added = 0, replaced = 0, skipped = 0, invalid = 0;

        for (const key of keys) {
            const entry = imported[key];
            if (!isPlainObject(entry) || typeof entry.text !== 'string'
                || (key.startsWith(TAKE_PREFIX) && (typeof entry.filename !== 'string'
                    || !Array.isArray(entry.recordedTime) || entry.key !== key || takeKey(entry) !== key))
                || (entry.words != null && !isValidWordArray(entry.words))
                || (entry.timelineWords != null && !isValidWordArray(entry.timelineWords))) {
                invalid++;
                continue;
            }
            if (!all[key]) {
                all[key] = entry;
                added++;
            } else {
                const decision = decisions.get(key);
                if (decision === 'replace') {
                    all[key] = entry;
                    replaced++;
                } else {
                    skipped++;
                }
            }
        }

        const encrypted = await encrypt(JSON.stringify(all), PASSPHRASE);
        localStorage.setItem(STORAGE_KEY, encrypted);
        if (invalid > 0) {
            console.warn(`Import: skipped ${invalid} invalid entries`);
        }
        return { added, replaced, skipped, invalid, total: keys.length };
    });
}
