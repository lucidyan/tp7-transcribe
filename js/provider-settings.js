// Provider Settings UI Controller
// =============================

import { elements, log } from './ui.js';
import {
    BUILTIN_PROVIDERS,
    loadProviders,
    saveCustomProviders,
    loadApiKey,
    saveApiKey
} from './providers.js';
import { parseAllowedEndpoint } from './transcribe.js';

const STORAGE = {
    selectedProvider: 'provider',
    endpointSuffix: '_endpoint',
    keyHeaderSuffix: '_keyHeader',
    paramsSuffix: '_params',
    legacyApiKeySuffix: '_api_key',
    encryptedApiKeySuffix: '_api_key_enc'
};

// Used only until the user picks a provider: a saved choice always wins.
const DEFAULT_PROVIDER_ID = 'browser-whisper';

const modalFields = {
    id: 'newProviderId',
    name: 'newProviderName',
    info: 'newProviderInfo',
    endpoint: 'newProviderEndpoint',
    keyHeader: 'newProviderKeyHeader',
    params: 'newProviderParams',
    cancel: 'cancelAddProvider',
    confirm: 'confirmAddProvider'
};

function getProviderStorageKey(providerId, suffix) {
    return `${providerId}${suffix}`;
}

function getModalField(fieldId) {
    return document.getElementById(fieldId);
}

