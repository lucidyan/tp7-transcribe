// Speech APIs that do not take one multipart upload and answer with { text, words }.
// Each adapter returns that shape, with word times in seconds.

async function call(url, init) {
    const res = await fetch(url, { ...init, redirect: 'error' });
    if (!res.ok) {
        const body = await res.text().catch(() => '');
        throw new Error(`HTTP ${res.status}: ${body.slice(0, 200)}`);
    }
    return res.json();
}

const json = { 'Content-Type': 'application/json' };

// shortcut: polls until the provider answers or the user cancels, add a deadline if jobs ever hang.
async function poll(read, pending, signal, pollMs) {
    for (;;) {
        await new Promise((resolve, reject) => {
            const timer = setTimeout(resolve, pollMs);
            signal?.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
        });
        const job = await read();
        if (!pending(job)) return job;
    }
}

export const ADAPTERS = {
    // One request: raw audio body, options in the query string.
    async deepgram({ audio, endpoint, apiKey, params, signal }) {
        const url = new URL(endpoint);
        for (const [key, value] of Object.entries(params)) {
            for (const v of [value].flat()) url.searchParams.append(key, v);
        }
        const data = await call(url, { method: 'POST', body: audio, signal,
            headers: { Authorization: 'Token ' + apiKey, 'Content-Type': 'audio/wav' } });
        const best = data.results?.channels?.[0]?.alternatives?.[0];
        if (!best) throw new Error('Deepgram returned no transcript');
        return { text: best.transcript, words: (best.words || []).map(w =>
            ({ text: w.punctuated_word || w.word, start: w.start, end: w.end })) };
    },

    // Upload, create a job, poll it. Word times arrive in milliseconds.
    async assemblyai({ audio, endpoint, apiKey, params, signal, pollMs = 3000 }) {
        const headers = { Authorization: apiKey };
        const { upload_url } = await call(endpoint + '/upload', { method: 'POST', headers, body: audio, signal });
        const created = await call(endpoint + '/transcript', { method: 'POST', signal,
            headers: { ...headers, ...json }, body: JSON.stringify({ ...params, audio_url: upload_url }) });
        const job = await poll(() => call(endpoint + '/transcript/' + created.id, { headers, signal }),
            j => j.status === 'queued' || j.status === 'processing', signal, pollMs);
        if (job.status !== 'completed') throw new Error(job.error || 'AssemblyAI job ' + job.status);
        return { text: job.text, words: (job.words || []).map(w =>
            ({ text: w.text, start: w.start / 1000, end: w.end / 1000 })) };
    },

    // JSON body with base64 audio. The reply is passed through: text, plus timestamps when the model gives them.
    async openrouter({ audio, endpoint, apiKey, params, signal }) {
        const bytes = new Uint8Array(await audio.arrayBuffer());
        let binary = '';
        for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        return call(endpoint, { method: 'POST', signal, headers: { Authorization: 'Bearer ' + apiKey, ...json },
            body: JSON.stringify({ ...params, input_audio: { data: btoa(binary), format: 'wav' } }) });
    },

    async gladia({ audio, endpoint, apiKey, params, signal, pollMs = 3000 }) {
        const headers = { 'x-gladia-key': apiKey };
        const form = new FormData();
        form.append('audio', audio, 'audio.wav');
        const { audio_url } = await call(endpoint + '/upload', { method: 'POST', headers, body: form, signal });
        const created = await call(endpoint + '/pre-recorded', { method: 'POST', signal,
            headers: { ...headers, ...json }, body: JSON.stringify({ ...params, audio_url }) });
        const job = await poll(() => call(endpoint + '/pre-recorded/' + created.id, { headers, signal }),
            j => j.status === 'queued' || j.status === 'processing', signal, pollMs);
        const result = job.result?.transcription;
        if (job.status !== 'done' || !result) throw new Error('Gladia job ' + job.status);
        return { text: result.full_transcript, words: (result.utterances || []).flatMap(u => u.words || [])
            .map(w => ({ text: w.word.trim(), start: w.start, end: w.end })) };
    },

    // The params object is sent as transcription_config.
    async speechmatics({ audio, endpoint, apiKey, params, signal, pollMs = 3000 }) {
        const headers = { Authorization: 'Bearer ' + apiKey };
        const form = new FormData();
        form.append('data_file', audio, 'audio.wav');
        form.append('config', JSON.stringify({ type: 'transcription', transcription_config: params }));
        const { id } = await call(endpoint + '/jobs', { method: 'POST', headers, body: form, signal });
        const { job } = await poll(() => call(endpoint + '/jobs/' + id, { headers, signal }),
            j => j.job.status === 'running', signal, pollMs);
        if (job.status !== 'done') throw new Error('Speechmatics job ' + job.status);
        const { results } = await call(endpoint + '/jobs/' + id + '/transcript?format=json-v2', { headers, signal });
        let text = '';
        const words = [];
        for (const item of results) {
            const content = item.alternatives?.[0]?.content ?? '';
            if (item.type === 'punctuation') { text += content; continue; }
            text += (text ? ' ' : '') + content;
            words.push({ text: content, start: item.start_time, end: item.end_time });
        }
        return { text, words };
    }
};
