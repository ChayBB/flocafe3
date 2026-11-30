export const FONT_SCALE_MIN = 80;
export const FONT_SCALE_MAX = 200;
export const FONT_SCALE_STEP = 10;
export const DEFAULT_FONT_SCALE = 100;

export function isFontScale(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    value >= FONT_SCALE_MIN &&
    value <= FONT_SCALE_MAX &&
    value % FONT_SCALE_STEP === 0
  );
}
