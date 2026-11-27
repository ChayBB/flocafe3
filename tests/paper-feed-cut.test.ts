/**
 * Feed and cut bytes for one printer job: each cut gets exactly one feed before it, no leftover
 * ESC d from the renderer, one cut command, and image payloads stay untouched.
 *
 * Usage: tsx --tsconfig tests/tsconfig.json -r ./tests/register-tsx.cjs tests/paper-feed-cut.test.ts
 */
import {
  DEFAULT_PRINTER_PAPER_CALIBRATION,
  applyPaperFeeds,
  dotsPerMmFromDpi,
  normalizePrinterPaperCalibration,
  type PrinterPaperCalibration,
} from '@print/paper-calibration';
import { assertEqualOrThrow, assertOrThrow } from './helpers/test-setup';

const ESC = 0x1b;
const GS = 0x1d;
const INIT = [ESC, 0x40];
const TEXT = [0x41, 0x42, 0x0a];
const FEED_5_LINES = [ESC, 0x64, 0x05];
const PARTIAL_CUT = [GS, 0x56, 0x42, 0x00];
const FULL_CUT = [GS, 0x56, 0x00];
const BIXOLON_DPM = dotsPerMmFromDpi(180);

function calibration(patch: Partial<PrinterPaperCalibration>): PrinterPaperCalibration {
  return normalizePrinterPaperCalibration({ ...DEFAULT_PRINTER_PAPER_CALIBRATION, ...patch });
}

function count(haystack: number[], needle: number[]): number {
  let found = 0;
  for (let i = 0; i + needle.length <= haystack.length; i += 1) {
    if (needle.every((byte, j) => haystack[i + j] === byte)) found += 1;
  }
  return found;
}

function run(data: number[], patch: Partial<PrinterPaperCalibration>, dpm = BIXOLON_DPM) {
  return Array.from(applyPaperFeeds(Uint8Array.from(data), calibration(patch), dpm));
}

const recommended = { cutFeedMode: 'custom', cutFeedMm: 5, bottomMarginMm: 0 } as const;

const ticket = [...INIT, ...TEXT, ...FEED_5_LINES, ...PARTIAL_CUT];
const fed = run(ticket, recommended);
assertEqualOrThrow(
  JSON.stringify(fed),
  JSON.stringify([...INIT, ...TEXT, ESC, 0x4a, 35, ...PARTIAL_CUT]),
  '5 mm before the cut at 180 DPI is one ESC J 35 replacing the renderer ESC d, then the cut',
);
assertEqualOrThrow(count(fed, [ESC, 0x64]), 0, 'no ESC d feed is left before a custom feed');
assertEqualOrThrow(count(fed, [GS, 0x56]), 1, 'the job keeps exactly one cut command');

const stacked = run([...INIT, ...TEXT, ...FEED_5_LINES, ...FEED_5_LINES, ...FULL_CUT], recommended);
assertEqualOrThrow(
  JSON.stringify(stacked),
  JSON.stringify([...INIT, ...TEXT, ESC, 0x4a, 35, ...FULL_CUT]),
  'a {FEED}{CUT} pair feeds only the custom amount, never the renderer feed on top of it',
);

const none = run(ticket, { cutFeedMode: 'custom', cutFeedMm: 0 });
assertEqualOrThrow(
  JSON.stringify(none),
  JSON.stringify([...INIT, ...TEXT, ...PARTIAL_CUT]),
  'a 0 mm custom feed sends the cut with no feed at all',
);

const untouched = Uint8Array.from(ticket);
assertOrThrow(
  applyPaperFeeds(untouched, DEFAULT_PRINTER_PAPER_CALIBRATION, BIXOLON_DPM) === untouched,
  'the printer default leaves the job bytes as rendered',
);

const after = run(ticket, { ...recommended, feedAfterCutMm: 3 });
assertEqualOrThrow(
  JSON.stringify(after.slice(-7)),
  JSON.stringify([...PARTIAL_CUT, ESC, 0x4a, 21]),
  'the feed after the cut follows the cut once: 3 mm is ESC J 21 at 180 DPI',
);
assertEqualOrThrow(count(after, [ESC, 0x4a]), 2, 'one feed before and one after the cut');

const bottom = run(ticket, { ...recommended, bottomMarginMm: 2 });
assertEqualOrThrow(
  JSON.stringify(bottom.slice(INIT.length + TEXT.length)),
  JSON.stringify([ESC, 0x4a, 14, ESC, 0x4a, 35, ...PARTIAL_CUT]),
  'the bottom margin comes once, before the feed and cut',
);

const noCut = run(ticket, { ...recommended, autoCut: false, feedAfterCutMm: 3 });
assertEqualOrThrow(count(noCut, [GS, 0x56]), 0, 'auto cut off sends no cut command');
assertEqualOrThrow(
  JSON.stringify(noCut.slice(INIT.length + TEXT.length)),
  JSON.stringify([ESC, 0x4a, 35]),
  'auto cut off still feeds the paper out but skips the feed after the cut',
);

const full = run(ticket, { ...recommended, cutMode: 'full' });
assertEqualOrThrow(
  JSON.stringify(full.slice(-4)),
  JSON.stringify([GS, 0x56, 0x41, 0x00]),
  'a full cut replaces the profile partial cut within the same feed-to-cutter function',
);

const raster = [GS, 0x76, 0x30, 0x00, 0x04, 0x00, 0x01, 0x00, GS, 0x56, 0x00, 0x00];
const withImage = run([...INIT, ...raster, ...FEED_5_LINES, ...PARTIAL_CUT], recommended);
assertEqualOrThrow(
  JSON.stringify(withImage.slice(INIT.length, INIT.length + raster.length)),
  JSON.stringify(raster),
  'cut-looking bytes inside an image payload are copied untouched',
);
assertEqualOrThrow(count(withImage, [ESC, 0x4a, 35]), 1, 'the image job is fed once');

const twoTickets = run(
  [
    ...INIT,
    ...TEXT,
    ...FEED_5_LINES,
    ...PARTIAL_CUT,
    ...INIT,
    ...TEXT,
    ...FEED_5_LINES,
    ...PARTIAL_CUT,
  ],
  recommended,
);
assertEqualOrThrow(count(twoTickets, [ESC, 0x4a, 35]), 2, 'each ticket in a job is fed once');
assertEqualOrThrow(count(twoTickets, [GS, 0x56]), 2, 'each ticket in a job is cut once');
assertEqualOrThrow(count(twoTickets, [ESC, 0x64]), 0, 'no ticket keeps a renderer feed');

console.log('paper feed and cut bytes: all assertions passed');
