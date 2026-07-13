// USB MIDI transport (Web MIDI API)
// =================================
// Talks the same TE SysEx protocol as ble.js, but over a wired USB-MIDI port.
// Sends raw SysEx (no BLE-MIDI framing) and reshapes incoming SysEx via
// wrapMidiMessage() so the shared parsePacket()/handleIncoming() pipeline works
// unchanged. Audio transfer arrives as AUDIO_DATA SysEx and uses the shared
// transfer/decode pipeline.

import { CMD, SYSEX } from './lib/constants.js';
import { cmd, greeting, nextRid, wrapMidiMessage } from './lib/midi.js';
import { sendSysex, handleIncoming, applyConnectedUI, onDisconnected } from './ble.js';
import { elements, log, sleep } from './ui.js';
import { state } from './state.js';

const DELAY_AFTER_GREETING_MS = 150;
const DELAY_SESSION_INIT_MS = 2000;
const PORT_NAME_MATCH = /tp-?7/i;

/** Find the first MIDI port whose name looks like a TP-7. */
function findTp7Port(ports) {
    for (const port of ports.values()) {
        if (PORT_NAME_MATCH.test(port.name || '')) return port;
    }
    return null;
}

function portNames(ports) {
    return [...ports.values()].map(p => p.name).join(', ') || '(none)';
}

function setConnectButtonAvailable(available) {
    elements.connectBtn.disabled = !available;
    elements.connectBtn.classList.toggle('hidden', !available);
}

function clearUsbState() {
    if (state.usbInput) state.usbInput.onmidimessage = null;
    state.transport = null;
    state.usbInput = null;
    state.usbOutput = null;
    state.characteristic = null;
}

/**
 * Connect to a USB-connected TP-7 via the Web MIDI API.
 * Wired to the Connect button when the transport selector is set to "USB MIDI".
 */
export async function connectUsb() {
    if (!navigator.requestMIDIAccess) {
        log('Web MIDI not supported in this browser. Use Chrome/Edge.', 'error');
        return;
    }
    setConnectButtonAvailable(false);
    try {
        log('Requesting MIDI access...');
        let access;
        try {
            access = await navigator.requestMIDIAccess({ sysex: true });
        } catch (err) {
            throw new Error(`USB MIDI access denied or SysEx unavailable: ${err?.message || String(err)}`);
        }

        const input = findTp7Port(access.inputs);
        const output = findTp7Port(access.outputs);
        if (!input || !output) {
            log(`No TP-7 MIDI port found. Inputs: ${portNames(access.inputs)} | Outputs: ${portNames(access.outputs)}`, 'error');
            setConnectButtonAvailable(true);
            return;
        }

        state.transport = 'usb';
        state.usbInput = input;
        state.usbOutput = output;
        // Truthy "connected" sentinel used app-wide; USB sends route via sendSysex,
        // so no GATT methods are ever called on it.
        state.characteristic = output;

        input.onmidimessage = (event) => {
            if (event.data[0] !== SYSEX.START) return;  // ignore clock/active-sensing/etc.
            handleIncoming(wrapMidiMessage(event.data));
        };

        access.onstatechange = (event) => {
            const port = event.port;
            if (port.state === 'disconnected' && (port === state.usbInput || port === state.usbOutput)) {
                log('USB MIDI device disconnected', 'error');
                clearUsbState();
                onDisconnected();
            }
        };

        // Same handshake as the BLE path: greeting ping, then start the session.
        log('Sending greeting...');
        await sendSysex(greeting(nextRid()), 'GREETING');
        await sleep(DELAY_AFTER_GREETING_MS);

        log('Starting session...');
        await sendSysex(cmd(CMD.START_SESSION, nextRid()), 'START_SESSION');

        // Handshake succeeded — only now show the connected UI
        applyConnectedUI(output.name || 'TP-7', 'USB MIDI');

        await sleep(DELAY_SESSION_INIT_MS);

        if (!state.pathBytes) {
            log('No file detected. Select a recording on TP-7.', 'error');
        }
    } catch (err) {
        console.error('USB MIDI connect error:', err);
        log(`Error: ${err?.message || String(err)}`, 'error');
        clearUsbState();
        setConnectButtonAvailable(true);
    }
}
