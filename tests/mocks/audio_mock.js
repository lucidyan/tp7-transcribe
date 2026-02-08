// Audio Mock for TP-7 Transcriber Tests
// =======================================
// Mocks window.Audio for headless Chromium (no real audio output).
// Exposes window.__audioMock for test control.

(function () {
  'use strict';

  const OriginalAudio = window.Audio;

  let currentInstance = null;

  class MockAudio {
    constructor(src) {
      this.src = src || '';
      this._currentTime = 0;
      this._duration = 1.0; // default duration
      this._paused = true;
      this._ended = false;
      this._volume = 1;
      this._playbackRate = 1;

      // Event callbacks
      this.onended = null;
      this.ontimeupdate = null;
      this.onloadeddata = null;
      this.oncanplay = null;
      this.onerror = null;
      this.onplay = null;
      this.onpause = null;

      this._listeners = {};
      this._interval = null;

      currentInstance = this;

      // Auto-fire loadeddata after a tick
      setTimeout(() => {
        if (this.onloadeddata) this.onloadeddata();
        if (this.oncanplay) this.oncanplay();
        this._fireEvent('loadeddata');
        this._fireEvent('canplay');
      }, 0);
    }

    get currentTime() { return this._currentTime; }
    set currentTime(v) {
      this._currentTime = v;
      if (this.ontimeupdate) this.ontimeupdate();
      this._fireEvent('timeupdate');
    }

    get duration() { return this._duration; }
    set duration(v) { this._duration = v; }

    get paused() { return this._paused; }
    get ended() { return this._ended; }
    get volume() { return this._volume; }
    set volume(v) { this._volume = v; }
    get playbackRate() { return this._playbackRate; }
    set playbackRate(v) { this._playbackRate = v; }

    play() {
      this._paused = false;
      this._ended = false;
      if (this.onplay) this.onplay();
      this._fireEvent('play');
      return Promise.resolve();
    }

    pause() {
      this._paused = true;
      if (this._interval) {
        clearInterval(this._interval);
        this._interval = null;
      }
      if (this.onpause) this.onpause();
      this._fireEvent('pause');
    }

    load() {}

    addEventListener(event, cb) {
      if (!this._listeners[event]) this._listeners[event] = [];
      this._listeners[event].push(cb);
    }

    removeEventListener(event, cb) {
      if (!this._listeners[event]) return;
      this._listeners[event] = this._listeners[event].filter(fn => fn !== cb);
    }

    _fireEvent(event) {
      (this._listeners[event] || []).forEach(fn => fn());
    }
  }

  window.Audio = MockAudio;

  window.__audioMock = {
    get currentInstance() { return currentInstance; },

    /** Simulate time update to a specific position */
    simulateTimeUpdate(seconds) {
      if (!currentInstance) return;
      currentInstance._currentTime = seconds;
      if (currentInstance.ontimeupdate) currentInstance.ontimeupdate();
      currentInstance._fireEvent('timeupdate');
    },

    /** Simulate playback ending */
    simulateEnded() {
      if (!currentInstance) return;
      currentInstance._paused = true;
      currentInstance._ended = true;
      if (currentInstance.onended) currentInstance.onended();
      currentInstance._fireEvent('ended');
    },

    /** Set duration on current instance */
    setDuration(seconds) {
      if (!currentInstance) return;
      currentInstance._duration = seconds;
    },

    reset() {
      currentInstance = null;
    }
  };

})();
