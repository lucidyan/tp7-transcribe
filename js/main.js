// TP-7 Transcriber - Main Entry Point
// ====================================

// Build timestamp for debug (injected by serve.py for local dev)
// __BUILD_TIME_INJECT__

import { elements, initElements, log, sleep } from './ui.js';
import { state } from './state.js';
import { updateButtonStates, connect, disconnect, tp7Play, tp7Pause, tp7Stop, tp7SeekTo, tp7MuteDevice, setPreviewCallbacks, setFileListRefreshCallback, startSessionKeepalive, stopSessionKeepalive } from './ble.js';
import { connectUsb } from './usb-midi.js';
import { transcribe, cancelTranscription, displayTranscription, displaySavedTranscription, reportInterruptedRun, downloadWav, setWordSeekCallback, initCopyButtons } from './transcribe.js';
import { runTransfer, initTransfer } from './transfer.js';
import { createProviderSettingsController } from './provider-settings.js';
import { initPreviewController } from './preview-controller.js';
import { initTp7SeekController } from './tp7-seek-controller.js';
import { loadTranscriptions, exportTranscriptions, importTranscriptions, transcriptionPath } from './storage.js';
import { initFileBrowser, refreshFileList } from './file-browser.js';
import { startBatchTranscribe, stopBatchTranscribe, isBatchRunning } from './batch-transcribe.js';

function safeTransport(promise) {
    if (promise && typeof promise.catch === 'function') {
        promise.catch(err => log(`Transport error: ${err.message}`, 'error'));
    }
}

function bindStaticEvents(providerSettingsController) {
    elements.settingsToggle.addEventListener('click', () => {
        elements.settingsBlock.classList.toggle('collapsed');
    });

    elements.connectBtn.addEventListener('click', () => {
        const transport = elements.transportSelect?.value || 'ble';
        return transport === 'usb' ? connectUsb() : connect();
    });
    elements.disconnectBtn.addEventListener('click', disconnect);
    elements.transferBtn.addEventListener('click', runTransfer);
    elements.transcribeBtn.addEventListener('click', createTranscribeHandler(providerSettingsController));
    elements.downloadBtn.addEventListener('click', downloadWav);
    initCopyButtons();

    elements.tp7PlayBtn.addEventListener('click', () => {
        const p = state.tp7Playing ? tp7Pause() : tp7Play();
        safeTransport(p);
    });

    elements.tp7StopBtn.addEventListener('click', () => safeTransport(tp7Stop()));
    elements.deviceMuteBtn.addEventListener('click', () => safeTransport(tp7MuteDevice(!state.tp7DeviceMuted)));
    document.querySelectorAll('[data-jump]').forEach(btn => {
        btn.onclick = () => tp7SeekTo(state.tp7CurrentPosition + Number(btn.dataset.jump))
            .catch(err => log(err.message, 'error'));
    });
    initTransfer();
    updateButtonStates();

    // Import/Export
    elements.exportBtn.addEventListener('click', exportTranscriptions);
    elements.importBtn.addEventListener('click', () => elements.importFile.click());
    elements.importFile.addEventListener('change', async (e) => {
        if (e.target.files[0]) {
            try {
                const fileText = await e.target.files[0].text();
                const imported = JSON.parse(fileText);
                if (!isPlainObject(imported)) {
                    throw new Error('Import file must contain an object');
                }
                const existing = await loadTranscriptions();
                const conflicts = Object.keys(imported).filter(k => existing[k]);
                const newCount = Object.keys(imported).length - conflicts.length;

                if (conflicts.length === 0) {
                    // No conflicts — import directly
                    const result = await importTranscriptions(imported, new Map());
                    refreshFileList();
                    log(`Imported: ${result.added} new, ${result.replaced} replaced, ${result.skipped} skipped`, 'success');
                } else {
                    // Show conflict resolution modal
                    showImportConflictModal(imported, existing, conflicts, newCount);
                }
            } catch (err) {
                log(`Import error: ${err.message}`, 'error');
            }
            e.target.value = '';
        }
    });

    const cancelTranscribeBtn = document.getElementById('cancel-transcribe-btn');
    if (cancelTranscribeBtn) cancelTranscribeBtn.addEventListener('click', cancelTranscription);

    // Import conflict modal buttons
    const importCancelBtn = document.getElementById('importCancel');
    if (importCancelBtn) {
        importCancelBtn.addEventListener('click', () => {
            closeImportModal(elements.importConflictModal);
        });
    }
    elements.importKeepAll.addEventListener('click', () => {
        elements.conflictList.querySelectorAll('.conflict-card').forEach(card => {
            setConflictChoice(card, 'keep');
        });
    });
    elements.importReplaceAll.addEventListener('click', () => {
        elements.conflictList.querySelectorAll('.conflict-card').forEach(card => {
            setConflictChoice(card, 'replace');
        });
    });
    elements.importConfirm.addEventListener('click', async () => {
        const modal = elements.importConflictModal;
        const imported = modal._importData;
        const decisions = new Map();
        modal.querySelectorAll('.conflict-card').forEach(card => {
            decisions.set(card.dataset.filename, card.dataset.choice || 'keep');
        });
        try {
            const result = await importTranscriptions(imported, decisions);
            refreshFileList();
            log(`Imported: ${result.added} new, ${result.replaced} replaced, ${result.skipped} skipped`, 'success');
        } catch (err) {
            log(`Import error: ${err.message}`, 'error');
        }
        closeImportModal(modal);
    });

    // Transcribe All
    elements.transcribeAllBtn.addEventListener('click', () => {
        if (isBatchRunning()) {
            stopBatchTranscribe();
        } else {
            const providers = providerSettingsController.getProviders();
            startBatchTranscribe(providers).then(() => refreshFileList());
        }
    });
}

