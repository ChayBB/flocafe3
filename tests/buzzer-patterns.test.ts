/**
 * Kitchen buzzer rhythms: the registry timings, the bytes each tone sends, and the per-printer player
 * (tone start times, no overlap, one follow-up run for a burst, repeated events ignored, failures stop).
 */
import assert from 'node:assert/strict';
import {
  BUZZER_PATTERNS,
  buzzerPatternDurationMs,
  buzzerPatternTones,
  findBuzzerPattern,
} from '../shared/buzzer-patterns';
import {
  buzzerToneBytes,
  createBuzzerPlayer,
  printerBuzzerSupport,
  printerUsesBuzzerPattern,
} from '../main/printers/buzzer';

const SPEC: Record<string, { timings: number[]; total: number }> = {
  kot_pattern_06: { timings: [200, 200, 200, 250, 1000, 300, 200, 200, 200], total: 2750 },
  kot_pattern_07: { timings: [200, 250, 1000, 250, 200, 250, 1000], total: 3150 },
  kot_pattern_08: {
    timings: [200, 150, 200, 950, 200, 150, 200, 950, 200, 150, 200],
    total: 3550,
  },
  kot_pattern_09: {
    timings: [150, 150, 150, 150, 150, 150, 700, 1000, 150, 150, 150, 150, 150, 150, 700],
    total: 4200,
  },
  kot_pattern_10: {
    timings: [250, 750, 250, 750, 150, 150, 150, 150, 150, 250, 1500],
    total: 4500,
  },
};

const network = (extra: Record<string, unknown> = {}) => ({
  id: 'kitchen',
  connection_type: 'network',
  ip_address: '192.0.2.10',
  port: 9100,
  beep_before_print: 'buzzer',
  beep_pattern: 'kot_pattern_09',
  ...extra,
});

function virtualClock() {
  let time = 0;
  return {
    now: () => time,
    wait: async (ms: number, signal: AbortSignal) => {
      if (ms > 0 && !signal.aborted) time += ms;
      await Promise.resolve();
    },
    advance: (ms: number) => {
      time += ms;
    },
  };
}

async function settle(player: ReturnType<typeof createBuzzerPlayer>, printer: object) {
  for (let i = 0; i < 5; i++) await player.idle(printer);
}

