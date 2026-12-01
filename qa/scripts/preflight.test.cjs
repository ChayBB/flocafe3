const assert = require('node:assert/strict');
const path = require('node:path');
const { inspectDatabasePath, run } = require('./preflight.cjs');

const workspace = path.resolve(__dirname, '../..');
const safe = path.join(workspace, 'qa', 'runtime', 'preflight-test', 'appdata', 'flo.db');
assert.equal(inspectDatabasePath(safe), true);
assert.equal(inspectDatabasePath(path.join(workspace, 'flo.db')), false);
assert.equal(inspectDatabasePath(path.join(workspace, 'qa', 'runtime-sibling', 'run', 'appdata', 'flo.db')), false);
assert.equal(inspectDatabasePath(safe.replace('preflight-test', 'preflight-test\\..\\alias')), false);
assert.equal(inspectDatabasePath('qa/runtime/preflight-test/appdata/flo.db'), false);
assert.equal(run([]).failedCheck, 'explicit-qa-mode');
assert.equal(run(['--qa', path.join(workspace, 'flo.db')]).failedCheck, 'canonical-database-path');
console.log('Read-only Phase 3 preflight rejection checks passed.');
