import { readPcm, exportPcm } from './lib/pcm.js';

export function initOriginal() {
    const el = id => document.getElementById(id);
    const input = el('original-file');
    const info = el('original-info');
    const save = el('original-save');
    const select = el('original-channels');
    const button = el('original-export');
    let fmt = null;
    let url = null;
    let revision = 0;
    input.onchange = async () => {
        const current = ++revision;
        const file = input.files[0];
        if (url) URL.revokeObjectURL(url);
        fmt = null;
        select.replaceChildren();
        select.disabled = button.disabled = save.hidden = true;
        info.textContent = '';
        if (!file) return;
        url = URL.createObjectURL(file);
        save.href = url;
        save.download = file.name;
        save.hidden = false;
        info.textContent = file.name + ' · ' + file.size + ' bytes';
        try {
            const format = await readPcm(file);
            if (current !== revision) return;
            if (format) {
                fmt = format;
                info.textContent += ` · ${fmt.channels} ch · ${fmt.rate} Hz · ${fmt.width * 8} bit`;
                select.add(new Option('All channels', 'all'));
                for (let ch = 0; ch < fmt.channels; ch += 2) {
                    const label = 'Track ' + (1 + ch / 2);
                    if (ch + 1 < fmt.channels) select.add(new Option(label + ' stereo', ch + ',' + (ch + 1)));
                    select.add(new Option(label + ' L', ch));
                    if (ch + 1 < fmt.channels) select.add(new Option(label + ' R', ch + 1));
                }
                select.add(new Option('Mono mix', 'mono'));
                select.disabled = button.disabled = false;
            }
            if (file.size <= 128 * 1024 * 1024 && crypto.subtle) {
                const hash = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
                if (current === revision) info.textContent += ' · SHA-256 ' +
                    Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
            }
        } catch (err) {
            if (current === revision) info.textContent += ' · ' + err.message;
        }
    };
    button.onclick = async () => {
        const current = revision;
        const file = input.files[0];
        const value = select.value;
        const label = select.selectedOptions[0].text;
        const indexes = ['all','mono'].includes(value)
            ? Array.from({length:fmt.channels}, (_, i) => i) : value.split(',').map(Number);
        button.disabled = true;
        try {
            const copy = await exportPcm(file, fmt, indexes, value === 'mono',
                el('preview-start').valueAsNumber, el('preview-length').valueAsNumber);
            if (current !== revision) return;
            const link = document.createElement('a');
            link.href = URL.createObjectURL(copy);
            link.download = file.name.replace(/\.wav$/i, '') + '-' + label + '.wav';
            link.click();
            setTimeout(() => URL.revokeObjectURL(link.href), 30000);
        } catch (err) {
            if (current === revision) info.textContent = err.message;
        } finally {
            if (current === revision) button.disabled = false;
        }
    };
}
