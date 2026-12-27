# TP-7 MIDI SysEx Protocol Specification

Protocol notes for communicating with the Teenage Engineering TP-7 field recorder via Bluetooth Low Energy or USB MIDI SysEx.

The base version is **1.1.11**. The transfer layout below comes from the local OS instructions and synthetic client tests. A device trace is still needed for Unicode, nonzero track and range requests, both transports and the final partial block. Controls 1.1.16 and 1.1.17 are experimental local builds.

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

After subscribing, send GREETING, then START_SESSION. A successful session reply confirms APP mode.

### USB MIDI ports

With one TP-7 input and one TP-7 output, Connect checks the pair automatically. When several ports are available, select the input and output belonging to the same recorder and click Connect. The client sends GREETING on that output and waits for a TP-7 reply with the same request ID on that input before starting the session. Port names and enumeration order cannot establish a pair. Disconnect before selecting a different recorder.

---

## Message Format

All communication uses MIDI SysEx messages. SysEx is a MIDI standard for sending arbitrary data, but requires all bytes to be under 128 (0x80).

### Basic SysEx Structure

```
F0 00 20 76 19 40 [60 | req_hi] [req_lo] 7F [packed...] F7
```

The manufacturer ID is 00 20 76, the device ID is 19, and the product wrapper is 7F. The 12-bit request counter uses five high bits at byte 6 and seven low bits at byte 7, counting F0 as byte zero. Pack the entire decoded product message starting with its opcode in groups of seven bytes. The first group mask goes at byte 9. Greeting uses a separate top-level opcode.

For a reply, bit 6 of byte 6 is clear. Bit 5 indicates whether a request ID is present. The status byte follows the outer command. Successful replies carry status zero and may have an empty payload. For example, this complete USB frame acknowledges START_SESSION for request ID 2.

```
F0 00 20 76 19 40 20 02 7F 00 00 42 01 F7
```

Here the first byte after `7F` is the status, the second is the group mask, and the decoded payload is `42 01`. Match replies to the connection, outer command and request ID. A matching nonzero status signals refusal. An unsolicited event uses the device's request-form envelope, with bit 6 set and no reply status byte. File changes, position updates and recording changes can arrive independently of a command. [Parser](../js/lib/protocol.js)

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

Every group of up to seven bytes, starting with the product command byte, has one mask.

```
[MSB] [d0] [d1] [d2] [d3] [d4] [d5] [d6]
```

The MSB byte's bits indicate which data bytes need their high bit restored:
- Bit 0 → add 0x80 to d0
- Bit 1 → add 0x80 to d1
- ... and so on

### Format 2: Inline MSB

POSITION_EVENT and SET_POSITION fit into a single group. Bit zero is the high bit of the command.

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
| START_SESSION | 0x40 | Begin communication session. Request APP mode on the verified connection. A selected take is reported separately by TRACK_EVENT. |
| STOP_SESSION | 0x41 | End communication session. Call before disconnecting. |
| SESSION_ACTIVE | 0x42 | Response: confirms session state (0=inactive, 1=active) |

#### File Transfer

| Command | Hex | Description |
|---------|-----|-------------|
| ENTER_FILE_TRANSFER | 0x43 | Open a stereo pair and the file path from TRACK_EVENT. |
| QUIT_FILE_TRANSFER | 0x44 | Close the current file transfer. |
| FILE_TRANSFER_ACTIVE | 0x45 | Response: confirms file transfer state |

#### Audio Transfer

| Command | Hex | Description |
|---------|-----|-------------|
| REQUEST_AUDIO | 0x46 | Request preview audio by start and duration in seconds. |
| AUDIO_DATA | 0x47 | Response: audio data packet |
| ABORT_AUDIO | 0x48 | Cancel ongoing audio transfer |
| AUDIO_COMPLETE | 0x49 | Completion event `49 00` or cancel reply `49 01` |

#### File Info

| Command | Hex | Description |
|---------|-----|-------------|
| LOAD_FILE | 0x4A | Load a specific file on the device |
| TRACK_EVENT | 0x4B | Event with file metadata (sample rate, frame count, date, filename). Sent after START_SESSION or when user changes file on device. |

#### Playback Position

| Command | Hex | Description |
|---------|-----|-------------|
| SET_POSITION | 0x4C | Seek to position (milliseconds). Use to scrub through recording remotely. |
| POSITION_EVENT | 0x4D | Event with current playback position (milliseconds). Sent periodically during playback. |

#### Playback Control

| Command | Hex | Description |
|---------|-----|-------------|
| PLAYBACK_STATE | 0x4E | Playback change event or play/stop reply (0=stopped, 1=playing) |
| RECORDING_STATE | 0x4F | Receive-only recording change event (0=idle, 1=recording). The web player's record indicator displays this state. |
| START_PLAYBACK | 0x50 | Begin playback at current position |
| STOP_PLAYBACK | 0x51 | Stop/pause playback |

#### Track mask and playback map

The stock 1.1.11 recorder OS has four handlers here. The web player exposes none of them. The following formats are **decoded** APP payloads, before 7-bit packing.

| Command | Decoded payload | Stock handler behavior |
|---|---|---|
| MUTE_TRACKS | `52 mask` | The low six bits correspond to the six session mix values. A set bit writes zero and a clear bit writes full scale. `52 05` zeros tracks 1 and 3. With all six bits set the handler refuses the operation and preserves the previous values. |
| SET_PLAYBACK_MAP | `53` followed by one or more start/end pairs | Each boundary is an unsigned little-endian 32-bit value. Each end must exceed its start and its converted frame position must be below the source frame count. At 48 kHz each unit converts to 48 frames, consistent with milliseconds. |
| START_MAP_PLAYBACK | `54` followed by a segment index and an offset | Both arguments are unsigned little-endian 32-bit values. The index is zero-based. The converted offset must be within the chosen segment. The handler seeks, starts playback and returns `4E 01`. |
| DISABLE_MAP_PLAYBACK | `55` | Clears the map-active flag. Transport continues according to its existing state. Loading a named file also clears the stored segment count. |

