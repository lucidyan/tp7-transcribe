// USB MIDI transport. The input and output have independent Web MIDI identifiers.
import { SYSEX, TE_CMD } from './lib/constants.js';
import { greeting, nextRid, wrapMidiMessage } from './lib/midi.js';
import { startSession, requestReply, handleIncoming, applyConnectedUI, onDisconnected, disconnect } from './ble.js';
import { elements, log } from './ui.js';
import { state } from './state.js';

const inputSelect = document.getElementById('usb-input');
const outputSelect = document.getElementById('usb-output');
const picker = document.getElementById('usb-port-picker');
let access;
let attempt = 0;
let connecting = false;

const transport = document.getElementById('transport-select');
const tabs = document.querySelectorAll('.conn-tab[data-transport]');
for (const tab of tabs) {
    tab.onclick = () => {
        transport.value = tab.dataset.transport;
        transport.dispatchEvent(new Event('change'));
    };
}

function updatePicker() {
    // The tabs mirror the select, which the rest of the app reads and disables.
    for (const tab of tabs) {
        tab.classList.toggle('active', tab.dataset.transport === transport.value);
        tab.disabled = transport.disabled || transport.querySelector(`[value="${tab.dataset.transport}"]`).disabled;
    }
    picker.classList.toggle('hidden', elements.transportSelect.value !== 'usb' ||
        (inputSelect.options.length <= 1 && outputSelect.options.length <= 1));
    inputSelect.disabled = outputSelect.disabled = connecting || !!state.characteristic;
}

transport.addEventListener('change', updatePicker);
window.addEventListener('load', updatePicker);
document.addEventListener('tp7-controls', updatePicker);

function fillSelector(select, ports) {
    const available = [...ports.values()].filter(port =>
        port.state !== 'disconnected' && /tp-?7/i.test(port.name || ''));
    const previous = select.value;
    const options = available.map(port => {
        const duplicate = available.some(other => other !== port && other.name === port.name);
        return new Option(duplicate ? port.name + ' (' + port.id + ')' : port.name, port.id);
    });
    if (available.length > 1) options.unshift(new Option('Choose a port', ''));
    select.replaceChildren(...options);
    if (available.some(port => port.id === previous)) select.value = previous;
}

function refreshPorts() {
    fillSelector(inputSelect, access.inputs);
    fillSelector(outputSelect, access.outputs);
    updatePicker();
}

function setConnecting(value) {
    connecting = value;
    elements.transportSelect.disabled = value;
    elements.connectBtn.disabled = value;
    elements.connectBtn.classList.toggle('hidden', value);
    updatePicker();
}

function releasePair() {
    const { usbInput, usbOutput } = state;
    if (usbInput) usbInput.onmidimessage = null;
    state.usbInput = state.usbOutput = state.characteristic = state.transport = null;
    for (const port of [usbInput, usbOutput]) {
        port?.close?.()?.catch?.(() => {});
    }
    onDisconnected();
}

function onPortChange(event) {
    const port = event.port;
    if (port.state === 'disconnected' && (port === state.usbInput || port === state.usbOutput)) {
        ++attempt;
        connecting = false;
        log('USB MIDI device disconnected', 'error');
        releasePair();
    }
    refreshPorts();
}

export async function connectUsb() {
    if (!navigator.requestMIDIAccess) {
        log('Web MIDI not supported in this browser.', 'error');
        return;
    }
    if (connecting || state.characteristic) return;
    const token = ++attempt;
    setConnecting(true);
    let input, output;
    let pairVerified = false;
    try {
        if (!access) {
            log('Requesting MIDI access...');
            try {
                access = await navigator.requestMIDIAccess({ sysex: true });
            } catch (err) {
                throw new Error('USB MIDI access denied or SysEx unavailable: ' + err.message);
            }
            access.onstatechange = onPortChange;
        }
        refreshPorts();
        if (!inputSelect.options.length || !outputSelect.options.length) {
            throw new Error('No TP-7 MIDI port found for input or output.');
        }
        input = access.inputs.get(inputSelect.value);
        output = access.outputs.get(outputSelect.value);
        if (!input || !output) {
            log('Choose the USB input and output for the same TP-7, then click Connect.');
            return;
        }

        state.transport = 'usb';
        state.usbInput = input;
        state.usbOutput = state.characteristic = output;
        const ownsPair = () => token === attempt && input === state.usbInput && output === state.usbOutput;
        input.onmidimessage = ({ data }) => {
            if (!ownsPair() || data[0] !== SYSEX.START) return;
            if (!pairVerified && data[8] !== TE_CMD.GREETING) return;
            handleIncoming(wrapMidiMessage(data));
        };

        log('Sending greeting...');
        await requestReply(greeting(nextRid()), 'GREETING',
            event => event.type === 'greeting' && event.info.product === 'TP-7');
        if (!ownsPair()) return;
        pairVerified = true;
        log('Starting session...');
        await startSession();
        if (!ownsPair()) return;
        applyConnectedUI(outputSelect.selectedOptions[0].text, 'USB MIDI');
        setTimeout(() => {
            if (ownsPair() && !state.pathBytes) log('No file detected. Select a recording on TP-7.', 'error');
        }, 2000);
    } catch (err) {
        if (token !== attempt || (output && state.usbOutput !== output)) return;
        log('Error: ' + (err?.message || String(err)), 'error');
        if (state.usbOutput) {
            // Only a proven pair might have entered APP mode and need STOP_SESSION.
            if (pairVerified) disconnect();
            else releasePair();
        }
    } finally {
        if (token === attempt) {
            connecting = false;
            if (!state.characteristic) setConnecting(false);
            else updatePicker();
        }
    }
}
