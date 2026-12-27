// Integer WAV channel export. Work in native frames with no resampling.
const tag = (data, pos) => String.fromCharCode(...new Uint8Array(data.buffer, pos, 4));
export async function readPcm(file) {
    const head = new DataView(await file.slice(0, 12).arrayBuffer());
    if (head.byteLength < 12 || tag(head, 0) !== 'RIFF' || tag(head, 8) !== 'WAVE') return null;
    const end = head.getUint32(4, true) + 8;
    if (end > file.size) throw new Error('Truncated RIFF file');
    let format = null;
    for (let pos = 12; pos + 8 <= end;) {
        const data = new DataView(await file.slice(pos, pos + 48).arrayBuffer());
        const length = data.getUint32(4, true);
        const chunk = tag(data, 0);
        pos += 8;
        if (pos + length > end) throw new Error('Truncated WAV chunk');
        if (chunk === 'fmt ' && length >= 16) {
            const code = data.getUint16(8, true);
            if (code !== 1 && !(code === 65534 && length >= 40 && data.getUint32(32, true) === 1)) return null;
            const channels = data.getUint16(10, true);
            const rate = data.getUint32(12, true);
            const stride = data.getUint16(20, true);
            const width = data.getUint16(22, true) / 8;
            if (!channels || !rate || channels > 12 || ![2,3,4].includes(width) || stride !== channels * width) return null;
            format = { channels, width, stride, rate };
        }
        if (chunk === 'data' && format) {
            if (length % format.stride) throw new Error('Partial PCM frame');
            return { ...format, offset: pos, frames: length / format.stride };
        }
        pos += length + length % 2;
    }
    return null;
}

export async function exportPcm(file, fmt, indexes, mix = false, start = 0, seconds = 0) {
    const { rate, frames, width, stride, offset, channels } = fmt;
    if (!indexes.length || indexes.some(i => !Number.isInteger(i) || i < 0 || i >= channels)) {
        throw new RangeError('Invalid channel selection');
    }
    const first = start * rate;
    const last = seconds ? first + seconds * rate : frames;
    if (!Number.isInteger(first) || !Number.isInteger(last) || first < 0 || first >= last || last > frames) {
        throw new RangeError('Invalid PCM range');
    }
    const count = mix ? 1 : indexes.length;
    const bytes = (last - first) * count * width;
    if (bytes > 0xffffffff - 37) throw new RangeError('PCM copy exceeds the WAV size limit');
    const header = new Uint8Array(44);
    const view = new DataView(header.buffer);
    const write = (at, value) => header.set(new TextEncoder().encode(value), at);
    write(0, 'RIFF');
    write(8, 'WAVEfmt ');
    write(36, 'data');
    for (const [at,value] of [[4, 36 + bytes + bytes % 2], [16, 16], [24, rate], [28, rate * count * width], [40, bytes]]) {
        view.setUint32(at, value, true);
    }
    for (const [at,value] of [[20, 1], [22, count], [32, count * width], [34, 8 * width]]) {
        view.setUint16(at, value, true);
    }
    const parts = [header];
    for (let n = first; n < last; n += 65536) {
        const size = Math.min(65536, last - n);
        const input = new Uint8Array(await file.slice(offset + n * stride, offset + (n + size) * stride).arrayBuffer());
        if (input.length !== size * stride) throw new Error('Incomplete source read');
        const output = new Uint8Array(size * count * width);
        let to = 0;
        for (let i = 0; i < input.length; i += stride) {
            let sum = 0;
            for (const channel of indexes) {
                const at = i + channel * width;
                if (mix) {
                    let value = 0;
                    for (let b = width - 1; b >= 0; b--) value = (value << 8) | input[at + b];
                    const shift = 32 - width * 8;
                    sum += (value << shift) >> shift;
                } else {
                    for (let b = 0; b < width; b++) output[to++] = input[at + b];
                }
            }
            if (mix) {
                const avg = Math.round(sum / indexes.length);
                for (let b = 0; b < width; b++) output[to++] = avg >> (8 * b);
            }
        }
        parts.push(output);
    }
    if (bytes % 2) parts.push(new Uint8Array(1));
    return new Blob(parts, { type: 'audio/wav' });
}
