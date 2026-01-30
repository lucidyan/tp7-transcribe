# Known Bugs & TODO

## TODO: USB MIDI SysEx Support

**Status:** Not implemented

The TP-7 supports the same MIDI SysEx protocol over USB, not just BLE. This could enable:
- Faster/more reliable transfers on desktop
- No BLE connection issues
- Web MIDI API support in browsers

Implementation would use the Web MIDI API instead of Web Bluetooth.

---

## TODO: Smooth Slider Interpolation

**Status:** Deferred

Current slider interpolation during playback is jerky. Need better approach:
- CSS transitions don't work well with range inputs
- requestAnimationFrame updates cause visual stuttering
- Consider custom slider element or canvas-based solution

---

## TODO: Recording Button

**Status:** Deferred

Add REC button that shows recording state:
- Button turns red/pulses when RECORDING_STATE=1 received
- Currently removed because RECORDING_STATE events weren't being parsed correctly
- Need to debug why product-specific command parsing fails for 0x4F

---

# Known Bugs

## Recording Mode Breaks UI

**Status:** Open
**Severity:** High

### Description

When the user starts recording on the TP-7 device (by pressing REC on the hardware), the app UI breaks:

- Track filename remains from the previous file (stale)
- Playback controls don't work (device is in recording mode)
- Track duration shows incorrect value
- Slider position is wrong
- General UI state is inconsistent

### Root Cause

The app doesn't properly handle the transition to recording mode. When RECORDING_STATE=1 is received, we should:

1. Clear or grey out the current track info
2. Disable playback controls
3. Show "Recording..." indicator
4. Reset duration/position display

### Workaround

Disconnect and reconnect after recording is complete.

### Possible Fix

When `RECORDING_STATE=1` is received:
- Disable playback controls
- Show recording indicator in track section
- Clear stale track metadata
- Reset slider to 0

When `RECORDING_STATE=0` is received:
- Re-request track info via `START_SESSION`
- Re-enable playback controls
