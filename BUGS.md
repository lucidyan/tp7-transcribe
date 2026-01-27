# TP-7 Transcriber - Bug Report

## Critical Bugs

### 1. Stop Button Not Working
- **Issue**: TP-7 stop button doesn't stop playback
- **Expected**: Should send STOP_PLAYBACK command to device

### 2. Double-Stop Reset Broken
- **Issue**: Pressing stop when already stopped doesn't reset to start
- **Expected**: Double-stop should seek to position 0

### 3. Slider Not Working
- **Issue**: TP-7 playback slider doesn't update or respond
- **Expected**: Should show current position and allow seeking

### 4. Duration Unknown
- **Issue**: Duration shows "--:--" or "unknown"
- **Expected**: Should parse from TRACK_EVENT (sample_rate, num_frames)

### 5. No Transfer Progress %
- **Issue**: Progress bar during transfer doesn't show percentage
- **Expected**: Show "Transferring: 45%" in log or UI

### 6. Progress Bar Not Reset
- **Issue**: After transfer, progress bar stays at ~95%, not reset
- **Expected**: Reset to 0 after transfer, or show 100% then reset

### 7. Transcribe Not Interactive
- **Issue**: Transcribe button/process not working
- **Expected**: Should call Whisper API and show results

### 8. Transcription Display Broken
- **Issue**: Transcription text not displaying properly
- **Expected**: Show transcribed text with clickable words

### 9. No Sound in Bluefy (iOS)
- **Issue**: Audio doesn't play in Bluefy browser on iOS
- **Expected**: AudioContext created on user gesture, sound plays

## Root Causes to Investigate

1. Check tp7Stop() function - is command being sent?
2. Check tp7CurrentPosition tracking
3. Check TRACK_EVENT parsing for duration extraction
4. Check progress bar updates during transfer vs transcribe
5. Check displayTranscription() function
6. Check iOS AudioContext creation timing
