# TP-7 MIDI SysEx Protocol Specification

Complete protocol documentation for communicating with the Teenage Engineering TP-7 via BLE MIDI.

**STATUS:** Working

---

## Connection

### BLE Services

| Service | UUID | Purpose |
|---------|------|---------|
| **TE Custom Service** | `CC12911C-CE96-4100-9DB2-35B1B534D5CF` | TE protocol |
| Standard BLE MIDI | `03B80E5A-EDE8-4B33-A751-6CE34EC4C700` | MIDI |

### TE Custom Characteristic

| UUID | Properties |
|------|------------|
| `36A339C2-991A-486A-ACFE-C840B39AE499` | write-no-resp, notify |

### APP Mode

Subscribe **ONLY** to TE Custom Characteristic. Device screen shows "APP" when ready.

---

## Message Format

### SysEx Structure

```
F0 00 20 76 19 40 60 [req_lo] [cmd] [req_hi] [args...] F7
│  └──────┘ │  │  │     │      │       │
│   TE MFR  │  │  │     │      │       └─ Request ID high (7-bit)
│           │  │  │     │      └─ Command byte
│           │  │  │     └─ Request ID low (7-bit)
│           │  │  └─ Magic (always 0x60)
│           │  └─ TopLevel (0x40)
│           └─ Device ID (TP-7 = 0x19)
└─ SysEx Start
```

### Protocol Constants

| Constant | Value |
|----------|-------|
| TE Manufacturer ID | 00 20 76 |
| TP-7 Device ID | 0x19 |
| TopLevel | 0x40 |
| Magic Byte | 0x60 |
| Response Magic | 0x20 |

### Message Type Prefix

All writes to TE Custom require a 1-byte prefix:

| Type | Value |
|------|-------|
| MIDI | 0x01 |
| DATA_FIRST | 0x02 |
| DATA_CONT | 0x03 |

### BLE MIDI Framing

SysEx must be wrapped with BLE MIDI timestamps:

```
[0x01] [ts_high] [ts_low] [sysex without F7...] [ts_mid] [0xF7]
```

| Field | Format |
|-------|--------|
| ts_high | ((ts >> 7) & 0x3F) \| 0x80 |
| ts_low | (ts & 0x7F) \| 0x80 |
| ts_mid | (ts & 0x7E) \| 0x80 |

ts = Date.now() & 0x1FFF (13-bit timestamp)

---

## MIDI 7-bit Encoding

SysEx data bytes must be < 0x80. Two encoding formats are used:

### Format 1: Group Packing (TRACK_EVENT)

Every 8 bytes: `[MSB] [d0] [d1] [d2] [d3] [d4] [d5] [d6]`

| MSB bit | Applies to |
|---------|------------|
| 0 | d0 |
| 1 | d1 |
| 2 | d2 |
| 3 | d3 |
| 4 | d4 |
| 5 | d5 |
| 6 | d6 |

### Format 2: Inline MSB (POSITION_EVENT, SET_POSITION)

Product-specific commands: `7F [MSB] [CMD] [d0] [d1] [d2] [d3]`

| MSB bit | Applies to |
|---------|------------|
| 1 (0x02) | d0 |
| 2 (0x04) | d1 |
| 3 (0x08) | d2 |
| 4 (0x10) | d3 |

**Note:** Bits start at 1, not 0!

---

## Commands

### Base Commands

| Command | Hex |
|---------|-----|
| GREETING | 0x01 |

### TP-7 Commands (prefix with 0x7F)

| Command | Hex |
|---------|-----|
| START_SESSION | 0x40 |
| STOP_SESSION | 0x41 |
| SESSION_ACTIVE | 0x42 |
| ENTER_FILE_TRANSFER | 0x43 |
| QUIT_FILE_TRANSFER | 0x44 |
| FILE_TRANSFER_ACTIVE | 0x45 |
| REQUEST_AUDIO | 0x46 |
| AUDIO_DATA | 0x47 |
| ABORT_AUDIO | 0x48 |
| AUDIO_COMPLETE | 0x49 |
| LOAD_FILE | 0x4A |
| TRACK_EVENT | 0x4B |
| SET_POSITION | 0x4C |
| POSITION_EVENT | 0x4D |
| PLAYBACK_STATE | 0x4E |
| RECORDING_STATE | 0x4F |
| START_PLAYBACK | 0x50 |
| STOP_PLAYBACK | 0x51 |
| MUTE_TRACKS | 0x52 |
| SET_PLAYBACK_MAP | 0x53 |
| START_MAP_PLAYBACK | 0x54 |
| DISABLE_MAP_PLAYBACK | 0x55 |

