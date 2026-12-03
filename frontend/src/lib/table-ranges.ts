const PLAIN_INTEGER = /^\d+$/;

/** Plain integer table names collapse into runs ("01","2","3","7" -> "1-3, 7"); other names follow in natural order. */
export function formatTableRanges(names: readonly string[]): string {
  const numbers = [
    ...new Set(names.filter((name) => PLAIN_INTEGER.test(name)).map((name) => Number(name))),
  ].sort((a, b) => a - b);
  const others = [...new Set(names.filter((name) => !PLAIN_INTEGER.test(name)))].sort((a, b) =>
    a.localeCompare(b, undefined, { numeric: true }),
  );
  const runs: string[] = [];
  for (let i = 0; i < numbers.length;) {
    let end = i;
    while (end + 1 < numbers.length && numbers[end + 1] === numbers[end] + 1) end += 1;
    runs.push(end > i ? `${numbers[i]}-${numbers[end]}` : String(numbers[i]));
    i = end + 1;
  }
  return [...runs, ...others].join(', ');
}

export type TableRange = { from: string; to: string };
export type RangeTable = { id: string; label: string };

const LABELLED_NUMBER = /^(.*?)(\d{1,4})(\D*)$/;

/** "B12" -> label "b|" and number 12; "7" -> label "|" and 7; null when there is no number. */
function numberedLabel(value: string): { label: string; number: number } | null {
  const match = LABELLED_NUMBER.exec(value.trim());
  return match
    ? { label: `${match[1].toLowerCase()}|${match[3].toLowerCase()}`, number: Number(match[2]) }
    : null;
}

const byLabel = (a: RangeTable, b: RangeTable) =>
  a.label.localeCompare(b.label, undefined, { numeric: true });

/** Tables a typed range names: every numbered table from..to sharing the label (1-7, B1-B7, B1-7), or the one table named exactly. */
export function resolveTableRange<T extends RangeTable>(
  range: TableRange,
  tables: readonly T[],
): T[] {
  const from = range.from.trim();
  const to = range.to.trim() || from;
  if (!from) return [];
  const low = numberedLabel(from);
  const high = PLAIN_INTEGER.test(to) && low ? { ...low, number: Number(to) } : numberedLabel(to);
  if (low && high && low.label === high.label && (from !== to || low.label === '|')) {
    const [min, max] =
      low.number <= high.number ? [low.number, high.number] : [high.number, low.number];
    return tables
      .filter((table) => {
        const parts = numberedLabel(table.label);
        return parts?.label === low.label && parts.number >= min && parts.number <= max;
      })
      .sort(byLabel);
  }
  return from === to ? tables.filter((table) => table.label.trim() === from) : [];
}

/** The fewest ranges that cover `chosen`, merging tables that sit next to each other in `all`. */
export function tablesToRanges(
  chosen: readonly RangeTable[],
  all: readonly RangeTable[],
): TableRange[] {
  const picked = new Set(chosen.map((table) => table.id));
  const ranges: TableRange[] = [];
  let run: RangeTable[] = [];
  let runLabel: string | null = null;
  const flush = () => {
    if (run.length) ranges.push({ from: run[0].label, to: run[run.length - 1].label });
    run = [];
    runLabel = null;
  };
  for (const table of [...all].sort(byLabel)) {
    if (!picked.has(table.id)) {
      flush();
      continue;
    }
    const parts = numberedLabel(table.label);
    if (!parts) {
      flush();
      ranges.push({ from: table.label, to: table.label });
      continue;
    }
    if (runLabel !== null && runLabel !== parts.label) flush();
    runLabel = parts.label;
    run.push(table);
  }
  flush();
  return ranges;
}

/** The run of tables just before and just after `chosen` in table order, each as long as `chosen`. */
export function neighbourRanges(
  chosen: readonly RangeTable[],
  all: readonly RangeTable[],
): { before: TableRange | null; after: TableRange | null } {
  const sorted = [...all].sort(byLabel);
  const picked = new Set(chosen.map((table) => table.id));
  const indexes = sorted.flatMap((table, index) => (picked.has(table.id) ? [index] : []));
  if (!indexes.length) return { before: null, after: null };
  const size = indexes.length;
  const first = indexes[0];
  const last = indexes[indexes.length - 1];
  const asRange = (run: RangeTable[]) =>
    run.length ? { from: run[0].label, to: run[run.length - 1].label } : null;
  return {
    before: asRange(sorted.slice(Math.max(0, first - size), first)),
    after: asRange(sorted.slice(last + 1, last + 1 + size)),
  };
}

