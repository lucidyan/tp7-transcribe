// TP-7 Transcriber - Main Entry Point
// ====================================

// Build timestamp for debug (injected by serve.py for local dev)
// __BUILD_TIME_INJECT__

import { elements, initElements, log, sleep } from './ui.js';
import { state } from './state.js';
import { connect, disconnect, tp7Play, tp7Pause, tp7Stop, tp7SeekTo, setPreviewCallbacks } from './ble.js';
import { transcribe, displayTranscription, copyTranscription, downloadWav, setWordSeekCallback } from './transcribe.js';
import { runTransfer } from './transfer.js';
import { createProviderSettingsController } from './provider-settings.js';
import { initPreviewController } from './preview-controller.js';
import { initTp7SeekController } from './tp7-seek-controller.js';

function bindStaticEvents(providerSettingsController) {
    elements.settingsToggle.addEventListener('click', () => {
        elements.settingsBlock.classList.toggle('collapsed');
    });

    elements.connectBtn.addEventListener('click', connect);
    elements.disconnectBtn.addEventListener('click', disconnect);
    elements.transferBtn.addEventListener('click', runTransfer);
    elements.transcribeBtn.addEventListener('click', createTranscribeHandler(providerSettingsController));
    elements.copyBtn.addEventListener('click', copyTranscription);
    elements.downloadBtn.addEventListener('click', downloadWav);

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
}

function createTranscribeHandler(providerSettingsController) {
    return async function runTranscribe() {
        if (!state.transferredSamples) {
            log('Transfer audio first', 'error');
            return;
        }

        elements.transcribeBtn.disabled = true;
        elements.transcribeBtn.textContent = 'Transcribing...';

        await sleep(0);

        try {
            const providers = providerSettingsController.getProviders();
            const result = await transcribe(state.lastWavBlob, providers);
            if (result) {
                displayTranscription(result, state.transferredSamples);
            }
        } catch (error) {
            log(`Error: ${error.message}`, 'error');
        } finally {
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

    log('Ready. Connect to TP-7 to begin.');
}

initApp().catch((error) => {
    console.error(error);
    log(`Initialization failed: ${error.message}`, 'error');
});
