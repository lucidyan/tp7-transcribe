# TP-7 MIDI SysEx Protocol Specification

Complete protocol documentation for communicating with the Teenage Engineering TP-7 field recorder via Bluetooth Low Energy or USB MIDI SysEx.

**STATUS:** Working
**Firmware:** 1.1.11

---

## Overview

The TP-7 is a portable multi-track recorder (up to 6 stereo tracks at 48kHz, or 3 at 96kHz). It has a companion mobile app for transcribing voice memos. This document describes the SysEx protocol used by that app and by the web app transports.

When a Bluetooth or USB MIDI client starts a session, the device displays "APP" on screen and enters app mode. The protocol allows:

- **Session control** — establish/terminate communication
- **File browsing** — receive info about currently loaded recording
- **Playback control** — play, pause, seek
- **Audio transfer** — download recordings as ADPCM audio for transcription

> **USB MIDI audio:** audio transfer works over USB MIDI — the device streams it as
> `AUDIO_DATA` (0x47) SysEx. Receive with an event-driven callback (Web MIDI
> `onmidimessage`); a slow polling loop drops packets on the high-rate stream and
> yields a truncated or empty result.

---

## Connecting

### BLE Service

Connect to the **TE Custom Service**, not the standard BLE MIDI service:

| Service | UUID |
|---------|------|
| TE Custom Service | `CC12911C-CE96-4100-9DB2-35B1B534D5CF` |

### Characteristic

Subscribe to notifications and write commands to:

| Characteristic | UUID |
|----------------|------|
| TE Custom | `36A339C2-991A-486A-ACFE-C840B39AE499` |

Once subscribed, the TP-7 screen shows "APP" indicating it's ready to communicate.

---

## Message Format

All communication uses MIDI SysEx messages. SysEx is a MIDI standard for sending arbitrary data, but requires all bytes to be under 128 (0x80).

### Basic SysEx Structure

```
F0 00 20 76 19 40 60 [req_lo] [cmd] [req_hi] [args...] F7
```

| Byte(s) | Value | Meaning |
|---------|-------|---------|
| F0 | — | SysEx start marker |
| 00 20 76 | — | Teenage Engineering manufacturer ID |
| 19 | — | TP-7 device ID |
| 40 | — | Protocol identifier |
| 60 | — | Request magic byte |
| req_lo | varies | Request ID low 7 bits |
| cmd | varies | Command byte |
| req_hi | varies | Request ID high 7 bits |
| args | varies | Command arguments |
| F7 | — | SysEx end marker |

The request ID is a 14-bit number split into two 7-bit parts. Use a counter that increments with each request.

### BLE Packet Types

Every BLE write starts with a 1-byte type prefix:

| Prefix | Type | Description |
|--------|------|-------------|
| 0x01 | MIDI | SysEx command or response |
| 0x02 | DATA_FIRST | First packet of audio data |
| 0x03 | DATA_CONT | Continuation of audio data |

### BLE MIDI Framing

MIDI packets (type 0x01) require BLE MIDI timestamp wrapping:

```
[0x01] [ts_high] [ts_low] [sysex without F7...] [ts_mid] [0xF7]
```

Where `ts` is a 13-bit timestamp (e.g., `Date.now() & 0x1FFF`):
- ts_high = `((ts >> 7) & 0x3F) | 0x80`
- ts_low = `(ts & 0x7F) | 0x80`
- ts_mid = `(ts & 0x7E) | 0x80`

---

## MIDI 7-bit Encoding

SysEx cannot contain bytes ≥ 128. When data includes such bytes, the high bits are packed separately.

### Format 1: Group Packing

Used for TRACK_EVENT metadata. Every 7 data bytes are preceded by an MSB byte:

```
[MSB] [d0] [d1] [d2] [d3] [d4] [d5] [d6]
```

The MSB byte's bits indicate which data bytes need their high bit restored:
- Bit 0 → add 0x80 to d0
- Bit 1 → add 0x80 to d1
- ... and so on

### Format 2: Inline MSB

Used for POSITION_EVENT and SET_POSITION. The MSB byte is inside the product-specific wrapper:

```
7F [MSB] [CMD] [d0] [d1] [d2] [d3]
```

**Important:** Bits start at 1, not 0:
- Bit 1 (0x02) → add 0x80 to d0
- Bit 2 (0x04) → add 0x80 to d1
- Bit 3 (0x08) → add 0x80 to d2
- Bit 4 (0x10) → add 0x80 to d3

---

## Commands Reference

### Base Commands (no 0x7F prefix)

| Command | Hex | Description |
|---------|-----|-------------|
| GREETING | 0x01 | Ping device, get device info |

### Product-Specific Commands (0x7F prefix)

These commands are wrapped with `0x7F` before the command byte to indicate they are TP-7 specific.

#### Session Management

| Command | Hex | Description |
|---------|-----|-------------|
| START_SESSION | 0x40 | Begin communication session. Call this first after connecting. Device sends TRACK_EVENT with current file info. |
| STOP_SESSION | 0x41 | End communication session. Call before disconnecting. |
| SESSION_ACTIVE | 0x42 | Response: confirms session state (0=inactive, 1=active) |

