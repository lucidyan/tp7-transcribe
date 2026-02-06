// TP-7 Transcriber - Main Entry Point
// ====================================

// Build timestamp for debug (injected by serve.py for local dev)
// __BUILD_TIME_INJECT__

import { elements, initElements, log, sleep } from './ui.js';
import { state } from './state.js';
import { connect, disconnect, tp7Play, tp7Pause, tp7Stop, tp7SeekTo, setPreviewCallbacks } from './ble.js';
import { transcribe, displayTranscription, downloadWav, setWordSeekCallback, initCopyButtons } from './transcribe.js';
import { runTransfer } from './transfer.js';
import { createProviderSettingsController } from './provider-settings.js';
import { initPreviewController } from './preview-controller.js';
import { initTp7SeekController } from './tp7-seek-controller.js';
import { loadTranscriptions, exportTranscriptions, importTranscriptions } from './storage.js';
import { initFileBrowser, refreshFileList } from './file-browser.js';
import { startBatchTranscribe, stopBatchTranscribe, isBatchRunning } from './batch-transcribe.js';

function bindStaticEvents(providerSettingsController) {
    elements.settingsToggle.addEventListener('click', () => {
        elements.settingsBlock.classList.toggle('collapsed');
    });

    elements.connectBtn.addEventListener('click', connect);
    elements.disconnectBtn.addEventListener('click', disconnect);
    elements.transferBtn.addEventListener('click', runTransfer);
    elements.transcribeBtn.addEventListener('click', createTranscribeHandler(providerSettingsController));
    elements.downloadBtn.addEventListener('click', downloadWav);
    initCopyButtons();

    elements.tp7PlayBtn.addEventListener('click', () => {
        if (state.tp7Playing) {
            tp7Pause();
        } else {
            tp7Play();
        }
    });

    elements.tp7StopBtn.addEventListener('click', tp7Stop);
    elements.tp7PrevBtn.addEventListener('click', () => log('Prev track: Use TP-7 directly'));
    elements.tp7NextBtn.addEventListener('click', () => log('Next track: Use TP-7 directly'));

    // Import/Export
    elements.exportBtn.addEventListener('click', exportTranscriptions);
    elements.importBtn.addEventListener('click', () => elements.importFile.click());
    elements.importFile.addEventListener('change', async (e) => {
        if (e.target.files[0]) {
            try {
                await importTranscriptions(e.target.files[0]);
                refreshFileList();
                log('Transcriptions imported', 'success');
            } catch (err) {
                log(`Import error: ${err.message}`, 'error');
            }
            e.target.value = '';
        }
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
        if (!state.transferredSamples) {
            log('Transfer audio first', 'error');
            return;
        }

        // Retranscribe warning
        const transcriptions = await loadTranscriptions();
        if (state.currentFilename && transcriptions[state.currentFilename]?.text) {
            if (!confirm('This file already has a transcription. Overwrite?')) return;
        }

        elements.transcribeBtn.disabled = true;
        const startTime = Date.now();
        const dots = ['.', '..', '...'];
        let tick = 0;
        const timer = setInterval(() => {
            const elapsed = Math.floor((Date.now() - startTime) / 1000);
            elements.transcribeBtn.textContent = `${elapsed}s${dots[tick++ % 3]}`;
        }, 500);

        await sleep(0);

        try {
            const providers = providerSettingsController.getProviders();
            const result = await transcribe(state.lastWavBlob, providers);
            if (result) {
                displayTranscription(result, state.transferredSamples);
                refreshFileList();
            }
        } catch (error) {
            log(`Error: ${error.message}`, 'error');
        } finally {
            clearInterval(timer);
            elements.transcribeBtn.disabled = false;
            elements.transcribeBtn.textContent = 'Transcribe';
        }
    };
}

async function initApp() {
    initElements();

    if (!navigator.bluetooth) {
        document.getElementById('ble-warning').classList.remove('hidden');
    }

    const providerSettingsController = createProviderSettingsController();
    await providerSettingsController.init();

    bindStaticEvents(providerSettingsController);

    const preview = initPreviewController();
    setPreviewCallbacks(preview.syncPlay, preview.syncPause, preview.syncSeek, preview.reset, preview.updateWordHighlight);
    setWordSeekCallback(tp7SeekTo);

    initTp7SeekController(tp7SeekTo);
    initFileBrowser();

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
