import {
  buzzerPatternDurationMs,
  buzzerPatternTones,
  findBuzzerPattern,
  type BuzzerPattern,
} from '../../shared/buzzer-patterns';

export interface BuzzerPrinter {
  id?: string | null;
  connection_type?: string | null;
  ip_address?: string | null;
  port?: number | null;
  beep_before_print?: string | null;
  beep_pattern?: string | null;
}

/**
 * pattern: the host times each tone as its own job (network printers only).
 * legacy: the printer sounds its 1- or 2-beep burst before the ticket; a spooled USB job cannot be timed.
 * none: no buzzer output is configured.
 */
export type BuzzerSupport = 'pattern' | 'legacy' | 'none';

export function printerBuzzerSupport(printer: BuzzerPrinter | null | undefined): BuzzerSupport {
  const mode = printer?.beep_before_print;
  if (mode !== 'buzzer' && mode !== 'drawer_pin2' && mode !== 'drawer_pin5') return 'none';
  return printer?.connection_type === 'network' ? 'pattern' : 'legacy';
}

/** True when the printer plays a rhythm after each kitchen ticket instead of beeping before every print. */
export function printerUsesBuzzerPattern(printer: BuzzerPrinter | null | undefined): boolean {
  return (
    printerBuzzerSupport(printer) === 'pattern' && Boolean(findBuzzerPattern(printer?.beep_pattern))
  );
}

const DRAWER_PULSE_MAX_MS = 510;

/**
 * Bytes for one tone. A Bixolon built-in buzzer sounds one beep of its own length per ESC B and
 * ignores short durations, so the tone length cannot be set; only when each tone starts can.
 * ESC p drives a drawer-port buzzer in 2 ms units, up to 510 ms per pulse.
 */
export function buzzerToneBytes(mode: string | null | undefined, durationMs: number): Buffer {
  if (mode === 'buzzer') return Buffer.from([0x1b, 0x42, 0x01, 0x1e]);
  if (mode !== 'drawer_pin2' && mode !== 'drawer_pin5') return Buffer.alloc(0);
  const pin = mode === 'drawer_pin5' ? 0x01 : 0x00;
  const pulses: number[] = [];
  for (let left = Math.max(2, durationMs); left > 0; left -= DRAWER_PULSE_MAX_MS) {
    const units = Math.max(1, Math.min(255, Math.round(Math.min(left, DRAWER_PULSE_MAX_MS) / 2)));
    pulses.push(0x1b, 0x70, pin, units, 1);
  }
  return Buffer.from(pulses);
}

type Send = (
  printer: BuzzerPrinter,
  data: Buffer,
  signal: AbortSignal,
) => Promise<{ ok: boolean; detail?: string }>;
type Wait = (ms: number, signal: AbortSignal) => Promise<void>;

export type BuzzerPlayOutcome = 'started' | 'queued' | 'duplicate' | 'unsupported';

interface PrinterBuzzerState {
  controller: AbortController;
  pending: BuzzerPattern | null;
  done: Promise<void>;
}

const RECENT_EVENT_LIMIT = 500;

const abortableWait: Wait = (ms, signal) =>
  new Promise((resolve) => {
    if (ms <= 0 || signal.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    }
    signal.addEventListener('abort', done, { once: true });
  });

/**
 * Plays buzzer rhythms one printer at a time. A rhythm requested while one is playing joins a single
 * follow-up run, a repeated event id is ignored, and a failed tone ends that run without retrying.
 */
export function createBuzzerPlayer(options: { send: Send; wait?: Wait; now?: () => number }) {
  const wait = options.wait ?? abortableWait;
  const now = options.now ?? (() => Date.now());
  const states = new Map<string, PrinterBuzzerState>();
  const recentEvents = new Set<string>();

  const keyOf = (printer: BuzzerPrinter) =>
    printer.id ? `id:${printer.id}` : `net:${printer.ip_address ?? ''}:${printer.port ?? ''}`;

  async function playOnce(printer: BuzzerPrinter, pattern: BuzzerPattern, signal: AbortSignal) {
    const started = now();
    for (const tone of buzzerPatternTones(pattern)) {
      await wait(tone.startMs - (now() - started), signal);
      if (signal.aborted) return;
      const result = await options
        .send(printer, buzzerToneBytes(printer.beep_before_print, tone.durationMs), signal)
        .catch((error: unknown) => ({ ok: false, detail: (error as Error)?.message }));
      if (!result.ok) {
        console.warn(`[Buzzer] tone failed, rhythm stopped: ${result.detail ?? 'unknown error'}`);
        return;
      }
    }
    await wait(buzzerPatternDurationMs(pattern) - (now() - started), signal);
  }

  function run(key: string, printer: BuzzerPrinter, pattern: BuzzerPattern) {
    const controller = new AbortController();
    const state: PrinterBuzzerState = { controller, pending: null, done: Promise.resolve() };
    states.set(key, state);
    state.done = (async () => {
      let next: BuzzerPattern | null = pattern;
      while (next && !controller.signal.aborted) {
        await playOnce(printer, next, controller.signal);
        next = state.pending;
        state.pending = null;
      }
    })().finally(() => {
      if (states.get(key) === state) states.delete(key);
    });
  }

  function play(
    printer: BuzzerPrinter,
    patternId: string | null | undefined,
    eventId?: string,
  ): BuzzerPlayOutcome {
    const pattern = findBuzzerPattern(patternId);
    if (!pattern || printerBuzzerSupport(printer) !== 'pattern') return 'unsupported';
    if (eventId) {
      if (recentEvents.has(eventId)) return 'duplicate';
      recentEvents.add(eventId);
      if (recentEvents.size > RECENT_EVENT_LIMIT) {
        recentEvents.delete(recentEvents.values().next().value as string);
      }
    }
    const key = keyOf(printer);
    const current = states.get(key);
    if (current) {
      current.pending = pattern;
      return 'queued';
    }
    run(key, printer, pattern);
    return 'started';
  }

  function stop(printer: BuzzerPrinter): boolean {
    const state = states.get(keyOf(printer));
    if (!state) return false;
    state.pending = null;
    state.controller.abort();
    return true;
  }

  function isPlaying(printer: BuzzerPrinter): boolean {
    return states.has(keyOf(printer));
  }

  async function idle(printer: BuzzerPrinter): Promise<void> {
    await states.get(keyOf(printer))?.done;
  }

  return { play, stop, isPlaying, idle };
}
