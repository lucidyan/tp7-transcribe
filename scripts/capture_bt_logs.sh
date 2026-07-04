#!/bin/bash
# Capture Bluetooth logs on macOS
# Run this BEFORE connecting the TP-7 app

LOGDIR="$(cd "$(dirname "$0")" && pwd)/logs"
TS=$(date +"%Y%m%d_%H%M%S")
LOGFILE="${LOGDIR}/bt_${TS}.log"

mkdir -p "$LOGDIR"

echo "=========================================="
echo "macOS Bluetooth Log Capture"
echo "=========================================="
echo ""
echo "Log file: $LOGFILE"
echo ""
echo "Now:"
echo "  1. Open TP-7 app and connect to device"
echo "  2. Let it sit for 2+ minutes"
echo "  3. Press Ctrl+C to stop capture"
echo ""
echo "Starting capture..."
echo "=========================================="

# Capture bluetooth subsystem + bluetoothd logs
sudo log stream --info --debug --style compact \
  --predicate '(subsystem == "com.apple.bluetooth") || (process == "bluetoothd") || (eventMessage CONTAINS "TP-7") || (eventMessage CONTAINS "GATT") || (eventMessage CONTAINS "BLE")' \
  | tee "$LOGFILE"
