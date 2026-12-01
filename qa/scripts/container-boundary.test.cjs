const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, 'container-boundary.cjs'), 'utf8');
function rejects({ uid = 10001, mode = '1', readOnly = true, symlink = false, database, canonical = true } = {}) {
  let writes = 0;
  const fakeFs = {
    readFileSync: () => `overlay / overlay ${readOnly ? 'ro' : 'rw'},relatime 0 0`,
    existsSync: () => true,
    realpathSync: (value) => canonical ? value : '/outside',
    lstatSync: () => ({ isSymbolicLink: () => symlink }),
    mkdirSync: () => { writes++; throw new Error('Unexpected write'); },
  };
  const context = { module: { exports: {} }, process: {
    platform: 'linux', getuid: () => uid, env: { FLO_QA_MODE: mode, FLO_E2E_DB_PATH: database },
  }, require: (name) => name === 'node:fs' ? fakeFs : require(name) };
  vm.runInNewContext(source, context);
  assert.throws(() => context.module.exports.prepareRuntime());
  assert.equal(writes, 0);
}
rejects({ uid: 0 });
rejects({ mode: '0' });
rejects({ readOnly: false });
rejects({ symlink: true });
rejects({ canonical: false });
rejects({ database: '/production/flo.db' });
console.log('Container startup rejects six unsafe conditions before filesystem writes.');
