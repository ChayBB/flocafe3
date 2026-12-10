/**
 * Kitchen buzzer rhythms. Timings are milliseconds, starting with a sound and alternating
 * sound/silence. Add a rhythm here and the printer form, the preview, and the printer all pick it up.
 */
export interface BuzzerPattern {
  id: string;
  number: number;
  timings: readonly number[];
  recommended?: boolean;
}

export const BUZZER_PATTERNS: readonly BuzzerPattern[] = [
  { id: 'kot_pattern_06', number: 6, timings: [200, 200, 200, 250, 1000, 300, 200, 200, 200] },
  { id: 'kot_pattern_07', number: 7, timings: [200, 250, 1000, 250, 200, 250, 1000] },
  {
    id: 'kot_pattern_08',
    number: 8,
    timings: [200, 150, 200, 950, 200, 150, 200, 950, 200, 150, 200],
  },
  {
    id: 'kot_pattern_09',
    number: 9,
    timings: [150, 150, 150, 150, 150, 150, 700, 1000, 150, 150, 150, 150, 150, 150, 700],
    recommended: true,
  },
  {
    id: 'kot_pattern_10',
    number: 10,
    timings: [250, 750, 250, 750, 150, 150, 150, 150, 150, 250, 1500],
  },
];

export const BUZZER_PATTERN_IDS = BUZZER_PATTERNS.map((pattern) => pattern.id);

export function findBuzzerPattern(id: unknown): BuzzerPattern | undefined {
  return BUZZER_PATTERNS.find((pattern) => pattern.id === id);
}

export function buzzerPatternDurationMs(pattern: Pick<BuzzerPattern, 'timings'>): number {
  return pattern.timings.reduce((total, ms) => total + ms, 0);
}

/** Each sound as its start offset and length, in milliseconds from the start of the rhythm. */
export function buzzerPatternTones(
  pattern: Pick<BuzzerPattern, 'timings'>,
): { startMs: number; durationMs: number }[] {
  const tones: { startMs: number; durationMs: number }[] = [];
  let offset = 0;
  pattern.timings.forEach((ms, index) => {
    if (index % 2 === 0) tones.push({ startMs: offset, durationMs: ms });
    offset += ms;
  });
  return tones;
}
