# TP-7 Transcriber - Bug Status

## Fixed

1. **Progress bar not resetting** - Now resets to 0 after decode
2. **No transfer %** - Shows percentage during transfer
3. **Button states** - Transfer shows "Transferred" when complete
4. **Buttons too small** - Transport buttons now 64px
5. **Scroll issues** - Added `-webkit-overflow-scrolling: touch`
6. **Button text** - Shows "Transferring..." and "Transcribing..." during ops

## Added

- **Prev/Next track buttons** - Seeks to end to trigger track change
- **Cleaner code** - Rewrote app.js for clarity

## Still Testing

1. **TP-7 Stop command** - May need protocol verification
2. **Double-stop reset** - Depends on position tracking
3. **Slider updates** - Needs POSITION_EVENT to work
4. **Prev/Next track** - Experimental, may need tuning

## Fixed in Latest

- **Duration from TRACK_EVENT** - Now parses num_frames (7-bit encoded) from metadata bytes 5-8
- **iOS audio playback** - Uses HTMLAudioElement for better iOS/Bluefy compatibility
- **iOS timeline touch** - Added touchstart/touchmove handlers
- **Word highlighting** - Words now highlight during playback and are clickable
- **TP-7 position updates** - Improved POSITION_EVENT parsing with clean byte collection
- **TP-7 slider touch** - Added touch handlers for iOS slider interaction

## Notes

- Duration comes from: a) TRACK_EVENT metadata (num_frames at bytes 5-8), b) decoded audio sample count
- Audio resampled to native sample rate (44.1kHz/48kHz) for iOS AudioContext
- Slider requires tp7FileDuration > 0 to work
