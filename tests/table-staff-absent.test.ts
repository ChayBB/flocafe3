/** Staff marked absent drop out of the zone board and re-zone preview as owner and as backup. */
import assert from 'node:assert/strict';
import { withoutAbsentStaff } from '../frontend/src/lib/table-staff';

const tables = [
  { id: 't2', name: '2', owner_user_id: 'chim', owner_name: 'Chim', backup_user_id: 'mai' },
  { id: 't9', name: '9', owner_user_id: 'june', owner_name: 'June', backup_user_id: 'chim' },
  { id: 't17', name: '17', owner_user_id: 'pipo', owner_name: 'Pipo', backup_user_id: 'nana' },
  { id: 't20', name: '20', owner_user_id: null, owner_name: null, backup_user_id: null },
];
const present = new Set(['mai', 'june', 'pipo', 'nana']);

const result = withoutAbsentStaff(tables, present);
assert.deepEqual(result[0], {
  id: 't2',
  name: '2',
  owner_user_id: null,
  owner_name: null,
  backup_user_id: 'mai',
});
assert.deepEqual(result[1], {
  id: 't9',
  name: '9',
  owner_user_id: 'june',
  owner_name: 'June',
  backup_user_id: null,
});
assert.equal(result[2], tables[2], 'tables staffed by present staff are passed through untouched');
assert.equal(result[3], tables[3]);
assert.equal(tables[0].owner_user_id, 'chim', 'the saved assignment is not mutated');

const nobody = withoutAbsentStaff(tables, new Set());
assert.ok(nobody.every((table) => !table.owner_user_id && !table.backup_user_id));

console.log('table-staff-absent: ok');
