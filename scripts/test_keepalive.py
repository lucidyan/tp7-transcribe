#!/usr/bin/env python3
"""
TP-7 Keepalive Test

Connects to TP-7, starts a session, and sends periodic keepalive pings.
Compare with test_session_timeout.py to prove keepalive works.

Usage:
    python scripts/test_keepalive.py [interval_seconds]

    Default interval: 10 seconds

Requirements:
    pip install bleak
"""

import asyncio
import sys
import time
from datetime import datetime
from bleak import BleakClient, BleakScanner

# TP-7 BLE constants
TE_CUSTOM_SERVICE = "cc12911c-ce96-4100-9db2-35b1b534d5cf"
TE_CHARACTERISTIC = "36a339c2-991a-486a-acfe-c840b39ae499"

# Protocol constants
SYSEX_START = 0xF0
SYSEX_END = 0xF7
MFG_ID = [0x00, 0x20, 0x76]
DEVICE_ID = 0x19
PROTO = [0x40, 0x60]

CMD_START_SESSION = 0x40

# State
connected_at = None
last_notification = None
notification_count = 0
keepalive_count = 0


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
    packet.append(0x01)
    packet.append(((ts >> 7) & 0x3F) | 0x80)
    packet.append((ts & 0x7F) | 0x80)
    packet.extend(sysex[:-1])
    packet.append((ts & 0x7E) | 0x80)
    packet.append(sysex[-1])
    return bytes(packet)


def notification_handler(sender, data: bytearray):
    """Handle incoming BLE notifications."""
    global last_notification, notification_count
    last_notification = time.time()
    notification_count += 1


def elapsed() -> str:
    """Get elapsed time since connection."""
    if connected_at is None:
        return "00:00"
    secs = int(time.time() - connected_at)
    mins = secs // 60
    if mins >= 60:
        hours = mins // 60
        mins = mins % 60
        return f"{hours:02d}:{mins:02d}:{secs % 60:02d}"
    return f"{mins:02d}:{secs % 60:02d}"


def disconnected_callback(client: BleakClient):
    """Called when device disconnects."""
    duration = time.time() - connected_at if connected_at else 0
    print(f"\n{'='*60}")
    print(f"DISCONNECTED after {elapsed()} ({duration:.1f} seconds)")
    print(f"Keepalives sent: {keepalive_count}")
    print(f"Total notifications: {notification_count}")
    print(f"{'='*60}")


async def main():
    global connected_at, last_notification, keepalive_count

    # Get keepalive interval from args
    interval = 10
    if len(sys.argv) > 1:
        try:
            interval = int(sys.argv[1])
        except ValueError:
            print(f"Invalid interval: {sys.argv[1]}")
            return

    print("TP-7 Keepalive Test")
    print("=" * 60)
    print(f"Keepalive interval: {interval} seconds")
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
        print("-" * 60)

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
        print(f"Session started. Sending keepalive every {interval}s...")
        print("-" * 60)
        print("Time      | Keepalives | Notifications | Status")
        print("-" * 60)

        # Keepalive loop
        rid = 2
        while client.is_connected:
            await asyncio.sleep(interval)

            if not client.is_connected:
                break

            # Send keepalive (START_SESSION acts as ping)
            rid = (rid + 1) & 0x7F or 1
            cmd = build_cmd(CMD_START_SESSION, rid)
            frame = build_ble_frame(cmd)

            try:
                await client.write_gatt_char(char.uuid, frame, response=False)
                keepalive_count += 1
                status = "keepalive sent"
            except Exception as e:
                status = f"ERROR: {e}"

            since_last = time.time() - last_notification
            print(f"[{elapsed()}] {keepalive_count:10d} | {notification_count:13d} | {status}")

        print("\nConnection lost!")


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        print("\n\nInterrupted by user")
        if connected_at:
            print(f"Was connected for {elapsed()}")
            print(f"Sent {keepalive_count} keepalives")