function createTranscribeHandler(providerSettingsController) {
    return async function runTranscribe() {
        if (!state.transferredSamples || !state.transferredTake) {
            log('Transfer audio first', 'error');
            return;
        }

        // Snapshot the transferred track now — the awaits below yield to track
        // changes, which null/replace these fields before display time.
        const take = state.transferredTake;
        const samplesSnapshot = state.transferredSamples;
        const wavBlobSnapshot = state.lastWavBlob;

        // Left playing, the recorder runs on into the next take and drops this selection mid-transcription.
        if (state.characteristic && state.tp7Playing) await tp7Pause().catch(err => log(err.message, 'error'));

        state.transcribing = true;
        updateButtonStates();

        // Retranscribe warning
        let transcriptions;
        try {
            transcriptions = await loadTranscriptions();
        } catch (err) {
            log('Cannot check saved transcript — ' + err.message, 'error');
            state.transcribing = false;
            updateButtonStates();
            return;
        }
        if (transcriptions[take.key]?.text) {
            if (!confirm('This file already has a transcription. Overwrite?')) {
                state.transcribing = false;
                updateButtonStates();
                return;
            }
        }
        // Pressing Transcribe asks to see this take's new result, even while an earlier
        // transcript of the same path is on screen. Otherwise the old one would stay.
        if (state.selection === take.key) state.transcriptKey = null;
        const startTime = Date.now();
        // Fixed label width: animated dots made the button reflow/jump on mobile
        const timer = setInterval(() => {
            const elapsed = Math.floor((Date.now() - startTime) / 1000);
            elements.transcribeBtn.textContent = `Transcribing ${elapsed}s…`;
        }, 500);
        const cancelBtn = document.getElementById('cancel-transcribe-btn');
        if (cancelBtn) cancelBtn.classList.remove('hidden');

        await sleep(0);

        try {
            const providers = providerSettingsController.getProviders();
            // Keep the TP-7 session alive while the (long) API call runs
            startSessionKeepalive();
            const result = await transcribe(wavBlobSnapshot, providers, take.key);
            const saved = transcriptions[take.key]?.text;
            if (result && (result.text || !saved)) {
                await displayTranscription(result, samplesSnapshot, take);
                refreshFileList();
            } else if (saved && (!state.characteristic || state.selection === take.key)) {
                // Cancelled, failed or empty: the saved transcript was never replaced, so put it back on screen.
                displaySavedTranscription(transcriptions[take.key], take.key);
            }
        } catch (error) {
            log(`Error: ${error.message}`, 'error');
        } finally {
            stopSessionKeepalive();
            clearInterval(timer);
            if (cancelBtn) cancelBtn.classList.add('hidden');
            state.transcribing = false;
            updateButtonStates();
            elements.transcribeBtn.textContent = 'Transcribe';
        }
    };
}