#### File Transfer

| Command | Hex | Description |
|---------|-----|-------------|
| ENTER_FILE_TRANSFER | 0x43 | Open a file for audio transfer. Argument: file path from TRACK_EVENT. |
| QUIT_FILE_TRANSFER | 0x44 | Close the current file transfer. |
| FILE_TRANSFER_ACTIVE | 0x45 | Response: confirms file transfer state |

#### Audio Transfer

| Command | Hex | Description |
|---------|-----|-------------|
| REQUEST_AUDIO | 0x46 | Request audio data. Specify track number and sample range. Device streams ADPCM data. |
| AUDIO_DATA | 0x47 | Response: audio data packet |
| ABORT_AUDIO | 0x48 | Cancel ongoing audio transfer |
| AUDIO_COMPLETE | 0x49 | Response: signals audio transfer finished |

#### File Info

| Command | Hex | Description |
|---------|-----|-------------|
| LOAD_FILE | 0x4A | Load a specific file on the device |
| TRACK_EVENT | 0x4B | Response: file metadata (sample rate, duration, date, filename). Sent after START_SESSION or when user changes file on device. |

#### Playback Position

| Command | Hex | Description |
|---------|-----|-------------|
| SET_POSITION | 0x4C | Seek to position (milliseconds). Use to scrub through recording remotely. |
| POSITION_EVENT | 0x4D | Response: current playback position (milliseconds). Sent periodically during playback. |

#### Playback Control

| Command | Hex | Description |
|---------|-----|-------------|
| PLAYBACK_STATE | 0x4E | Response: playback status (0=stopped, 1=playing) |
| RECORDING_STATE | 0x4F | Response (receive-only): recording status (0=idle, 1=recording). Recording can only be started/stopped on the device itself. |
| START_PLAYBACK | 0x50 | Begin playback at current position |
| STOP_PLAYBACK | 0x51 | Stop/pause playback |

#### Track Control

| Command | Hex | Description |
|---------|-----|-------------|
| MUTE_TRACKS | 0x52 | Mute specific tracks (for multi-track playback) |

#### Map Playback (Cue/Loop)

| Command | Hex | Description                                        |
|---------|-----|----------------------------------------------------|
| SET_PLAYBACK_MAP | 0x53 | Define playback segments (possibly for cue points) |
| START_MAP_PLAYBACK | 0x54 | Start playback using defined map                   |
| DISABLE_MAP_PLAYBACK | 0x55 | Return to normal playback                          |

---

## Detailed Command Formats

### GREETING (0x01)

Ping the device and retrieve device information.

**Send:**
```
F0 00 20 76 19 40 60 [req_lo] 01 [req_hi] F7
```

Note: GREETING is NOT wrapped with 0x7F — it's a base TE command.

**Response:**
Semicolon-delimited key:value pairs containing:

| Field | Example |
|-------|---------|
| mode | normal |
| product | TP-7 |
| sw_version | 1.1.11 |
| os_version | 1.1.11 |
| serial | ******** |
| sku | TE025AS001 |
| base_sku | TE025AS001 |

---

### TRACK_EVENT (0x4B)

Sent by device when a file is loaded. Contains complete file metadata.

**Received data** (after 7-bit unpacking):

| Offset | Size | Field | Description |
|--------|------|-------|-------------|
| 0 | 1 | command | Always 0x4B |
| 1 | 4 | sampleRate | Sample rate in Hz (48000 or 96000) |
| 5 | 4 | numFrames | Total audio frames |
| 9 | 1 | numTracks | Number of tracks in file (1-6) |
| 10 | 1 | year | Recording year minus 1980 |
| 11 | 1 | month | Recording month (0-11, 0=Jan) |
| 12 | 1 | day | Recording day (1-31) |
| 13 | 1 | hour | Recording hour (0-23) |
| 14 | 1 | minute | Recording minute (0-59) |
| 15 | 1 | second | Recording second (0-59) |
| 16+ | var | folder | Folder name, null-terminated. Indicates device mode. |
| ... | var | filename | File name, null-terminated |

**Folders** (determines active mode):

| Folder | Mode | Description |
|--------|------|-------------|
| `recordings` | Recording | Memos and multitrack recordings made on device |
| `library` | Library | External audio files loaded via MTP/computer |

**Calculate duration:** `numFrames / sampleRate` = seconds

**Sample rates** (read-only, set on device via RATE menu):

| Hz | LE32 bytes | Stereo tracks |
|----|------------|---------------|
| 48000 | `80 BB 00 00` | up to 6 |
| 96000 | `00 77 01 00` | up to 3 |

---

### POSITION_EVENT (0x4D)

Sent periodically during playback with current position.

**Wire format:** `7F [MSB] 4D [b0] [b1] [b2] [b3]`

**Decoded payload:**

| Offset | Size | Field |
|--------|------|-------|
| 0 | 4 | Position in milliseconds (LE32) |

Apply MSB encoding (Format 2) to restore bytes ≥ 128.

