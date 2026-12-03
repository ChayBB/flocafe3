/** Typed table ranges on the staff profile: numbered runs, exact names, and ranges rebuilt from choices. */
import assert from 'node:assert/strict';
import {
  packTableTabs,
  tableRuns,
  tableTabLabel,
  tableNamesBetween,
  neighbourRanges,
  resolveTableRange,
  tablesToRanges,
} from '../frontend/src/lib/table-ranges';

const tables = ['9', '10', '11', '15', '16', '17', '19', 'VIP', 'Bar 1'].map((label) => ({
  id: `t-${label}`,
  label,
}));
const labels = (list: { label: string }[]) => list.map((table) => table.label);

assert.deepEqual(labels(resolveTableRange({ from: '15', to: '16' }, tables)), ['15', '16']);
assert.deepEqual(labels(resolveTableRange({ from: '17', to: '15' }, tables)), ['15', '16', '17']);
assert.deepEqual(labels(resolveTableRange({ from: '17', to: '19' }, tables)), ['17', '19']);
assert.deepEqual(labels(resolveTableRange({ from: '10', to: '' }, tables)), ['10']);
assert.deepEqual(labels(resolveTableRange({ from: 'VIP', to: 'VIP' }, tables)), ['VIP']);
assert.deepEqual(labels(resolveTableRange({ from: 'VIP', to: '15' }, tables)), []);
assert.deepEqual(labels(resolveTableRange({ from: '30', to: '40' }, tables)), []);
assert.deepEqual(labels(resolveTableRange({ from: ' ', to: '' }, tables)), []);

const pick = (...names: string[]) => tables.filter((table) => names.includes(table.label));
assert.deepEqual(tablesToRanges(pick('15', '16'), tables), [{ from: '15', to: '16' }]);
assert.deepEqual(tablesToRanges(pick('9', '10', '11', '17', '19'), tables), [
  { from: '9', to: '11' },
  { from: '17', to: '19' },
]);
assert.deepEqual(tablesToRanges(pick('15', '17'), tables), [
  { from: '15', to: '15' },
  { from: '17', to: '17' },
]);
assert.deepEqual(tablesToRanges(pick('VIP', '19'), tables), [
  { from: '19', to: '19' },
  { from: 'VIP', to: 'VIP' },
]);
assert.deepEqual(tablesToRanges([], tables), []);

assert.deepEqual(neighbourRanges(pick('15', '16'), tables), {
  before: { from: '10', to: '11' },
  after: { from: '17', to: '19' },
});
assert.deepEqual(neighbourRanges(pick('9'), tables), {
  before: null,
  after: { from: '10', to: '10' },
});
assert.deepEqual(neighbourRanges([], tables), { before: null, after: null });

console.log('table-ranges: ok');

const numbered = Array.from({ length: 20 }, (_, i) => ({ id: `n-${i + 1}`, label: String(i + 1) }));
const named = (...names: number[]) =>
  numbered.filter((table) => names.includes(Number(table.label)));
assert.deepEqual(tableRuns(named(11, 14, 17, 18), numbered).map(labels), [
  ['11'],
  ['14'],
  ['17', '18'],
]);
assert.deepEqual(tableRuns(named(1, 2), numbered).map(labels), [['1', '2']]);
assert.deepEqual(tableRuns([], numbered), []);
const backupRuns = tableRuns(named(1, 2, 3, 8, 9, 10, 15, 16, 17), numbered);
const oneTab = packTableTabs(backupRuns);
assert.equal(oneTab.length, 1);
assert.equal(tableTabLabel(oneTab[0]), '1–3, 8–10, 15–17');
const twelve = packTableTabs(tableRuns(named(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12), numbered));
assert.deepEqual(
  twelve.map((tab) => tableTabLabel(tab)),
  ['1–6', '7–12'],
);
const mixed = packTableTabs(tableRuns(named(1, 2, 3, 4, 5, 6, 7, 9, 11, 12, 13, 14), numbered));
assert.deepEqual(
  mixed.map((tab) => tableTabLabel(tab)),
  ['1–7, 9', '11–14'],
);
assert.equal(tableTabLabel([[{ id: 'x', label: '5' }]]), '5');

assert.deepEqual(tableNamesBetween('1', '10'), ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10']);
assert.deepEqual(tableNamesBetween('B1', 'B7'), ['B1', 'B2', 'B3', 'B4', 'B5', 'B6', 'B7']);
assert.deepEqual(tableNamesBetween('B1', '3'), ['B1', 'B2', 'B3']);
assert.deepEqual(tableNamesBetween('b8', 'B10'), ['b8', 'b9', 'b10']);
assert.deepEqual(tableNamesBetween('A08', 'A11'), ['A08', 'A09', 'A10', 'A11']);
assert.deepEqual(tableNamesBetween('VIP 1', 'VIP 2'), ['VIP 1', 'VIP 2']);
assert.deepEqual(tableNamesBetween('1A', '3A'), ['1A', '2A', '3A']);
assert.equal(tableNamesBetween('A1', 'B3'), null);
assert.equal(tableNamesBetween('B7', 'B1'), null);
assert.equal(tableNamesBetween('VIP', 'Bar'), null);
assert.equal(tableNamesBetween('B1', 'B200'), null);

const lettered = ['A1', 'A2', 'B1', 'B2', 'B3', 'B5', 'B10', '1', '2'].map((label) => ({
  id: `l-${label}`,
  label,
}));
assert.deepEqual(labels(resolveTableRange({ from: 'B1', to: 'B3' }, lettered)), ['B1', 'B2', 'B3']);
assert.deepEqual(labels(resolveTableRange({ from: 'b2', to: '5' }, lettered)), ['B2', 'B3', 'B5']);
assert.deepEqual(labels(resolveTableRange({ from: 'B1', to: 'B10' }, lettered)), [
  'B1',
  'B2',
  'B3',
  'B5',
  'B10',
]);
assert.deepEqual(labels(resolveTableRange({ from: 'B2', to: '' }, lettered)), ['B2']);
assert.deepEqual(labels(resolveTableRange({ from: 'A1', to: 'B3' }, lettered)), []);
assert.deepEqual(labels(resolveTableRange({ from: '1', to: '2' }, lettered)), ['1', '2']);
const pickLettered = (...names: string[]) =>
  lettered.filter((table) => names.includes(table.label));
assert.deepEqual(tablesToRanges(pickLettered('A1', 'A2', 'B1', 'B2', 'B3', '1'), lettered), [
  { from: '1', to: '1' },
  { from: 'A1', to: 'A2' },
  { from: 'B1', to: 'B3' },
]);
