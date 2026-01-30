// TP-7 Protocol Constants
// =======================

// BLE UUIDs
export const TE_CUSTOM_SERVICE = 'cc12911c-ce96-4100-9db2-35b1b534d5cf';
export const TE_CHARACTERISTIC = '36a339c2-991a-486a-acfe-c840b39ae499';

// TP-7 Protocol Commands
export const CMD = {
    START_SESSION: 0x40,
    STOP_SESSION: 0x41,
    ENTER_FILE_TRANSFER: 0x43,
    QUIT_FILE_TRANSFER: 0x44,
    REQUEST_AUDIO: 0x46,
    TRACK_EVENT: 0x4B,
    SET_POSITION: 0x4C,
    POSITION_EVENT: 0x4D,
    PLAYBACK_STATE: 0x4E,
    START_PLAYBACK: 0x50,
    STOP_PLAYBACK: 0x51
};

// BLE MIDI Packet Types
export const PKT = {
    MIDI: 0x01,
    DATA_FIRST: 0x02,
    DATA_CONT: 0x03
};

// SysEx Framing
export const SYSEX = {
    START: 0xF0,
    END: 0xF7,
    // Teenage Engineering Manufacturer ID
    MFG_1: 0x00,
    MFG_2: 0x20,
    MFG_3: 0x76,
    // TP-7 Device
    DEVICE: 0x19,
    PROTO_1: 0x40,
    PROTO_2: 0x60,
    MAX_7BIT: 0x7F
};

// MIDI bit masks
export const MIDI = {
    HIGH_BIT: 0x80,
    DATA_MASK: 0x7F,
    BYTE_MASK: 0xFF
};

// BLE MIDI timestamp masks
export const BLE_TS = {
    MASK_13BIT: 0x1FFF,
    MASK_6BIT: 0x3F,
    MASK_7BIT_EVEN: 0x7E
};

// ADPCM decoding tables
export const INDEX_TABLE = [-1, -1, -1, -1, 2, 4, 6, 8, -1, -1, -1, -1, 2, 4, 6, 8];
export const STEP_TABLE = [7,8,9,10,11,12,13,14,16,17,19,21,23,25,28,31,34,37,41,45,50,55,60,66,73,80,88,97,107,118,130,143,157,173,190,209,230,253,279,307,337,371,408,449,494,544,598,658,724,796,876,963,1060,1166,1282,1411,1552,1707,1878,2066,2272,2499,2749,3024,3327,3660,4026,4428,4871,5358,5894,6484,7132,7845,8630,9493,10442,11487,12635,13899,15289,16818,18500,20350,22385,24623,27086,29794,32767];
