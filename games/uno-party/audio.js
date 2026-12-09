(() => {
  "use strict";

  let audioContext = null;
  let enabled = true;

  function getAudioContext() {
    if (audioContext) {
      return audioContext;
    }

    const AudioContextConstructor = window.AudioContext || window.webkitAudioContext;

    if (!AudioContextConstructor) {
      return null;
    }

    try {
      audioContext = new AudioContextConstructor();
      return audioContext;
    } catch (error) {
      return null;
    }
  }

  function playTone(frequency, startOffset, duration, waveform, volume) {
    if (!enabled) {
      return;
    }

    const context = getAudioContext();

    if (!context) {
      return;
    }

    try {
      if (context.state === "suspended") {
        context.resume().catch(() => {});
      }

      const startTime = context.currentTime + startOffset;
      const oscillator = context.createOscillator();
      const gain = context.createGain();

      oscillator.type = waveform;
      oscillator.frequency.setValueAtTime(frequency, startTime);
      gain.gain.setValueAtTime(0.0001, startTime);
      gain.gain.exponentialRampToValueAtTime(volume, startTime + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

      oscillator.connect(gain);
      gain.connect(context.destination);
      oscillator.start(startTime);
      oscillator.stop(startTime + duration + 0.02);
    } catch (error) {
      // Audio failures should never interrupt the lobby.
    }
  }

  function setEnabled(value) {
    enabled = Boolean(value);
  }

  function tap() {
    playTone(640, 0, 0.075, "sine", 0.035);
  }

  function success() {
    playTone(523.25, 0, 0.11, "triangle", 0.045);
    playTone(783.99, 0.09, 0.16, "triangle", 0.04);
  }

  function error() {
    playTone(220, 0, 0.13, "triangle", 0.035);
    playTone(185, 0.1, 0.16, "triangle", 0.03);
  }

  function open() {
    playTone(392, 0, 0.08, "sine", 0.025);
    playTone(587.33, 0.07, 0.1, "sine", 0.025);
  }

  function close() {
    playTone(587.33, 0, 0.07, "sine", 0.022);
    playTone(392, 0.06, 0.09, "sine", 0.02);
  }

  window.GameAudio = Object.freeze({
    setEnabled,
    tap,
    success,
    error,
    open,
    close
  });
})();
