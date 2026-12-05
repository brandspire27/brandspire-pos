// A short high/low ring with a smooth ramp to avoid pops through headphones.
export function playAccessAlertRing(context: AudioContext): () => void {
  const start = context.currentTime + 0.025;
  const notes = [
    { delay: 0, frequency: 880 }, { delay: 0.16, frequency: 1175 },
    { delay: 0.50, frequency: 880 }, { delay: 0.66, frequency: 1175 }
  ].map(({ delay, frequency }) => {
    const oscillator = context.createOscillator();
    const volume = context.createGain();
    const begin = start + delay;
    oscillator.frequency.value = frequency;
    volume.gain.setValueAtTime(0.001, begin);
    volume.gain.exponentialRampToValueAtTime(0.3, begin + 0.02);
    volume.gain.exponentialRampToValueAtTime(0.001, begin + 0.14);
    oscillator.connect(volume).connect(context.destination);
    oscillator.onended = () => { oscillator.disconnect(); volume.disconnect(); };
    oscillator.start(begin);
    oscillator.stop(begin + 0.15);
    return oscillator;
  });
  return () => {
    for (const note of notes) {
      note.disconnect();
      note.stop();
    }
  };
}

export function vibrateAccessAlert() {
  if (typeof navigator.vibrate !== 'function' || document.hidden) return false;
  return navigator.vibrate([200, 100, 220, 150, 360]);
}

export function desktopAlertsSupported() {
  return window.isSecureContext && typeof Notification !== 'undefined';
}
