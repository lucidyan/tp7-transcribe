// TP-7 Protocol Constants
// =======================

/** BLE Service UUID for TP-7 */
export const TE_CUSTOM_SERVICE = 'cc12911c-ce96-4100-9db2-35b1b534d5cf';

/** BLE Characteristic UUID for TP-7 */
export const TE_CHARACTERISTIC = '36a339c2-991a-486a-acfe-c840b39ae499';

/**
 * Teenage Engineering Protocol Commands (top-level)
 * These are NOT wrapped in product-specific (0x7F)
 * @readonly
 * @enum {number}
 */
export const TE_CMD = {
    /** Device greeting/ping - used as keepalive */
    GREETING: 0x01,
    /** Product-specific command wrapper */
    PRODUCT_SPECIFIC: 0x7F
};

/**
 * TP-7 Product-Specific Commands (wrapped in 0x7F)
 * @readonly
 * @enum {number}
 */
export const CMD = {
    // Session management
    START_SESSION: 0x40,
    STOP_SESSION: 0x41,
    /** Incoming: session active status */
    SESSION_ACTIVE: 0x42,

    // File transfer
    ENTER_FILE_TRANSFER: 0x43,
    QUIT_FILE_TRANSFER: 0x44,
    /** Incoming: file transfer active status */
    FILE_TRANSFER_ACTIVE: 0x45,

    // Audio transfer
    REQUEST_AUDIO: 0x46,
    /** Incoming: audio data packet */
    AUDIO_DATA: 0x47,
    /** Abort current audio transfer */
    ABORT_AUDIO: 0x48,
    /** Incoming: audio transfer complete */
    AUDIO_COMPLETE: 0x49,

    // File/track operations
    /** Load file into player */
    LOAD_FILE: 0x4A,
    /** Incoming: track info event */
    TRACK_EVENT: 0x4B,
    SET_POSITION: 0x4C,
    /** Incoming: position update */
    POSITION_EVENT: 0x4D,
    /** Incoming: playback state (0=stopped, 1=playing) */
    PLAYBACK_STATE: 0x4E,
    /** Incoming: recording state */
    RECORDING_STATE: 0x4F,

    // Playback control
    START_PLAYBACK: 0x50,
    STOP_PLAYBACK: 0x51,
    /** Mute specific tracks */
    MUTE_TRACKS: 0x52,

    // Map playback (multi-track arrangement?)
    SET_PLAYBACK_MAP: 0x53,
    START_MAP_PLAYBACK: 0x54,
    DISABLE_MAP_PLAYBACK: 0x55
};

/**
 * BLE MIDI Packet Types
 * @readonly
 * @enum {number}
 */
export const PKT = {
    MIDI: 0x01,
    DATA_FIRST: 0x02,
    DATA_CONT: 0x03,
    /** The OS tags the final piece of a block separately */
    DATA_LAST: 0x04
};

/**
 * SysEx Framing Constants
 * @readonly
 * @enum {number}
 */
export const SYSEX = {
    START: 0xF0,
    END: 0xF7,
    MFG_1: 0x00,
    MFG_2: 0x20,
    MFG_3: 0x76,
    DEVICE: 0x19,
    PROTO_1: 0x40,
    PROTO_2: 0x60,
    MAX_7BIT: 0x7F,
    /** Offset from F0 to command type byte: F0 MFG(3) DEV PROTO(2) RID = 8 */
    CMD_OFFSET: 8,
    /** Minimum valid TE SysEx message: header(8) + cmd(1) + F7(1) */
    MIN_MSG_SIZE: 10,
    /** Offset from F0 to device info payload in GREETING response */
    GREETING_DATA_OFFSET: 11,
    /** Fixed header size before args in product-specific cmd: F0 MFG(3) DEV PROTO(2) RID 0x7F MSB CMD = 11 */
    CMD_HEADER_SIZE: 11
};

/**
 * MIDI Bit Masks
 * @readonly
 * @enum {number}
 */
export const MIDI = {
    /** Bit 7 set - indicates status/timestamp byte */
    HIGH_BIT: 0x80,
    /** 7-bit data mask */
    DATA_MASK: 0x7F,
    /** Full byte mask */
    BYTE_MASK: 0xFF,
    /** Data bytes per 7-bit encoding group (1 MSB + 7 data = 8 bytes) */
    GROUP_SIZE: 7
};

/**
 * BLE MIDI Packet Layout
 * @readonly
 * @enum {number}
 */
export const BLE_MIDI = {
    /** Bytes before SysEx data: pktType(1) + timestamp(2) */
    HEADER_SIZE: 3,
    /** Minimum trailing bytes for command scanning: timestamp(1) + F7(1) */
    MIN_CMD_TAIL: 2,
    /** Minimum index for product-specific command: HEADER(3) + 0x7F wrapper(2) */
    MIN_PRODUCT_CMD_IDX: 5
};

/**
 * BLE MIDI Timestamp Masks
 * @readonly
 * @enum {number}
 */
export const BLE_TS = {
    /** 13-bit timestamp mask */
    MASK_13BIT: 0x1FFF,
    /** High 6 bits */
    MASK_6BIT: 0x3F,
    /** Low 7 bits (even) */
    MASK_7BIT_EVEN: 0x7E
};

/**
 * ADPCM Codec Parameters
 * @readonly
 * @enum {number}
 */
export const ADPCM = {
    /** 16kHz mono sample rate */
    SAMPLE_RATE: 16000,
    /** Bytes per second of encoded ADPCM: 16kHz * 4-bit / 8 */
    BYTES_PER_SEC: 8000
};

/**
 * TRACK_EVENT Payload Layout (unpacked byte offsets)
 * [0]=CMD [1-4]=sampleRate [5-8]=numFrames [9]=numTracks [10-15]=date
 * @readonly
 * @enum {number}
 */
export const TRACK_EVT = {
    /** Minimum payload size for valid metadata */
    MIN_SIZE: 16,
    /** uint32 LE: sample rate */
    SAMPLE_RATE: 1,
    /** uint32 LE: total frames */
    NUM_FRAMES: 5,
    /** Number of tracks in recording */
    NUM_TRACKS: 9,
    /** FAT date/time fields: Y M D h m s (6 bytes) */
    DATE: 10,
    /** FAT filesystem year offset */
    FAT_YEAR_OFFSET: 1980
};

/** ADPCM index adjustment table */
export const INDEX_TABLE = [-1, -1, -1, -1, 2, 4, 6, 8, -1, -1, -1, -1, 2, 4, 6, 8];

/** ADPCM step size table */
export const STEP_TABLE = [7,8,9,10,11,12,13,14,16,17,19,21,23,25,28,31,34,37,41,45,50,55,60,66,73,80,88,97,107,118,130,143,157,173,190,209,230,253,279,307,337,371,408,449,494,544,598,658,724,796,876,963,1060,1166,1282,1411,1552,1707,1878,2066,2272,2499,2749,3024,3327,3660,4026,4428,4871,5358,5894,6484,7132,7845,8630,9493,10442,11487,12635,13899,15289,16818,18500,20350,22385,24623,27086,29794,32767];
