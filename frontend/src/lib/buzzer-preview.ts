import { buzzerPatternDurationMs, buzzerPatternTones } from '@shared/buzzer-patterns';

const FREQUENCY_HZ = 2300;
const VOLUME = 0.4;
const FADE_S = 0.01;

let active: {
  context: AudioContext;
  timer: ReturnType<typeof setTimeout>;
  onEnd: () => void;
} | null = null;

/** Stops the preview that is playing, if any. */
export function stopBuzzerPreview() {
  if (!active) return;
  const { context, timer, onEnd } = active;
  active = null;
  clearTimeout(timer);
  void context.close().catch(() => undefined);
  onEnd();
}

/**
 * Plays a rhythm through the speaker as a 2300 Hz sine at 40 % volume with 10 ms fades. Only one
 * preview plays at a time; starting another stops the first.
 */
export function playBuzzerPreview(timings: readonly number[], onEnd: () => void) {
  stopBuzzerPreview();
  const context = new AudioContext();
  const gain = context.createGain();
  gain.gain.value = 0;
  gain.connect(context.destination);
  const oscillator = context.createOscillator();
  oscillator.type = 'sine';
  oscillator.frequency.value = FREQUENCY_HZ;
  oscillator.connect(gain);
  const start = context.currentTime + 0.05;
  for (const tone of buzzerPatternTones({ timings })) {
    const on = start + tone.startMs / 1000;
    const off = on + tone.durationMs / 1000;
    const fade = Math.min(FADE_S, tone.durationMs / 2000);
    gain.gain.setValueAtTime(0, on);
    gain.gain.linearRampToValueAtTime(VOLUME, on + fade);
    gain.gain.setValueAtTime(VOLUME, off - fade);
    gain.gain.linearRampToValueAtTime(0, off);
  }
  const totalMs = buzzerPatternDurationMs({ timings });
  oscillator.start(start);
  oscillator.stop(start + totalMs / 1000 + 0.05);
  const timer = setTimeout(stopBuzzerPreview, totalMs + 150);
  active = { context, timer, onEnd };
}