async function main() {
  assert.deepEqual(
    BUZZER_PATTERNS.map((pattern) => pattern.id),
    Object.keys(SPEC),
    'patterns 6 to 10 exist in order',
  );
  for (const pattern of BUZZER_PATTERNS) {
    assert.deepEqual([...pattern.timings], SPEC[pattern.id].timings, `${pattern.id} timings`);
    assert.equal(buzzerPatternDurationMs(pattern), SPEC[pattern.id].total, `${pattern.id} total`);
    assert.ok(buzzerPatternDurationMs(pattern) > 2000, `${pattern.id} lasts over 2 seconds`);
    assert.equal(pattern.timings.length % 2, 1, `${pattern.id} starts and ends with a sound`);
  }
  assert.equal(findBuzzerPattern('kot_pattern_09')?.recommended, true, 'pattern 9 is recommended');
  assert.equal(BUZZER_PATTERNS.filter((pattern) => pattern.recommended).length, 1);
  assert.equal(findBuzzerPattern('loud'), undefined, 'an unknown id is not a pattern');
  assert.deepEqual(
    buzzerPatternTones(findBuzzerPattern('kot_pattern_06')!),
    [
      { startMs: 0, durationMs: 200 },
      { startMs: 400, durationMs: 200 },
      { startMs: 850, durationMs: 1000 },
      { startMs: 2150, durationMs: 200 },
      { startMs: 2550, durationMs: 200 },
    ],
    'pattern 6 tones start where the timings say',
  );

  assert.equal(buzzerToneBytes('buzzer', 1000).toString('hex'), '1b42011e', 'built-in tone');
  assert.equal(buzzerToneBytes('drawer_pin5', 200).toString('hex'), '1b70016401', 'pin 5, 200 ms');
  assert.equal(
    buzzerToneBytes('drawer_pin2', 1000).toString('hex'),
    '1b7000ff011b7000f501',
    'a 1 s drawer tone is a 510 ms pulse and a 490 ms pulse',
  );
  assert.equal(buzzerToneBytes('off', 200).length, 0, 'no output, no bytes');

  assert.equal(printerBuzzerSupport(network()), 'pattern', 'network printers time rhythms');
  assert.equal(printerBuzzerSupport(network({ connection_type: 'usb' })), 'legacy');
  assert.equal(printerBuzzerSupport(network({ beep_before_print: 'off' })), 'none');
  assert.equal(printerUsesBuzzerPattern(network()), true);
  assert.equal(printerUsesBuzzerPattern(network({ beep_pattern: null })), false);
  assert.equal(printerUsesBuzzerPattern(network({ connection_type: 'usb' })), false);

  for (const id of Object.keys(SPEC)) {
    const clock = virtualClock();
    const sent: number[] = [];
    const player = createBuzzerPlayer({
      now: clock.now,
      wait: clock.wait,
      send: async () => {
        sent.push(clock.now());
        return { ok: true };
      },
    });
    const printer = network({ beep_pattern: id });
    assert.equal(player.play(printer, id), 'started');
    await settle(player, printer);
    assert.deepEqual(
      sent,
      buzzerPatternTones(findBuzzerPattern(id)!).map((tone) => tone.startMs),
      `${id} sends each tone at its start time`,
    );
    assert.equal(clock.now(), SPEC[id].total, `${id} holds the printer for its full length`);
  }

  {
    const clock = virtualClock();
    const sent: number[] = [];
    let active = 0;
    let maxActive = 0;
    const player = createBuzzerPlayer({
      now: clock.now,
      wait: clock.wait,
      send: async () => {
        active++;
        maxActive = Math.max(maxActive, active);
        sent.push(clock.now());
        await Promise.resolve();
        active--;
        return { ok: true };
      },
    });
    const printer = network();
    const tones = buzzerPatternTones(findBuzzerPattern('kot_pattern_09')!).length;
    for (const burst of [20, 50, 100]) {
      sent.length = 0;
      const outcomes = Array.from({ length: burst }, (_, index) =>
        player.play(printer, 'kot_pattern_09', `burst-${burst}-${index}`),
      );
      assert.equal(outcomes[0], 'started', `${burst} tickets: the first starts a rhythm`);
      assert.ok(
        outcomes.slice(1).every((outcome) => outcome === 'queued'),
        `${burst} tickets: the rest join one follow-up run`,
      );
      await settle(player, printer);
      assert.equal(sent.length, tones * 2, `${burst} tickets sound the rhythm exactly twice`);
      assert.equal(maxActive, 1, 'tones never overlap on one printer');
    }
    assert.equal(player.play(printer, 'kot_pattern_09', 'burst-20-0'), 'duplicate');
    assert.equal(player.isPlaying(printer), false, 'a repeated event plays nothing');
  }

  {
    const clock = virtualClock();
    let calls = 0;
    const player = createBuzzerPlayer({
      now: clock.now,
      wait: clock.wait,
      send: async () => {
        calls++;
        return { ok: false, detail: 'printer offline' };
      },
    });
    const printer = network();
    player.play(printer, 'kot_pattern_09', 'offline-1');
    await settle(player, printer);
    assert.equal(calls, 1, 'an offline printer ends the rhythm after the first failed tone');
    assert.equal(player.play(printer, 'kot_pattern_09', 'offline-1'), 'duplicate');
  }

  {
    const clock = virtualClock();
    let calls = 0;
    const player = createBuzzerPlayer({
      now: clock.now,
      wait: clock.wait,
      send: async () => {
        calls++;
        throw new Error('socket closed');
      },
    });
    const printer = network();
    player.play(printer, 'kot_pattern_06');
    await settle(player, printer);
    assert.equal(calls, 1, 'a thrown send error stops the rhythm without escaping');
  }

  {
    let calls = 0;
    const player = createBuzzerPlayer({
      send: async () => {
        calls++;
        return { ok: true };
      },
    });
    assert.equal(player.play(network({ connection_type: 'usb' }), 'kot_pattern_09'), 'unsupported');
    assert.equal(
      player.play(network({ beep_before_print: 'off' }), 'kot_pattern_09'),
      'unsupported',
    );
    assert.equal(player.play(network(), 'loud'), 'unsupported');
    assert.equal(calls, 0, 'unsupported printers receive no buzzer bytes');

    const printer = network();
    assert.equal(player.play(printer, 'kot_pattern_10'), 'started');
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(player.stop(printer), true, 'a playing rhythm can be stopped');
    await player.idle(printer);
    assert.equal(calls, 1, 'stopping sends no further tones');
    assert.equal(player.isPlaying(printer), false);
  }

  console.log('Buzzer patterns: all checks passed.');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
