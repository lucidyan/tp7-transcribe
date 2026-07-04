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

const STORAGE = {
    selectedProvider: 'provider',
    endpointSuffix: '_endpoint',
    keyHeaderSuffix: '_keyHeader',
    paramsSuffix: '_params',
    legacyApiKeySuffix: '_api_key',
    encryptedApiKeySuffix: '_api_key_enc'
};

const DEFAULT_PROVIDER_ID = Object.keys(BUILTIN_PROVIDERS)[0] || 'elevenlabs';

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

        if (config.info) {
            elements.providerInfoEl.textContent = config.info;
            elements.providerInfoRow.style.display = 'block';
        } else {
            elements.providerInfoRow.style.display = 'none';
        }

        elements.endpointInput.value = localStorage.getItem(getProviderStorageKey(providerId, STORAGE.endpointSuffix)) || config.endpoint;
        elements.keyHeaderInput.value = localStorage.getItem(getProviderStorageKey(providerId, STORAGE.keyHeaderSuffix)) || config.keyHeader;

        const apiKey = await loadApiKey(providerId);
        elements.apiKeyInput.value = apiKey ? '••••••••' : '';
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
        btn.style.cssText = 'margin-left:0.5em;font-size:0.85em;';
        btn.addEventListener('click', async () => {
            await saveApiKey(elements.providerSelect.value, '');
            elements.apiKeyInput.value = '';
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

        elements.apiKeyInput.addEventListener('focus', () => {
            if (elements.apiKeyInput.dataset.hasKey === 'true') {
                elements.apiKeyInput.value = '';
                elements.apiKeyInput.placeholder = 'Paste new key (leave empty to keep current)';
            }
        });

        elements.apiKeyInput.addEventListener('blur', () => {
            elements.apiKeyInput.placeholder = '';
            const value = elements.apiKeyInput.value.trim();
            if (!value && elements.apiKeyInput.dataset.hasKey === 'true') {
                elements.apiKeyInput.value = '••••••••';
            }
        });

        elements.apiKeyInput.addEventListener('change', async () => {
            const value = elements.apiKeyInput.value.trim();
            if (!value || value === '••••••••') return;
            if (value.includes('•')) {
                elements.apiKeyInput.value = '••••••••';
                return;
            }

            await saveApiKey(elements.providerSelect.value, value);
            elements.apiKeyInput.value = '••••••••';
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
        if (savedProvider && providers[savedProvider]) {
            elements.providerSelect.value = savedProvider;
        }

        await loadProviderSettings();
    }

    return {
        init,
        getProviders
    };
}
