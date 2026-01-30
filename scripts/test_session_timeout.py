#!/usr/bin/env python3
"""
TP-7 Session Timeout Test

Connects to TP-7, starts a session, and monitors for disconnect.
Purpose: Prove that TP-7 has a session timeout requiring keepalive.

Usage:
    python scripts/test_session_timeout.py

Requirements:
    pip install bleak
"""

import asyncio
import time
from datetime import datetime
from bleak import BleakClient, BleakScanner

# TP-7 BLE constants
TE_CUSTOM_SERVICE = "cc12911c-ce96-4100-9db2-35b1b534d5cf"
TE_CHARACTERISTIC = "36a339c2-991a-486a-acfe-c840b39ae499"

# Protocol constants
SYSEX_START = 0xF0
SYSEX_END = 0xF7
MFG_ID = [0x00, 0x20, 0x76]  # Teenage Engineering
DEVICE_ID = 0x19
PROTO = [0x40, 0x60]

CMD_START_SESSION = 0x40
CMD_STOP_SESSION = 0x41

# State
connected_at = None
last_notification = None
notification_count = 0


def build_cmd(cmd_byte: int, rid: int, args: list = None) -> bytes:
    """Build TP-7 SysEx command."""
    args = args or []
    msg = bytearray([
        SYSEX_START,
        *MFG_ID,
        DEVICE_ID,
        *PROTO,
        rid & 0x7F,
        0x7F,
        (rid >> 7) & 0x7F,
        cmd_byte,
        *args,
        SYSEX_END
    ])
    return bytes(msg)


def build_ble_frame(sysex: bytes) -> bytes:
    """Wrap SysEx in BLE MIDI packet."""
    ts = int(time.time() * 1000) & 0x1FFF
    packet = bytearray()
    packet.append(0x01)  # MIDI packet type
    packet.append(((ts >> 7) & 0x3F) | 0x80)
    packet.append((ts & 0x7F) | 0x80)
    packet.extend(sysex[:-1])  # All but last byte
    packet.append((ts & 0x7E) | 0x80)
    packet.append(sysex[-1])  # Last byte (SYSEX_END)
    return bytes(packet)


def notification_handler(sender, data: bytearray):
    """Handle incoming BLE notifications."""
    global last_notification, notification_count
    last_notification = time.time()
    notification_count += 1

    pkt_type = data[0]
    if pkt_type == 0x01:  # MIDI
        # Look for known events
        for i in range(3, len(data) - 2):
            if data[i] == 0x4B:  # TRACK_EVENT
                print(f"  [{elapsed()}] TRACK_EVENT received")
                break
            elif data[i] == 0x4D:  # POSITION_EVENT
                # Don't spam these
                pass
            elif data[i] == 0x4E:  # PLAYBACK_STATE
                state = "Playing" if data[i+1] == 1 else "Stopped"
                print(f"  [{elapsed()}] PLAYBACK_STATE: {state}")
                break


def elapsed() -> str:
    """Get elapsed time since connection."""
    if connected_at is None:
        return "00:00"
    secs = int(time.time() - connected_at)
    return f"{secs // 60:02d}:{secs % 60:02d}"


def disconnected_callback(client: BleakClient):
    """Called when device disconnects."""
    duration = time.time() - connected_at if connected_at else 0
    print(f"\n{'='*50}")
    print(f"DISCONNECTED after {elapsed()} ({duration:.1f} seconds)")
    print(f"Total notifications received: {notification_count}")
    print(f"{'='*50}")


async def main():
    global connected_at, last_notification

    print("TP-7 Session Timeout Test")
    print("=" * 50)
    print("Scanning for TP-7...")

    # Find TP-7
    device = None
    devices = await BleakScanner.discover(timeout=10.0)
    for d in devices:
        if d.name and d.name.startswith("TP-7"):
            device = d
            print(f"Found: {d.name} ({d.address})")
            break

    if not device:
        print("ERROR: TP-7 not found. Make sure it's in APP mode.")
        return

    print(f"\nConnecting to {device.name}...")

    async with BleakClient(device.address, disconnected_callback=disconnected_callback) as client:
        connected_at = time.time()
        last_notification = connected_at

        print(f"Connected at {datetime.now().strftime('%H:%M:%S')}")
        print("-" * 50)

        # Get characteristic
        char = None
        for service in client.services:
            if service.uuid.lower() == TE_CUSTOM_SERVICE.lower():
                for c in service.characteristics:
                    if c.uuid.lower() == TE_CHARACTERISTIC.lower():
                        char = c
                        break

        if not char:
            print("ERROR: TP-7 characteristic not found")
            return

        # Start notifications
        await client.start_notify(char.uuid, notification_handler)
        print("Notifications enabled")

        # Start session
        print("Starting session...")
        cmd = build_cmd(CMD_START_SESSION, 1)
        frame = build_ble_frame(cmd)
        await client.write_gatt_char(char.uuid, frame, response=False)

        await asyncio.sleep(1)
        print(f"Session started. Waiting for timeout...")
        print("-" * 50)
        print("Time     | Status")
        print("-" * 50)

        # Monitor connection - just wait and report
        check_interval = 5  # seconds
        while client.is_connected:
            await asyncio.sleep(check_interval)

            since_last = time.time() - last_notification
            status = f"connected, last notification {since_last:.1f}s ago"
            print(f"[{elapsed()}] {status}")

        # If we get here, we disconnected
        print("\nConnection lost!")


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        print("\n\nInterrupted by user")
        if connected_at:
            print(f"Was connected for {elapsed()}")