function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function createTextElement(tagName, className, text) {
    const el = document.createElement(tagName);
    if (className) el.className = className;
    el.textContent = text;
    return el;
}

function showImportConflictModal(imported, existing, conflicts, newCount) {
    const modal = elements.importConflictModal;
    modal._importData = imported;

    elements.importSummary.innerHTML = '';
    elements.importSummary.appendChild(createTextElement(
        'div',
        'conflict-summary',
        `${newCount} new file${newCount !== 1 ? 's' : ''} will be added. ` +
            `${conflicts.length} file${conflicts.length !== 1 ? 's have' : ' has'} conflicts:`
    ));

    elements.conflictList.innerHTML = '';
    for (const filename of conflicts) {
        const ex = existing[filename];
        const im = imported[filename];
        const card = document.createElement('div');
        card.className = 'conflict-card';
        card.dataset.filename = filename;
        card.dataset.choice = 'keep';

        const exDate = ex.transcribedAt ? new Date(ex.transcribedAt).toLocaleDateString() : '—';
        const imDate = im.transcribedAt ? new Date(im.transcribedAt).toLocaleDateString() : '—';
        const exProvider = (ex.provider && ex.provider.name) || (typeof ex.provider === 'string' ? ex.provider : '—');
        const imProvider = (im.provider && im.provider.name) || (typeof im.provider === 'string' ? im.provider : '—');
        const exPreview = ex.text || '(empty)';
        const imPreview = im.text || '(empty)';

        card.appendChild(createTextElement('div', 'conflict-header', transcriptionPath(filename, ex).replace(/^recordings\//, '')));

        const sides = document.createElement('div');
        sides.className = 'conflict-sides';

        const keepSide = document.createElement('div');
        keepSide.className = 'conflict-side chosen';
        keepSide.dataset.side = 'keep';
        keepSide.append(
            createTextElement('div', 'side-label', 'Existing'),
            createTextElement('div', 'meta', `${exDate} · ${exProvider}`),
            createTextElement('div', 'preview', exPreview)
        );

        const replaceSide = document.createElement('div');
        replaceSide.className = 'conflict-side';
        replaceSide.dataset.side = 'replace';
        replaceSide.append(
            createTextElement('div', 'side-label', 'Imported'),
            createTextElement('div', 'meta', `${imDate} · ${imProvider}`),
            createTextElement('div', 'preview', imPreview)
        );

        sides.append(keepSide, replaceSide);
        card.appendChild(sides);

        const actions = document.createElement('div');
        actions.className = 'conflict-actions';
        const keepBtn = createTextElement('button', 'small-btn chosen', 'Keep');
        keepBtn.dataset.action = 'keep';
        const replaceBtn = createTextElement('button', 'small-btn', 'Replace');
        replaceBtn.dataset.action = 'replace';
        actions.append(keepBtn, replaceBtn);
        card.appendChild(actions);

        card.querySelectorAll('.conflict-actions button').forEach(btn => {
            btn.addEventListener('click', () => setConflictChoice(card, btn.dataset.action));
        });

        elements.conflictList.appendChild(card);
    }

    modal.classList.add('active');
    modal._savedScrollY = window.scrollY;
    document.body.style.top = `-${window.scrollY}px`;
    document.body.classList.add('modal-open');

    // Block background page scroll on mobile
    const content = modal.querySelector('.modal-content');
    modal._blockTouch = (e) => e.preventDefault();
    modal._lastTouchY = 0;
    modal._trackTouchStart = (e) => { modal._lastTouchY = e.touches[0].clientY; };
    modal._allowTouch = (e) => {
        const touchY = e.touches[0].clientY;
        const delta = modal._lastTouchY - touchY; // positive = scrolling down
        modal._lastTouchY = touchY;
        const { scrollTop, scrollHeight, clientHeight } = content;
        const isScrollable = scrollHeight > clientHeight;
        const atTop = scrollTop <= 0;
        const atBottom = scrollTop + clientHeight >= scrollHeight - 1;
        if (!isScrollable || (atTop && delta < 0) || (atBottom && delta > 0)) {
            e.preventDefault();
        }
        e.stopPropagation();
    };
    modal.addEventListener('touchmove', modal._blockTouch, { passive: false });
    content.addEventListener('touchstart', modal._trackTouchStart, { passive: true });
    content.addEventListener('touchmove', modal._allowTouch, { passive: false });
}

function closeImportModal(modal) {
    modal.classList.remove('active');
    document.body.classList.remove('modal-open');
    document.body.style.top = '';
    window.scrollTo(0, modal._savedScrollY || 0);
    // Remove touch listeners
    if (modal._blockTouch) {
        modal.removeEventListener('touchmove', modal._blockTouch);
        const content = modal.querySelector('.modal-content');
        content.removeEventListener('touchstart', modal._trackTouchStart);
        content.removeEventListener('touchmove', modal._allowTouch);
    }
}

function setConflictChoice(card, choice) {
    card.dataset.choice = choice;
    card.classList.add('resolved');
    card.querySelectorAll('.conflict-actions button').forEach(btn => {
        btn.classList.toggle('chosen', btn.dataset.action === choice);
    });
    card.querySelectorAll('.conflict-side').forEach(side => {
        side.classList.toggle('chosen', side.dataset.side === choice);
    });
}

function setTransportOptionState(value, available, reason) {
    const option = elements.transportSelect?.querySelector(`option[value="${value}"]`);
    if (!option) return;
    option.disabled = !available;
    option.title = available ? '' : reason;
}

function initTransportAvailability() {
    const bluetoothAvailable = !!navigator.bluetooth;
    const usbMidiAvailable = !!navigator.requestMIDIAccess;
    const warnings = [];

    setTransportOptionState(
        'ble',
        bluetoothAvailable,
        'Web Bluetooth is unavailable in this browser.'
    );
    setTransportOptionState(
        'usb',
        usbMidiAvailable,
        'Web MIDI is unavailable in this browser.'
    );

    if (!bluetoothAvailable && usbMidiAvailable) {
        elements.transportSelect.value = 'usb';
    } else {
        elements.transportSelect.value = 'ble';
    }

    if (!bluetoothAvailable && !usbMidiAvailable) {
        // Insecure origins (plain http on a non-localhost host) hide both APIs in
        // every browser — say so instead of blaming browser support.
        warnings.push(window.isSecureContext
            ? 'This browser supports neither Web Bluetooth nor Web MIDI. On iOS, open this page in ' +
              '<a href="https://apps.apple.com/us/app/bluefy-web-ble-browser/id1492822055" target="_blank" rel="noopener">Bluefy</a> or enable ' +
              '<a href="https://apps.apple.com/tt/app/beacio/id6761301368" target="_blank" rel="noopener">beacio</a> in Safari and reload. ' +
              'On Android or desktop, try Chrome or Edge.'
            : 'This page is not served over HTTPS, so the browser hides Web Bluetooth and Web MIDI. Open it via https:// (or localhost).');
    } else if (!bluetoothAvailable) {
        warnings.push('Bluetooth unavailable; use USB MIDI in Chrome/Edge if your TP-7 is wired.');
    } else if (!usbMidiAvailable) {
        warnings.push('USB MIDI unavailable; use Bluetooth in a Web Bluetooth browser.');
    }

    if (elements.transportWarning && elements.transportWarningText) {
        elements.transportWarning.classList.toggle('hidden', warnings.length === 0);
        // Fixed strings from this function only, so markup is safe here.
        elements.transportWarningText.innerHTML = warnings.join(' ');
    }

    elements.connectBtn.disabled = !bluetoothAvailable && !usbMidiAvailable;
    return { bluetoothAvailable, usbMidiAvailable };
}

async function initApp() {
    initElements();
    reportInterruptedRun();
    initTransportAvailability();

    const providerSettingsController = createProviderSettingsController();
    await providerSettingsController.init();

    bindStaticEvents(providerSettingsController);

    const preview = initPreviewController();
    setPreviewCallbacks(preview.syncPlay, preview.syncPause, preview.syncSeek, preview.reset, preview.syncPosition);
    setWordSeekCallback(tp7SeekTo);

    initTp7SeekController(tp7SeekTo);
    initFileBrowser();
    setFileListRefreshCallback(refreshFileList);

    // Show browser section if we have stored transcriptions
    const transcriptions = await loadTranscriptions();
    if (Object.keys(transcriptions).length > 0) {
        elements.browserSection.classList.remove('hidden');
    }

    log('Ready. Connect to TP-7 to begin.');
}

initApp().catch((error) => {
    console.error(error);
    log(`Initialization failed: ${error.message}`, 'error');
});