The map applies to passages of one recording. In forward playback, passing a segment end seeks to the next segment's start. In reverse, passing a segment start seeks to the preceding segment's end. Passing either outer boundary requests a stop. The `53`–`55` handlers start at `830202a2`, `8302037a` and `83020456`. Nine simulated cases exercised the boundary comparisons and captured seek/stop calls. Six simulated masks exercised the mix handler at `8302024e`. The audible output of track masking and successful end-to-end map playback on stock hardware still need verification.

Earlier device attempts returned status `01` for the map commands on 1.1.11. Their payloads and transfer state were not recorded. The dispatcher excludes these commands while a preview file is open, and a zero source frame count prevents setting any valid end. A useful device check is to select a known take, open its preview to populate the source metadata, confirm preview closure, then try two short ranges and compare the reported position and audible passages. The web player's device-mute button currently pauses device playback. [Web player](../js/ble.js) · [TE user guide](https://teenage.engineering/guides/tp-7)

---

## Detailed Command Formats

### GREETING (0x01)

Ping the device and retrieve device information.

**Send:**
```
F0 00 20 76 19 40 [60 | req_hi] [req_lo] 01 F7
```

GREETING is a top-level TE command with an empty request payload. A matching reply carries the request ID and outer command `01`, status at byte 9 and group-packed text from byte 10. A stale request ID or a reply received on a different input cannot authorize START_SESSION.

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

**Recording rates** on stock firmware are set on the device via RATE.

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

Wait for the matching successful `42 01` reply after START_SESSION. Only a TRACK_EVENT confirms a selected file. LOAD_FILE carries a UTF-8 folder path and filename, each followed by NUL. Preserve normalization and subfolders. Do not change the displayed take until the matching event arrives.

### Step 2. Enter file transfer

The first argument selects a zero-based stereo pair. The remainder identifies the file. Pack once, starting with the opcode.

```
43 [pair] [folder bytes...] 00 [filename bytes...] 00
```

Wait for the matching successful `45 01` reply before requesting audio. A refused open ends the transfer. The audio request, file selection and session must still refer to the same recorder and take.

### Step 3. Request audio

The two fields following 46 are unsigned little-endian 32-bit **seconds**. The first is the start and the second is the duration. Zero duration requests the remainder. For example, start at two seconds and take three seconds with these decoded bytes.

```
46 02 00 00 00 03 00 00 00
```

### Step 4: Receive Audio Data

The device streams a sequence of **logical AUDIO_DATA messages**, each one a
`[4-byte little-endian millisecond offset][independent ADPCM block]`. Each block carries
its own codec header and is decoded with fresh state (see ADPCM Decoding below).
The transports differ only in framing:

- **BLE:** a message is split across one `DATA_FIRST` (prefix 0x02) + N `DATA_CONT`
  (prefix 0x03) packets. A new `DATA_FIRST` begins the next message.
- **USB MIDI:** each message arrives as one `AUDIO_DATA` (0x47) SysEx, with the bytes
  group-packed (Format 1). Receive with an event-driven callback (`onmidimessage`);
  a slow polling loop drops packets on this high-rate stream.

Each complete 250 ms block contains 4,000 mono samples, encoded in 2,000 bytes plus a three-byte decoder header and four-byte offset. Validate every offset and the number of blocks against the selected source duration. A completion signal or a stall with missing blocks is an error. The client displays the sub-block tail and retains only complete seconds for resume in the same session.

### Step 5: Cleanup

If audio may have started, request ABORT_AUDIO on cancellation. Send QUIT_FILE_TRANSFER for an opened or possibly opened file and wait for the matching `45 00` reply. Re-establish the session if closure cannot be confirmed. A confirmed close allows further browsing in the same session.

### Audio Format

- **Codec:** IMA/DVI ADPCM (4-bit)
- **Sample rate:** 16000 Hz mono (downsampled from 48/96kHz on device)
- **Channels:** The pair chosen by ENTER_FILE_TRANSFER supplies a mono preview. TP-7 "tracks" are stereo pairs on disk but transferred as mono ADPCM.
- **Compression:** ~4:1 ratio
- **Multi-track:** Files can have 1-6 tracks (see `numTracks` in TRACK_EVENT). Open each pair separately for preview. Use the original file for stereo and native resolution.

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

## Local Controls firmware extensions

The extension reuses four-byte decoded packets in the LOAD_FILE slot. Stock 1.1.11 rejects that length. A timeout means the selection or change is unconfirmed. No file change is inferred from a status response. Values in this table use hex.

| Request | Meaning | Response |
|---|---|---|
| 4A 7D op 7E | 00/01 previous/next, 02/03 previous/next day or folder, 04/05 Library/Recordings, 06/07 pause/play, 08 return, 09 read | 56 status, 28 bytes |
| 4A 7C lo hi | Entry by current folder index | 57, index, kind, stamp, terminated name and folder |
| 4A 7B 00 00 | Read recorder and setting snapshot | 58, 44 bytes |
| 4A 7B key value | Change one setting when stopped | 58 plus the key and actual state |
| 4A 7A index 00 | Get a cue by zero-based index | 59, index, count, note or FF, 32-bit frame |

The last three require build 1.1.17. Setting keys in hex are 01 for play mode, 15 for memo quality, 18 for recording rate, and 19 for default BPM minus 40. Applying several settings uses separate writes. If one fails, re-read the recorder to see which changes took effect. The client never writes settings during connect.