**Why MSB matters:** Positions between 32-65 seconds have byte[1] ≥ 128, which requires MSB encoding. Without it, seeking breaks at 32 seconds.

---

### SET_POSITION (0x4C)

Seek to a specific position.

**Wire format:** `7F [MSB] 4C [b0] [b1] [b2] [b3]`

**Arguments:**

| Offset | Size | Field |
|--------|------|-------|
| 0 | 4 | Position in milliseconds (LE32) |

To encode a position:
1. Convert seconds to milliseconds
2. Split into 4 bytes (little-endian)
3. Calculate MSB: for each byte ≥ 128, set corresponding bit (bit 1 for b0, bit 2 for b1, etc.)
4. Strip high bit from each byte

---

### PLAYBACK_STATE (0x4E)

Notifies when playback starts or stops.

**Payload:**

| Value | Meaning |
|-------|---------|
| 0 | Stopped/paused |
| 1 | Playing |

---

### RECORDING_STATE (0x4F)

Notifies when recording starts or stops.

**Payload:**

| Value | Meaning |
|-------|---------|
| 0 | Not recording |
| 1 | Recording |

---

### SESSION_ACTIVE (0x42)

Response confirming session state.

**Payload:**

| Value | Meaning |
|-------|---------|
| 0 | Session inactive |
| 1 | Session active |

---

## Audio Transfer Protocol

To download a recording for transcription:

### Step 1: Start Session

Send START_SESSION. Device responds with TRACK_EVENT containing current file info.

### Step 2: Enter File Transfer

Send ENTER_FILE_TRANSFER with the file path. The path uses null bytes (0x00) as separators. Extract path from TRACK_EVENT's folder and filename fields.

**Path argument:**
```
[0x00] [folder bytes...] [0x00] [filename bytes...]
```

### Step 3: Request Audio

Send REQUEST_AUDIO with track number and sample range.

**Arguments:**

| Offset | Size | Field |
|--------|------|-------|
| 0 | 1 | Track number (0-5) |
| 1 | 4 | Start sample (7-bit LE: 4 bytes, each masked 0x7F, shifted by 0/7/14/21 bits; max 28-bit value) |
| 5 | 4 | End sample (7-bit LE, same encoding; use 7F 7F 7F 7F for all samples) |

### Step 4: Receive Audio Data

The device streams a sequence of **logical AUDIO_DATA messages**, each one a
`[4-byte little-endian sample offset][independent ADPCM block]`. Each block carries
its own codec header and is decoded with fresh state (see ADPCM Decoding below).
The transports differ only in framing:

- **BLE:** a message is split across one `DATA_FIRST` (prefix 0x02) + N `DATA_CONT`
  (prefix 0x03) packets. A new `DATA_FIRST` begins the next message.
- **USB MIDI:** each message arrives as one `AUDIO_DATA` (0x47) SysEx, with the bytes
  group-packed (Format 1). Receive with an event-driven callback (`onmidimessage`);
  a slow polling loop drops packets on this high-rate stream.

Continue receiving until packets stop arriving (use timeout).

### Step 5: Cleanup

Send QUIT_FILE_TRANSFER, then STOP_SESSION.

### Audio Format

- **Codec:** IMA/DVI ADPCM (4-bit)
- **Sample rate:** 16000 Hz mono (downsampled from 48/96kHz on device)
- **Channels:** Mono per request — each REQUEST_AUDIO fetches one track. TP-7 "tracks" are stereo pairs on disk but transferred as mono ADPCM.
- **Compression:** ~4:1 ratio
- **Multi-track:** Files can have 1-6 tracks (see `numTracks` in TRACK_EVENT). To get all tracks, issue separate REQUEST_AUDIO calls for track 0 through numTracks-1.

### ADPCM Decoding

Verified byte-for-byte against the device's own native decoder (reference output
). Each block is decoded **independently**:

- **Block header (3 bytes):** `predictor` as a signed int16 **BIG-ENDIAN**, then the
  `stepIndex` byte. State is taken from this header per block — NOT reset to zero.
- **4-bit nibbles, HIGH nibble first** within each byte (two samples per byte).
- 89-entry step table (standard IMA).
- Index table: `[-1,-1,-1,-1,2,4,6,8,-1,-1,-1,-1,2,4,6,8]` (indexed by the full nibble).
- `diff = step>>3; if(n&4) diff+=step; if(n&2) diff+=step>>1; if(n&1) diff+=step>>2;`
  then `predictor += (n&8) ? -diff : diff`, clamped to int16; `stepIndex` clamped to 0..88.

> Common mistakes that corrupt the audio: reading the predictor little-endian,
> decoding the low nibble first, treating the whole transfer as one continuous stream
> (it is per-block), or feeding the 4-byte offset prefix into the decoder.

---

## Notes

### Known Limitations

- Map playback commands (0x53-0x55) return error status 0x01 on firmware 1.1.11
- MUTE_TRACKS (0x52) format is not documented

### Connection Tips

- Allow ~300ms delay after connecting before sending commands
- Wait ~2 seconds after START_SESSION for TRACK_EVENT response
- User must have a file selected on TP-7 for TRACK_EVENT to contain valid data