export function createProviderSettingsController() {
    let providers = loadProviders();

    function getProviders() {
        return providers;
    }

    function renderProviderSelect() {
        const current = elements.providerSelect.value;
        elements.providerSelect.innerHTML = '';

        for (const [id, config] of Object.entries(providers)) {
            const option = document.createElement('option');
            option.value = id;
            option.textContent = config.name;
            elements.providerSelect.appendChild(option);
        }

        if (providers[current]) {
            elements.providerSelect.value = current;
        }
    }

    async function loadProviderSettings() {
        const providerId = elements.providerSelect.value;
        const config = providers[providerId];
        if (!config) return;
        // Visible with the block collapsed: which model the next Transcribe will use.
        document.getElementById('settings-current').textContent = config.name;

        if (config.info) {
            elements.providerInfoEl.textContent = config.info;
            elements.providerInfoRow.style.display = 'block';
        } else {
            elements.providerInfoRow.style.display = 'none';
        }

        elements.endpointInput.value = localStorage.getItem(getProviderStorageKey(providerId, STORAGE.endpointSuffix)) || config.endpoint;
        elements.keyHeaderInput.value = localStorage.getItem(getProviderStorageKey(providerId, STORAGE.keyHeaderSuffix)) || config.keyHeader;

        const apiKey = await loadApiKey(providerId);
        // Bullets live only in the placeholder, never in value — a value-masked
        // field breaks paste on mobile (focus-clear + blur-restore race).
        elements.apiKeyInput.value = '';
        elements.apiKeyInput.placeholder = apiKey ? '•••••••• saved — paste to replace' : 'your-api-key...';
        elements.apiKeyInput.dataset.hasKey = apiKey ? 'true' : 'false';
        removeClearKeyBtn();
        if (apiKey) addClearKeyBtn();

        elements.paramsJson.value = localStorage.getItem(getProviderStorageKey(providerId, STORAGE.paramsSuffix))
            || JSON.stringify(config.defaultParams, null, 2);

        elements.deleteProviderBtn.style.display = BUILTIN_PROVIDERS[providerId] ? 'none' : 'inline-block';
    }

    function saveProviderSettings() {
        const providerId = elements.providerSelect.value;

        localStorage.setItem(getProviderStorageKey(providerId, STORAGE.endpointSuffix), elements.endpointInput.value);
        localStorage.setItem(getProviderStorageKey(providerId, STORAGE.keyHeaderSuffix), elements.keyHeaderInput.value);
        localStorage.setItem(getProviderStorageKey(providerId, STORAGE.paramsSuffix), elements.paramsJson.value);
    }

    function resetProviderParams(event) {
        event.preventDefault();

        const providerId = elements.providerSelect.value;
        const config = BUILTIN_PROVIDERS[providerId] || providers[providerId];

        if (!config) return;

        elements.paramsJson.value = JSON.stringify(config.defaultParams, null, 2);
        localStorage.removeItem(getProviderStorageKey(providerId, STORAGE.paramsSuffix));
        log(`Reset: ${config.name}`, 'success');
    }

    function clearAddProviderModal() {
        [modalFields.id, modalFields.name, modalFields.info, modalFields.endpoint].forEach((fieldKey) => {
            getModalField(fieldKey).value = '';
        });

        getModalField(modalFields.keyHeader).value = 'Authorization';
        getModalField(modalFields.params).value = '{}';
    }

    function openAddProviderModal() {
        clearAddProviderModal();
        elements.addProviderModal.classList.add('active');
    }

    function closeAddProviderModal() {
        elements.addProviderModal.classList.remove('active');
    }

    async function addProviderFromModal() {
        const id = getModalField(modalFields.id).value.trim().toLowerCase().replace(/\s+/g, '_');
        const name = getModalField(modalFields.name).value.trim();
        const info = getModalField(modalFields.info).value.trim();
        const endpoint = getModalField(modalFields.endpoint).value.trim();
        const keyHeader = getModalField(modalFields.keyHeader).value.trim();

        let defaultParams;
        try {
            defaultParams = JSON.parse(getModalField(modalFields.params).value);
        } catch {
            log('Invalid JSON', 'error');
            return;
        }

        if (!id || !name || !endpoint) {
            log('Fill required fields', 'error');
            return;
        }

        if (providers[id]) {
            log('ID exists', 'error');
            return;
        }

        providers[id] = {
            name,
            info: info || null,
            endpoint,
            keyHeader: keyHeader || 'Authorization',
            defaultParams
        };

        saveCustomProviders(providers);
        renderProviderSelect();
        elements.providerSelect.value = id;
        localStorage.setItem(STORAGE.selectedProvider, id);
        await loadProviderSettings();
        closeAddProviderModal();
        log(`Added: ${name}`, 'success');
    }

    async function deleteSelectedProvider() {
        const providerId = elements.providerSelect.value;
        const provider = providers[providerId];

        if (!provider) return;

        if (BUILTIN_PROVIDERS[providerId]) {
            log('Cannot delete built-in', 'error');
            return;
        }

        if (!confirm(`Delete "${provider.name}"?`)) return;

        delete providers[providerId];
        saveCustomProviders(providers);

        const keysToDelete = [
            STORAGE.endpointSuffix,
            STORAGE.keyHeaderSuffix,
            STORAGE.paramsSuffix,
            STORAGE.legacyApiKeySuffix,
            STORAGE.encryptedApiKeySuffix
        ];

        keysToDelete.forEach((suffix) => {
            localStorage.removeItem(getProviderStorageKey(providerId, suffix));
        });

        renderProviderSelect();

        const fallbackProvider = providers[DEFAULT_PROVIDER_ID]
            ? DEFAULT_PROVIDER_ID
            : Object.keys(providers)[0] || DEFAULT_PROVIDER_ID;

        elements.providerSelect.value = fallbackProvider;
        localStorage.setItem(STORAGE.selectedProvider, fallbackProvider);
        await loadProviderSettings();
        log(`Deleted: ${provider.name}`, 'success');
    }

    function addClearKeyBtn() {
        if (document.getElementById('clear-api-key-btn')) return;
        const btn = document.createElement('button');
        btn.id = 'clear-api-key-btn';
        btn.type = 'button';
        btn.textContent = 'Clear key';
        btn.className = 'small-btn';
        btn.addEventListener('click', async () => {
            await saveApiKey(elements.providerSelect.value, '');
            elements.apiKeyInput.value = '';
            elements.apiKeyInput.placeholder = 'your-api-key...';
            elements.apiKeyInput.dataset.hasKey = 'false';
            removeClearKeyBtn();
            log('API key cleared', 'success');
        });
        elements.apiKeyInput.parentNode.appendChild(btn);
    }

    function removeClearKeyBtn() {
        const btn = document.getElementById('clear-api-key-btn');
        if (btn) btn.remove();
    }

    function bindEvents() {
        elements.providerSelect.addEventListener('change', async () => {
            localStorage.setItem(STORAGE.selectedProvider, elements.providerSelect.value);
            await loadProviderSettings();
        });

        const testBtn = document.getElementById('testProviderBtn');
        if (testBtn) testBtn.addEventListener('click', async () => {
            if (providers[elements.providerSelect.value]?.adapter) {
                log('No quick test for this provider — run a transcription to check the key', 'error');
                return;
            }
            const endpoint = elements.endpointInput.value.trim();
            if (endpoint.startsWith('browser:')) {
                const adapter = await navigator.gpu?.requestAdapter().catch(() => null);
                log(adapter ? 'WebGPU is available — the model loads on the first transcription'
                    : 'No WebGPU here — the smaller model will run on the processor, slowly', adapter ? 'success' : 'error');
                return;
            }
            // Same HTTPS/localhost policy as the real send in transcribe()
            const endpointUrl = parseAllowedEndpoint(endpoint);
            if (!endpointUrl) return;
            const host = endpointUrl.host;
            const apiKey = await loadApiKey(elements.providerSelect.value);
            const keyHeader = elements.keyHeaderInput.value.trim() || 'Authorization';
            const headers = {};
            if (apiKey) {
                headers[keyHeader] = keyHeader === 'Authorization'
                    ? (apiKey.startsWith('Bearer ') ? apiKey : `Bearer ${apiKey}`)
                    : apiKey;
            }
            log(`Testing ${host}…`);
            try {
                // Empty POST probe: a live inference endpoint answers 400 ("no file"),
                // so we can tell a wrong URL (404) from a healthy one. redirect:'error'
                // matches transcribe() — a redirected 200 must not read as "key accepted".
                const res = await fetch(endpoint, { method: 'POST', headers, body: new FormData(), redirect: 'error' });
                if (res.ok || res.status === 400 || res.status === 422) {
                    log(`Backend ONLINE${apiKey ? ', key accepted' : ''} — ready for audio`, 'success');
                } else if (res.status === 401 || res.status === 403) {
                    log(`Backend online, but the API key was REJECTED (${res.status}) — re-save the key`, 'error');
                } else if (res.status === 404) {
                    log('Server reached, but this path does not exist — check the endpoint URL', 'error');
                } else if (res.status === 405) {
                    log('Server reached, but this path does not accept uploads — check the endpoint URL', 'error');
                } else if (res.status === 502 || res.status === 504) {
                    log(`Proxy is up, backend is DOWN (HTTP ${res.status}) — whisper not running or machine asleep`, 'error');
                } else {
                    log(`Unexpected answer: HTTP ${res.status}`, 'error');
                }
            } catch (err) {
                log(`Endpoint UNREACHABLE: ${err.message} — network, DNS or HTTPS problem`, 'error');
            }
        });

        elements.apiKeyInput.addEventListener('change', async () => {
            const value = elements.apiKeyInput.value.trim();
            if (!value) return;
            if (value.includes('•')) {
                log('Key not saved — clear the field and paste again', 'error');
                return;
            }

            await saveApiKey(elements.providerSelect.value, value);
            elements.apiKeyInput.value = '';
            elements.apiKeyInput.placeholder = '•••••••• saved — paste to replace';
            elements.apiKeyInput.dataset.hasKey = 'true';
            removeClearKeyBtn();
            addClearKeyBtn();
            log('API key saved locally', 'success');
        });

        elements.endpointInput.addEventListener('change', saveProviderSettings);
        elements.keyHeaderInput.addEventListener('change', saveProviderSettings);
        elements.paramsJson.addEventListener('change', saveProviderSettings);

        if (elements.resetParamsBtn) {
            elements.resetParamsBtn.addEventListener('click', resetProviderParams);
        }

        elements.addProviderBtn.addEventListener('click', openAddProviderModal);
        getModalField(modalFields.cancel).addEventListener('click', closeAddProviderModal);
        getModalField(modalFields.confirm).addEventListener('click', addProviderFromModal);
        elements.deleteProviderBtn.addEventListener('click', deleteSelectedProvider);

        elements.addProviderModal.addEventListener('click', (event) => {
            if (event.target === elements.addProviderModal) {
                closeAddProviderModal();
            }
        });
    }

    async function init() {
        bindEvents();
        renderProviderSelect();

        const savedProvider = localStorage.getItem(STORAGE.selectedProvider);
        elements.providerSelect.value = providers[savedProvider] ? savedProvider : DEFAULT_PROVIDER_ID;

        await loadProviderSettings();
    }

    return {
        init,
        getProviders
    };
}
