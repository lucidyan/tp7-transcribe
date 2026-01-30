# TP-7 Transcriber - Bugs & Status

## Open

### 2026-01-30

- [ ] **P1: BLE session times out during transcription**

  TP-7 device has session timeout (~30s?). While waiting for transcription API (10-30+ sec), BLE disconnects. Device exits APP mode, need to reconnect after.

  Fixes: keepalive ping during API call, or restart session after transcribe.

- [ ] **P1: Recording Mode Breaks UI**

  When user starts recording on TP-7 hardware (REC button), app UI breaks:
  - Track filename remains stale from previous file
  - Playback controls don't work (device in recording mode)
  - Track duration/slider position incorrect

  Fix: Handle RECORDING_STATE=1 - disable controls, show "Recording...", clear stale data. On RECORDING_STATE=0 - re-request track info via START_SESSION.

  Workaround: Disconnect and reconnect after recording complete.

- [ ] **P2: No visual indicator of playback position when paused**

  When audio paused, no word stays highlighted. User loses track of position in transcript.

  Fixes: keep last word highlighted, or add cursor/marker at pause position.

---

## Testing

### 2026-01-30

- [ ] SET_POSITION (seek) - slider drag sends position to TP-7, needs verification

### 2026-01-29

- [ ] TP-7 Stop command - may need protocol verification
- [ ] Double-stop reset - depends on position tracking
- [ ] Slider updates - needs POSITION_EVENT to work
- [ ] Prev/Next track - experimental, may need tuning

---

## Fixed

### 2026-01-30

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
- ElevenLabs CORS blocks mobile browsers - use OpenAI on mobile or check VPN
