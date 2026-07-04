# TP-7 Transcriber - Bugs & Status

## Open

### 2026-01-30

- [ ] **P2: BLE session times out during transcription**

  TP-7 device has session timeout (~30s?). While waiting for transcription API (10-30+ sec), BLE disconnects. Auto-reconnect now restores the session (GREETING + START_SESSION), but keepalive during the API call is not yet implemented — the disconnect still interrupts the user's flow.

  Remaining fix: send keepalive pings while the API call is in flight.

- [ ] **P2: No visual indicator of playback position when paused**

  When audio paused, no word stays highlighted. User loses track of position in transcript.

  Fixes: keep last word highlighted, or add cursor/marker at pause position.

---

## Fixed

### 2026-07-04

- [x] Recording Mode Breaks UI - applyRecordingState() disables seek/stop, shows "REC", clears stale position/duration on RECORDING_STATE=1; re-enables on 0
- [x] BLE auto-reconnect - attemptReconnect() restores GATT, restarts session (GREETING + START_SESSION) on unintentional disconnect

### 2026-01-30

- [x] SET_POSITION (seek) - slider drag sends position via tp7SeekTo
- [x] TP-7 Stop command - tp7Stop implemented
- [x] Double-stop reset - tp7Stop calls pause + tp7SeekTo(0)
- [x] Slider updates - POSITION_EVENT parsing updates slider

- [x] OpenAI word timestamps - changed timestamp_granularities to array ['segment']
- [x] Reset params button - now uses BUILTIN_PROVIDERS directly
- [x] iOS File upload - converted Blob to File for Safari compatibility
- [x] Segments support - now displays segments with punctuation instead of words

### 2026-01-29

- [x] Duration from TRACK_EVENT - uses MIDI 7-bit unpacking for sampleRate/numFrames
- [x] iOS audio playback - uses HTMLAudioElement for iOS/Bluefy
- [x] iOS timeline touch - added touchstart/touchmove handlers
- [x] Word highlighting - words highlight during playback and are clickable
- [x] TP-7 position updates - improved POSITION_EVENT parsing
- [x] TP-7 slider touch - added touch handlers for iOS slider
- [x] Progress bar not resetting - now resets to 0 after decode
- [x] No transfer % - shows percentage during transfer
- [x] Button states - Transfer shows "Transferred" when complete
- [x] Buttons too small - transport buttons now 64px
- [x] Scroll issues - added `-webkit-overflow-scrolling: touch`
- [x] Button text - shows "Transferring..." and "Transcribing..." during ops

### 2026-01-27

- [x] Initial app structure created

---

## Notes

- Duration: `numFrames / sampleRate` after MIDI 7-bit unpacking
- MIDI 7-bit: every 8 bytes = MSB indicator + 7 data bytes
- Audio resampled to native rate (44.1/48kHz) for iOS AudioContext
- Slider requires tp7FileDuration > 0
- API calls may fail with VPN enabled - check network settings
