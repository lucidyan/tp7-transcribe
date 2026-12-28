// The adapters are checked against scripted replies in each provider's documented shape, not live APIs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ADAPTERS } from '../../js/lib/asr-adapters.js';

function script(replies) {
    const calls = [];
    globalThis.fetch = async (url, init) => {
        calls.push({ url: String(url), init });
        const body = replies.shift();
        return { ok: !body.fail, status: body.fail || 200, json: async () => body, text: async () => 'denied' };
    };
    return calls;
}
const run = (name, endpoint, params = {}) => ADAPTERS[name]({
    audio: new Blob(['x']), endpoint, apiKey: 'k', params, pollMs: 0 });

test('deepgram sends params in the query and a Token header', async () => {
    const calls = script([{ results: { channels: [{ alternatives: [{ transcript: 'Hi there.',
        words: [{ word: 'hi', punctuated_word: 'Hi', start: 0.1, end: 0.4 }] }] }] } }]);
    const out = await run('deepgram', 'https://api.deepgram.com/v1/listen', { model: 'nova-3', keyterm: ['a', 'b'] });
    assert.equal(calls[0].url, 'https://api.deepgram.com/v1/listen?model=nova-3&keyterm=a&keyterm=b');
    assert.equal(calls[0].init.headers.Authorization, 'Token k');
    assert.deepEqual(out, { text: 'Hi there.', words: [{ text: 'Hi', start: 0.1, end: 0.4 }] });
});

test('assemblyai uploads, polls and converts milliseconds', async () => {
    const calls = script([{ upload_url: 'u' }, { id: 'j', status: 'queued' }, { status: 'processing' },
        { status: 'completed', text: 'Hi', words: [{ text: 'Hi', start: 100, end: 400 }] }]);
    const out = await run('assemblyai', 'https://api.assemblyai.com/v2', { language_detection: true });
    assert.deepEqual(calls.map(c => c.url.slice(29)), ['/upload', '/transcript', '/transcript/j', '/transcript/j']);
    assert.deepEqual(JSON.parse(calls[1].init.body), { language_detection: true, audio_url: 'u' });
    assert.equal(calls[0].init.headers.Authorization, 'k');
    assert.deepEqual(out.words, [{ text: 'Hi', start: 0.1, end: 0.4 }]);
});

test('gladia and speechmatics map their job results', async () => {
    script([{ audio_url: 'u' }, { id: 'j' }, { status: 'done', result: { transcription: {
        full_transcript: 'Hi', utterances: [{ words: [{ word: ' Hi', start: 0.1, end: 0.4 }] }] } } }]);
    assert.deepEqual(await run('gladia', 'https://api.gladia.io/v2'),
        { text: 'Hi', words: [{ text: 'Hi', start: 0.1, end: 0.4 }] });
    const calls = script([{ id: 'j' }, { job: { status: 'done' } }, { results: [
        { type: 'word', start_time: 0.1, end_time: 0.4, alternatives: [{ content: 'Hi' }] },
        { type: 'word', start_time: 0.5, end_time: 0.8, alternatives: [{ content: 'there' }] },
        { type: 'punctuation', alternatives: [{ content: '.' }] }] }]);
    const out = await run('speechmatics', 'https://asr.api.speechmatics.com/v2', { language: 'auto' });
    assert.equal(out.text, 'Hi there.');
    assert.equal(out.words.length, 2);
    assert.equal(JSON.parse(calls[0].init.body.get('config')).transcription_config.language, 'auto');
});

test('openrouter posts base64 audio as JSON', async () => {
    const calls = script([{ text: 'Hi' }]);
    const out = await run('openrouter', 'https://openrouter.ai/api/v1/audio/transcriptions', { model: 'openai/whisper-1' });
    assert.deepEqual(JSON.parse(calls[0].init.body),
        { model: 'openai/whisper-1', input_audio: { data: 'eA==', format: 'wav' } });
    assert.equal(out.text, 'Hi');
});

test('a refused request and a failed job surface as errors', async () => {
    script([{ fail: 401 }]);
    await assert.rejects(run('deepgram', 'https://api.deepgram.com/v1/listen'), /HTTP 401: denied/);
    script([{ upload_url: 'u' }, { id: 'j', status: 'queued' }, { status: 'error', error: 'bad audio' }]);
    await assert.rejects(run('assemblyai', 'https://api.assemblyai.com/v2'), /bad audio/);
});
