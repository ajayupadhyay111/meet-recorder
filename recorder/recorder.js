/**
 * recorder/recorder.js
 * ─────────────────────────────────────────────────────────────────────────────
 * MeetRecorder  – captures display + audio with MediaRecorder API.
 * Loaded as a content-script BEFORE content.js so the class is globally
 * available on window.MeetRecorder.
 * ─────────────────────────────────────────────────────────────────────────────
 */

(function () {
  'use strict';

  class MeetRecorder {
    constructor() {
      /** @type {MediaRecorder|null} */
      this.mediaRecorder = null;

      /** @type {Blob[]} – chunks collected during the session */
      this.recordedChunks = [];

      /** @type {MediaStream|null} – the composite stream being recorded */
      this.stream = null;

      /** @type {boolean} */
      this.isRecording = false;

      /** @type {number|null} – Date.now() at start */
      this.startTime = null;

      /** @type {AudioContext|null} */
      this._audioCtx = null;
    }

    // ── Public API ─────────────────────────────────────────────────────────

    /**
     * Prompt the user for screen-capture permission, wire up MediaRecorder,
     * and begin collecting data.
     * @returns {Promise<void>}
     */
    async startRecording() {
      if (this.isRecording) {
        console.warn('[MeetRecorder] Already recording – ignoring startRecording().');
        return;
      }

      // 1. Acquire display stream (video + optional system audio)
      let displayStream;
      try {
        displayStream = await navigator.mediaDevices.getDisplayMedia({
          video: {
            frameRate:   { ideal: 30, max: 60 },
            width:       { ideal: 1920 },
            height:      { ideal: 1080 }
          },
          audio: {
            // Request system / tab audio
            echoCancellation:  false,
            noiseSuppression:  false,
            autoGainControl:   false,
            sampleRate:        48000
          }
        });
      } catch (err) {
        // User cancelled or permission denied
        throw new Error('Screen capture cancelled or denied: ' + err.message);
      }

      // 2. Optionally acquire microphone audio and mix it with display audio
      let micStream = null;
      try {
        micStream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression:  true,
            sampleRate:        48000
          },
          video: false
        });
      } catch (_) {
        // Microphone unavailable – continue without it
        console.info('[MeetRecorder] Microphone unavailable, recording without mic audio.');
      }

      // 3. Build a composite stream
      this.stream = this._buildCompositeStream(displayStream, micStream);

      // 4. Listen for the user stopping the share via the browser's own UI
      const videoTrack = displayStream.getVideoTracks()[0];
      if (videoTrack) {
        videoTrack.addEventListener('ended', () => {
          if (this.isRecording) {
            console.info('[MeetRecorder] Share ended via browser UI – stopping recorder.');
            this.stopRecording();
          }
        });
      }

      // 5. Pick the best supported MIME type
      const mimeType = MeetRecorder._pickMimeType();
      console.info('[MeetRecorder] Using MIME type:', mimeType);

      // 6. Initialise MediaRecorder
      this.recordedChunks = [];
      try {
        this.mediaRecorder = new MediaRecorder(this.stream, {
          mimeType,
          videoBitsPerSecond: 3_000_000,   // 3 Mbps – good balance for Meet
          audioBitsPerSecond: 128_000       // 128 kbps
        });
      } catch (err) {
        // Fallback – let the browser pick its own defaults
        console.warn('[MeetRecorder] MediaRecorder options unsupported, using defaults:', err.message);
        this.mediaRecorder = new MediaRecorder(this.stream);
      }

      this.mediaRecorder.ondataavailable = (evt) => {
        if (evt.data && evt.data.size > 0) {
          this.recordedChunks.push(evt.data);
        }
      };

      this.mediaRecorder.onstop = () => this._saveRecording();

      this.mediaRecorder.onerror = (evt) => {
        console.error('[MeetRecorder] MediaRecorder error:', evt.error);
      };

      // Collect a chunk every second so we don't lose too much data on crash
      this.mediaRecorder.start(1000);
      this.isRecording = true;
      this.startTime   = Date.now();

      // Notify the background service-worker (badge update, etc.)
      chrome.runtime.sendMessage({ type: 'RECORDING_STARTED' }).catch(() => {});

      console.info('[MeetRecorder] Recording started.');
    }

    /**
     * Stop the recording; triggers onstop → _saveRecording().
     */
    stopRecording() {
      if (!this.isRecording) return;

      this.isRecording = false;

      if (this.mediaRecorder && this.mediaRecorder.state !== 'inactive') {
        this.mediaRecorder.stop();
      }

      // Release all tracks
      if (this.stream) {
        this.stream.getTracks().forEach((t) => t.stop());
        this.stream = null;
      }

      // Close AudioContext if we created one
      if (this._audioCtx) {
        this._audioCtx.close().catch(() => {});
        this._audioCtx = null;
      }

      chrome.runtime.sendMessage({ type: 'RECORDING_STOPPED' }).catch(() => {});
      console.info('[MeetRecorder] Recording stopped.');
    }

    /**
     * Human-readable elapsed time  HH:MM:SS
     * @returns {string}
     */
    getElapsedTime() {
      if (!this.startTime) return '00:00:00';
      const sec   = Math.floor((Date.now() - this.startTime) / 1000);
      const h     = Math.floor(sec / 3600);
      const m     = Math.floor((sec % 3600) / 60);
      const s     = sec % 60;
      const pad   = (n) => String(n).padStart(2, '0');
      return `${pad(h)}:${pad(m)}:${pad(s)}`;
    }

    // ── Private helpers ────────────────────────────────────────────────────

    /**
     * Combine display stream (video + optional audio) with optional mic stream
     * into a single MediaStream, using a Web Audio mixer.
     * @param {MediaStream} displayStream
     * @param {MediaStream|null} micStream
     * @returns {MediaStream}
     */
    _buildCompositeStream(displayStream, micStream) {
      const videoTracks = displayStream.getVideoTracks();

      const displayAudio = displayStream.getAudioTracks();
      const micAudio     = micStream ? micStream.getAudioTracks() : [];
      const hasAudio     = displayAudio.length > 0 || micAudio.length > 0;

      // If no audio mixing is needed, return display stream as-is
      if (!hasAudio || micAudio.length === 0) {
        return displayStream;
      }

      // Mix display audio + microphone via Web Audio API
      this._audioCtx       = new AudioContext();
      const destination   = this._audioCtx.createMediaStreamDestination();

      if (displayAudio.length > 0) {
        const src = this._audioCtx.createMediaStreamSource(new MediaStream(displayAudio));
        src.connect(destination);
      }

      if (micAudio.length > 0) {
        const src = this._audioCtx.createMediaStreamSource(new MediaStream(micAudio));
        src.connect(destination);
      }

      return new MediaStream([
        ...videoTracks,
        ...destination.stream.getAudioTracks()
      ]);
    }

    /**
     * Build a Blob from recorded chunks and trigger a browser download.
     */
    _saveRecording() {
      if (this.recordedChunks.length === 0) {
        console.warn('[MeetRecorder] No recorded data – nothing to save.');
        return;
      }

      const mimeType = this.mediaRecorder
        ? this.mediaRecorder.mimeType || 'video/webm'
        : 'video/webm';

      const blob     = new Blob(this.recordedChunks, { type: mimeType });
      const url      = URL.createObjectURL(blob);
      const filename = MeetRecorder._buildFilename();

      // Trigger download via a hidden anchor element
      const anchor       = document.createElement('a');
      anchor.style.display = 'none';
      anchor.href         = url;
      anchor.download     = filename;
      document.body.appendChild(anchor);
      anchor.click();

      // Clean up
      setTimeout(() => {
        document.body.removeChild(anchor);
        URL.revokeObjectURL(url);
      }, 200);

      this.recordedChunks = [];
      console.info('[MeetRecorder] Recording saved as:', filename);
    }

    /**
     * Select the best WebM codec available on this browser.
     * @returns {string}
     */
    static _pickMimeType() {
      const candidates = [
        'video/webm;codecs=vp9,opus',
        'video/webm;codecs=vp8,opus',
        'video/webm;codecs=h264,opus',
        'video/webm;codecs=vp9',
        'video/webm;codecs=vp8',
        'video/webm'
      ];
      for (const type of candidates) {
        if (MediaRecorder.isTypeSupported(type)) return type;
      }
      return 'video/webm';
    }

    /**
     * Generate filename:  meet-recording-YYYY-MM-DD-HH-MM.webm
     * @returns {string}
     */
    static _buildFilename() {
      const now = new Date();
      const pad = (n) => String(n).padStart(2, '0');
      const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
      const time = `${pad(now.getHours())}-${pad(now.getMinutes())}`;
      return `meet-recording-${date}-${time}.webm`;
    }
  }

  // Export to global scope so content.js can construct it
  window.MeetRecorder = MeetRecorder;

})();