/** Each unbroken run of the chosen tables in table order; any other table ends a run. */
export function tableRuns<T extends RangeTable>(
  chosen: readonly RangeTable[],
  all: readonly T[],
): T[][] {
  const chosenIds = new Set(chosen.map((table) => table.id));
  const runs: T[][] = [];
  let run: T[] = [];
  for (const table of [...all].sort(byLabel)) {
    if (chosenIds.has(table.id)) {
      run.push(table);
      continue;
    }
    if (run.length) runs.push(run);
    run = [];
  }
  if (run.length) runs.push(run);
  return runs;
}

/** Runs packed in order into tabs of at most `max` tables; a longer run splits into even parts. */
export function packTableTabs<T>(runs: readonly T[][], max = 10): T[][][] {
  const tabs: T[][][] = [];
  let tab: T[][] = [];
  let size = 0;
  for (const run of runs) {
    const parts = Math.ceil(run.length / max);
    const partSize = Math.ceil(run.length / parts);
    for (let start = 0; start < run.length; start += partSize) {
      const part = run.slice(start, start + partSize);
      if (size > 0 && size + part.length > max) {
        tabs.push(tab);
        tab = [];
        size = 0;
      }
      tab.push(part);
      size += part.length;
    }
  }
  if (tab.length) tabs.push(tab);
  return tabs;
}

/** A tab's name from its runs: "1–3, 8–10, 15". */
export function tableTabLabel(runs: readonly RangeTable[][]): string {
  return runs
    .map((run) => [...new Set([run[0].label, run[run.length - 1].label])].join('–'))
    .join(', ');
}

const byNumber = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });

/** Zone names in table-number order: "2-5", "7-12", "11-12", "14-18". */
export function sortZoneNames(names: readonly string[]): string[] {
  return [...names].sort(byNumber);
}

/** The zone holding the highest-numbered active table, or null when there is none. */
export function zoneOfHighestTable(
  tables: readonly { name?: string; number?: string; floor?: string | null; is_active?: unknown }[],
): string | null {
  let top: { label: string; floor: string } | null = null;
  for (const table of tables) {
    const label = (table.name ?? table.number ?? '').trim();
    if (!label || table.is_active === false || table.is_active === 0) continue;
    if (!top || byNumber(label, top.label) > 0) top = { label, floor: table.floor?.trim() ?? '' };
  }
  return top ? top.floor : null;
}

const MAX_RANGE_TABLES = 100;

/** "19-25" names seven tables, 19 through 25. Anything else is a plain zone name. */
export function tableNamesForZone(zoneName: string): string[] | null {
  const match = /^\s*(\d{1,4})\s*[-–]\s*(\d{1,4})\s*$/.exec(zoneName);
  if (!match) return null;
  const from = Number(match[1]);
  const to = Number(match[2]);
  if (to < from || to - from + 1 > MAX_RANGE_TABLES) return null;
  return Array.from({ length: to - from + 1 }, (_, index) => String(from + index));
}

/** Tables from "from" to "to" sharing a label around the number: "1"-"10", "B1"-"B7", "A01"-"A12", "B1"-"7". */
export function tableNamesBetween(from: string, to: string): string[] | null {
  const start = LABELLED_NUMBER.exec(from.trim());
  const end = LABELLED_NUMBER.exec(to.trim());
  if (!start || !end) return null;
  const [, prefix, startDigits, suffix] = start;
  const sameLabel =
    (end[1] === '' && end[3] === '') ||
    (end[1].toLowerCase() === prefix.toLowerCase() &&
      end[3].toLowerCase() === suffix.toLowerCase());
  if (!sameLabel) return null;
  const low = Number(startDigits);
  const high = Number(end[2]);
  if (high < low || high - low + 1 > MAX_RANGE_TABLES) return null;
  const width = startDigits.startsWith('0') ? startDigits.length : 0;
  return Array.from(
    { length: high - low + 1 },
    (_, index) => `${prefix}${String(low + index).padStart(width, '0')}${suffix}`,
  );
}