---

## TRACK_EVENT (0x4B)

Contains file metadata. Requires MIDI 7-bit unpacking.

### Unpacked Structure

| Offset | Size | Type | Field |
|--------|------|------|-------|
| 0 | 1 | uint8 | Command (0x4B) |
| 1 | 4 | LE32 | sampleRate (Hz) |
| 5 | 4 | LE32 | numFrames |
| 9 | 1 | uint8 | numTracks |
| 10 | 1 | uint8 | dateYear - 1980 |
| 11 | 1 | uint8 | dateMonth |
| 12 | 1 | uint8 | dateDay |
| 13 | 1 | uint8 | timeHour |
| 14 | 1 | uint8 | timeMinute |
| 15 | 1 | uint8 | timeSecond |
| 16+ | var | string | folder (null-terminated) |
| ... | var | string | filename (null-terminated) |

**Duration = numFrames / sampleRate**

### Sample Rates

| sampleRate Value | Meaning |
|------------------|---------|
| 48000 | 48 kHz |
| 96000 | 96 kHz |

---

## POSITION_EVENT (0x4D)

Playback position update. Uses Format 2 (inline MSB).

### Wire Format

`7F [MSB] 4D [b0] [b1] [b2] [b3]`

### Decoded Structure

| Offset | Size | Type | Field |
|--------|------|------|-------|
| 0 | 4 | LE32 | Position (milliseconds) |

**Seconds = position / 1000**

**Note:** MSB encoding required for positions 32-65 seconds (byte[1] >= 128).

---

## SET_POSITION (0x4C)

Set playback position. Uses Format 2 (inline MSB).

### Wire Format

`7F [MSB] 4C [b0] [b1] [b2] [b3]`

### Arguments

| Offset | Size | Type | Field |
|--------|------|------|-------|
| 0 | 4 | LE32 | Position (milliseconds) |

---

## PLAYBACK_STATE (0x4E)

Playback status event.

### Payload

| Offset | Size | Type | Field |
|--------|------|------|-------|
| 0 | 1 | uint8 | state (0=stopped, 1=playing) |

---

## SESSION_ACTIVE (0x42)

Session status response.

### Payload

| Offset | Size | Type | Field |
|--------|------|------|-------|
| 0 | 1 | uint8 | state (0=inactive, 1=active) |

---

## RECORDING_STATE (0x4F)

Recording status event.

### Payload

| Offset | Size | Type | Field |
|--------|------|------|-------|
| 0 | 1 | uint8 | state (0=not recording, 1=recording) |

---

## Audio Transfer Protocol

### Sequence

1. START_SESSION (0x40)
2. ENTER_FILE_TRANSFER (0x43) with file path
3. REQUEST_AUDIO (0x46) with track/sample range
4. Receive DATA_FIRST/DATA_CONT packets
5. QUIT_FILE_TRANSFER (0x44)
6. STOP_SESSION (0x41)

### Path Encoding

Paths use null-byte (0x00) separators. Extract from TRACK_EVENT response.

### REQUEST_AUDIO Arguments

| Offset | Size | Field |
|--------|------|-------|
| 0 | 1 | track (0x00-0x05) |
| 1 | 4 | start_sample (LE32) |
| 5 | 4 | end_sample (LE32, 0x7F7F7F7F = all) |

### Audio Data Packets

| Prefix | Content |
|--------|---------|
| 0x02 | DATA_FIRST: first packet |
| 0x03 | DATA_CONT: continuation |

### Audio Format

- Codec: IMA/DVI ADPCM (4-bit)
- Sample Rate: 48000 Hz
- Channels: Mono per track
- Compression: ~4:1

### ADPCM Decoding

Standard IMA/DVI ADPCM with:
- 4-bit nibbles (low nibble first)
- 89-entry step table
- 16-entry index table: [-1,-1,-1,-1,2,4,6,8,-1,-1,-1,-1,2,4,6,8]

Initial state: predictor=0, index=0

---

## GREETING (0x01)

Device ping/keepalive. NOT wrapped in 0x7F.

### Command Format

```
F0 00 20 76 19 40 60 [req_lo] 01 [req_hi] F7
```

### Response

Semicolon-delimited key:value pairs:

| Key | Example |
|-----|---------|
| mode | normal |
| product | TP-7 |
| sw_version | 1.1.11 |
| os_version | 1.1.11 |
| serial | XXXXXXXX |
| sku | TE025AS001 |
| base_sku | TE025AS001 |

---

## Tested Configuration

- **Firmware:** 1.1.11
