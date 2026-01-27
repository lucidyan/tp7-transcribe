# TP-7 MIDI SysEx Protocol Specification

Complete reverse-engineered protocol for communicating with Teenage Engineering TP-7.

**STATUS: WORKING** - Protocol fully decoded via Bluetooth capture analysis.

---

## Table of Contents

1. [Overview](#overview)
2. [Connection](#connection)
3. [Message Format](#message-format)
4. [Commands Reference](#commands-reference)
5. [Audio Transfer](#audio-transfer)
6. [Playback Control](#playback-control)
7. [Data Types](#data-types)
8. [Implementation Examples](#implementation-examples)

---

## Overview

The TP-7 uses MIDI System Exclusive (SysEx) messages for all communication with the companion app.

### Transport Layer
- **Bluetooth LE MIDI** (primary)
- **USB MIDI** (alternative)

### Protocol Characteristics
- Request/Response model with request IDs
- Little-endian byte order for multi-byte values
- 7-bit MIDI encoding for data payloads
- DVI ADPCM compression for audio data

---

## Connection

### BLE Services

| Service | UUID | Purpose |
|---------|------|---------|
| **Standard BLE MIDI** | `03B80E5A-EDE8-4B33-A751-6CE34EC4C700` | MIDI communication |
| **TE Custom Service** | `CC12911C-CE96-4100-9DB2-35B1B534D5CF` | TE protocol (bidirectional) |
| **TE Debug Service** | `10A6E10A-6E00-4DE3-ABBA-DABBAD000000` | Debug logs |
| **Device Information** | `0000180A-0000-1000-8000-00805F9B34FB` | Standard BLE DIS |

### BLE Characteristics

| Service | Characteristic UUID | Properties | Purpose |
|---------|---------------------|------------|---------|
| BLE MIDI | `7772E5DB-3868-4112-A1A9-F2669D106BF3` | read, write-no-resp, notify | Standard MIDI |
| **TE Custom** | `36A339C2-991A-486A-ACFE-C840B39AE499` | write-no-resp, notify | **TE SysEx send/receive** |
| TE Debug | `C1832AEB-6409-4B97-9575-208525A8213B` | write-no-resp, notify | Debug logs |

### APP Mode (CRITICAL)

**To communicate with TP-7, you MUST trigger APP mode:**

1. Subscribe **ONLY** to TE_CUSTOM_CHAR (`36A339C2`)
2. Do NOT subscribe to BLE_MIDI or other characteristics
3. Device screen shows "APP" when correct

```python
TE_CUSTOM_CHAR = "36A339C2-991A-486A-ACFE-C840B39AE499"

async with BleakClient(address) as client:
    await client.start_notify(TE_CUSTOM_CHAR, on_response)
    # Device now shows "APP" - ready to communicate
```

### Communication Flow

```
┌─────────────────────────────────────────────────────────────────────────┐
│ SEND: Write to TE_CUSTOM with [0x01][BLE MIDI framed SysEx]            │
│ RECV: Notifications on TE_CUSTOM with [0x01][BLE MIDI framed SysEx]    │
└─────────────────────────────────────────────────────────────────────────┘
```

---

## Message Format

### CORRECT SysEx Structure (Verified via Bluetooth capture)

```
┌──────┬──────┬──────┬──────┬──────┬──────┬──────┬──────┬──────┬──────┬──────────┬──────┐
│ 0xF0 │ 0x00 │ 0x20 │ 0x76 │ 0x19 │ 0x40 │ 0x60 │ ReqL │ Cmd  │ ReqH │ Args...  │ 0xF7 │
└──────┴──────┴──────┴──────┴──────┴──────┴──────┴──────┴──────┴──────┴──────────┴──────┘
   │      └──────┴──────┘      │      │      │      │      │      │
   │       Manufacturer ID     │      │      │      │      │      └── Request ID high
   │       (TE = 00 20 76)     │      │      │      │      └── Command byte
   │                           │      │      │      └── Request ID low
   │                      Device ID   │      └── MAGIC BYTE (always 0x60)
   │                      (TP-7=0x19) │
   SysEx Start                    TopLevel (0x40)
```

### Key Discovery: The 0x60 Byte

The **0x60 byte** after TopLevel is REQUIRED. Without it, the device ignores commands.

**Our old (WRONG) format:**
```
F0 00 20 76 40 19 [req_lo] [req_hi] [cmd] F7
```

**Correct format (from Bluetooth capture):**
```
F0 00 20 76 19 40 60 [req_lo] [cmd] [req_hi] [args] F7
```

### Protocol Constants

```python
TE_MANUFACTURER = bytes([0x00, 0x20, 0x76])
TP7_DEVICE_ID = 0x19
TE_TOPLEVEL = 0x40
TE_MAGIC = 0x60  # Required byte after TopLevel

TE_COMMAND_GREETING = 0x01
TE_COMMAND_PRODUCT_SPECIFIC = 0x7F

# TP-7 specific commands (after 0x7F)
TP7_START_SESSION = 0x40
TP7_STOP_SESSION = 0x41
TP7_START_PLAYBACK = 0x50
TP7_STOP_PLAYBACK = 0x51
# ... etc
```

### BLE MIDI Framing

BLE MIDI requires timestamps around the SysEx:

```python
def frame_ble_midi_sysex(sysex: bytes) -> bytes:
    ts = int(time.time() * 1000) % 8192
    ts_high = ((ts >> 7) & 0x3F) | 0x80
    ts_low = (ts & 0x7F) | 0x80
    ts_mid = (ts & 0x7E) | 0x80

    packet = bytearray([ts_high, ts_low])
    packet.extend(sysex[:-1])  # All but F7
    packet.append(ts_mid)
    packet.append(sysex[-1])   # F7
    return bytes(packet)
```

### TeAppMessageType Prefix

When writing to TE_CUSTOM, prefix with message type:

| Type | Value | Usage |
|------|-------|-------|
| `MIDI` | 0x01 | SysEx messages |
| `DATA_FIRST` | 0x02 | First audio packet |
| `DATA_CONT` | 0x03 | Audio continuation |

```python
# Complete send sequence:
sysex = build_te_sysex(...)
ble_framed = frame_ble_midi_sysex(sysex)
packet = bytes([0x01]) + ble_framed  # 0x01 = MIDI type
await client.write_gatt_char(TE_CUSTOM_CHAR, packet)
```

---

## Working Examples (Verified)

### GREETING Command

**Captured from official app:**
```
F0 00 20 76 19 40 60 01 01 00 19 F7
```

**Breakdown:**
- `F0` - SysEx start
- `00 20 76` - TE Manufacturer ID
- `19` - Device ID (TP-7)
- `40` - TopLevel
- `60` - Magic byte
- `01` - Request ID low (req_id=1)
- `01` - Command (GREETING)
- `00` - Request ID high
- `19` - Trailing device ID (echo?)
- `F7` - SysEx end

**Response:**
```
mode:normal;product:TP-7;sw_version:1.1.11;os_version:1.1.11;serial:********;sku:TE025AS001;base_sku:TE025AS001
```

### START_SESSION Command

**Captured format:**
```
F0 00 20 76 19 40 60 02 7F 00 40 F7
```

**Breakdown:**
- `02` - Request ID low (req_id=2)
- `7F` - PRODUCT_SPECIFIC command
- `00` - Request ID high
- `40` - Sub-command (START_SESSION)

**Response:** Session acknowledgment + track info + current file path

---

## Python Implementation

### Building TE SysEx (Correct Format)

```python
def build_te_sysex(command: int, request_id: int, sub_cmd: int = None, args: bytes = b'') -> bytes:
    """Build TE SysEx with correct format from Bluetooth capture."""
    msg = bytearray([0xF0])
    msg.extend([0x00, 0x20, 0x76])  # TE Manufacturer
    msg.append(0x19)  # Device ID (TP-7)
    msg.append(0x40)  # TopLevel
    msg.append(0x60)  # Magic byte - REQUIRED!

    req_lo = request_id & 0x7F
    req_hi = (request_id >> 7) & 0x7F

    msg.append(req_lo)
    msg.append(command)
    msg.append(req_hi)

    if sub_cmd is not None:
        msg.append(sub_cmd)

    msg.extend(args)
    msg.append(0xF7)
    return bytes(msg)

# GREETING
greeting = build_te_sysex(0x01, request_id=1, args=bytes([0x19]))

# START_SESSION
session = build_te_sysex(0x7F, request_id=2, sub_cmd=0x40)
```

### Complete Working Script

```python
#!/usr/bin/env python3
import asyncio
from bleak import BleakClient, BleakScanner
import time

TE_CUSTOM_CHAR = "36A339C2-991A-486A-ACFE-C840B39AE499"

def frame_ble_midi_sysex(sysex: bytes) -> bytes:
    ts = int(time.time() * 1000) % 8192
    ts_high = ((ts >> 7) & 0x3F) | 0x80
    ts_low = (ts & 0x7F) | 0x80
    ts_mid = (ts & 0x7E) | 0x80
    packet = bytearray([ts_high, ts_low])
    packet.extend(sysex[:-1])
    packet.append(ts_mid)
    packet.append(sysex[-1])
    return bytes(packet)

async def main():
    devices = await BleakScanner.discover(timeout=5.0)
    tp7 = next((d for d in devices if d.name and 'TP-7' in d.name), None)

    async with BleakClient(tp7.address) as client:
        def on_response(char, data):
            print(f"Response: {bytes(data).hex()}")

        # Subscribe ONLY to TE_CUSTOM - triggers APP mode
        await client.start_notify(TE_CUSTOM_CHAR, on_response)
        await asyncio.sleep(1)

        # Send GREETING (exact captured format)
        greeting = bytes([0xF0, 0x00, 0x20, 0x76, 0x19, 0x40, 0x60,
                         0x01, 0x01, 0x00, 0x19, 0xF7])
        packet = bytes([0x01]) + frame_ble_midi_sysex(greeting)
        await client.write_gatt_char(TE_CUSTOM_CHAR, packet)
        await asyncio.sleep(2)

asyncio.run(main())
```

---

## Commands Reference

### Base TE Commands

| Command | Hex | Description |
|---------|-----|-------------|
| `GREETING` | `0x01` | Get device info |

### TP-7 Specific Commands (prefix with 0x7F)

| Command | Hex | Description |
|---------|-----|-------------|
| `START_SESSION` | `0x40` | Start session |
| `STOP_SESSION` | `0x41` | End session |
| `SESSION_ACTIVE` | `0x42` | Session state event |
| `ENTER_FILE_TRANSFER` | `0x43` | Enter transfer mode |
| `QUIT_FILE_TRANSFER` | `0x44` | Exit transfer mode |
| `FILE_TRANSFER_ACTIVE` | `0x45` | Transfer state event |
| `REQUEST_AUDIO` | `0x46` | Request audio data |
| `AUDIO_DATA` | `0x47` | Audio data event |
| `ABORT_AUDIO` | `0x48` | Cancel transfer |
| `AUDIO_COMPLETE` | `0x49` | Transfer done event |
| `LOAD_FILE` | `0x4A` | Load file |
| `TRACK_EVENT` | `0x4B` | Track info event |
| `SET_POSITION` | `0x4C` | Set playback pos |
| `POSITION_EVENT` | `0x4D` | Position update |
| `PLAYBACK_STATE` | `0x4E` | Playback state |
| `RECORDING_STATE` | `0x4F` | Recording state |
| `START_PLAYBACK` | `0x50` | Start playback |
| `STOP_PLAYBACK` | `0x51` | Stop playback |
| `MUTE_TRACKS` | `0x52` | Mute tracks |
| `SET_PLAYBACK_MAP` | `0x53` | Set play regions |
| `START_MAP_PLAYBACK` | `0x54` | Play from map |
| `DISABLE_MAP_PLAYBACK` | `0x55` | Disable map |

---

## Response Format

Responses arrive on TE_CUSTOM with format:
```
[0x01][BLE MIDI timestamps][F0][00 20 76 19 40 20][req_id][status][cmd][data...][ts][F7]
```

Note: Response has `0x20` instead of `0x60` in the magic position (indicates response).

### GREETING Response

Contains semicolon-delimited device info:
```
mode:normal;product:TP-7;sw_version:1.1.11;os_version:1.1.11;serial:XXXXXXXX;sku:TE025AS001;base_sku:TE025AS001
```

### START_SESSION Response

Triggers multiple responses:
1. Session acknowledgment
2. Track state (mute status)
3. Current loaded file info (folder/filename)

---

## Audio Transfer Protocol

### Overview

Audio transfer from TP-7 uses IMA/DVI ADPCM compression at 48kHz. Data arrives as raw binary packets, not SysEx.

### Transfer Sequence

```
1. START_SESSION (0x40)
2. ENTER_FILE_TRANSFER (0x43) with file path
3. REQUEST_AUDIO (0x46) with track/sample range
4. Receive DATA_FIRST (0x02) and DATA_CONT (0x03) packets
5. QUIT_FILE_TRANSFER (0x44)
6. STOP_SESSION (0x41)
```

### Path Encoding

File paths use null-byte (0x00) separators instead of `/` and `.`:

```
"recordings/2026-01-15_222118_000.wav"
↓
0x00 + "recor" + 0x00 + "dings" + 0x00 + "2" + 0x00 + "026-01-" + 0x00 + ...
```

Path bytes are extracted from TRACK_EVENT (0x4B) response after START_SESSION.

### REQUEST_AUDIO Arguments

```
[track:1][start_sample:4][end_sample:4] = 9 bytes total

track:        0x00-0x05 (tracks 1-6)
start_sample: 4 bytes, 0x00000000 for beginning
end_sample:   4 bytes, 0x7F7F7F7F for "all samples"
```

### Audio Data Packets

Audio data arrives as raw binary (NOT SysEx):

| Prefix | Meaning |
|--------|---------|
| `0x02` | DATA_FIRST - first packet |
| `0x03` | DATA_CONT - continuation |

Each packet: `[prefix:1][adpcm_data:~243 bytes]`

### ADPCM Format

- Codec: IMA/DVI ADPCM (4-bit)
- Sample rate: 48000 Hz
- Channels: Mono per track
- Compression: ~4:1 (4 bits per sample)

### Example Transfer

```python
# After START_SESSION and getting path from TRACK_EVENT...

# Enter file transfer with path
path_bytes = extract_path_from_track_event(response)
send_command(0x43, bytes([0x00]) + path_bytes)

# Request audio: track 0, all samples
args = bytes([0x00]) + bytes([0,0,0,0]) + bytes([0x7F,0x7F,0x7F,0x7F])
send_command(0x46, args)

# Receive DATA_FIRST/DATA_CONT packets until transfer completes
# Decode ADPCM to PCM samples
```

### Tested Results

- 108 second recording
- Raw ADPCM: 2.5 MB (11,652 packets)
- Decoded PCM: 10 MB (5.2M samples)
- Transfer speed: ~250 KB/s over BLE

---

## Tested Configuration

- **Device Firmware:** 1.1.11
- **App Version Analyzed:** 1.1.0
- **Capture Method:** Bluetooth log
- **Test Device:** Pixel 7

---

## Key Discoveries

1. **0x60 Magic Byte**: Required after TopLevel, without it device ignores commands
2. **Request ID Split**: Format is `[req_lo][cmd][req_hi]`, not `[req_lo][req_hi][cmd]`
3. **Device ID First**: Order is `[device][toplevel][magic]`, not `[toplevel][device]`
4. **APP Mode**: Subscribe ONLY to TE_CUSTOM to trigger
5. **Message Type Prefix**: All writes need `0x01` prefix for MIDI type
6. **Audio Transfer**: Requires ENTER_FILE_TRANSFER with path before REQUEST_AUDIO
7. **Path Encoding**: Paths use null separators, extracted from TRACK_EVENT
8. **REQUEST_AUDIO Args**: `[track:1][start:4][end:4]` with 0x7F7F7F7F for "all"
9. **Audio Format**: IMA/DVI ADPCM, 48kHz mono per track

---

*Protocol decoded from a Bluetooth capture*
*Audio transfer tested and working on firmware 1.1.11*
