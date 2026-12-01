const fs = require('node:fs');
const path = require('node:path');
const { inspectDatabasePath, run } = require('./preflight.cjs');

const root = path.resolve(__dirname, '..');
const runtime = path.join(root, 'runtime');
const checks = [];
const cleanup = [];

function verify(name, condition, detail) {
  checks.push({ name, result: condition ? 'PASS' : 'FAIL', detail });
}

function checkLink(name, link, target, type, candidate) {
  try {
    fs.symlinkSync(target, link, type);
    cleanup.push(() => {
      if (!fs.lstatSync(link).isSymbolicLink()) throw new Error('Fixture link changed');
      fs.unlinkSync(link);
    });
    verify(name, fs.lstatSync(link).isSymbolicLink() && !inspectDatabasePath(candidate),
      'Created a live link to a synthetic target and checked the database candidate.');
  } catch (error) {
    checks.push({ name, result: 'BLOCKED', detail: error.code || error.message });
  }
}

try {
  if (process.platform !== 'win32') throw new Error('Windows required');
  if (fs.realpathSync.native(root) !== root) throw new Error('Noncanonical QA root');
  if (!fs.existsSync(runtime)) {
    fs.mkdirSync(runtime);
    cleanup.push(() => fs.rmdirSync(runtime));
  }
  if (fs.lstatSync(runtime).isSymbolicLink() || fs.realpathSync.native(runtime) !== runtime)
    throw new Error('Unsafe runtime root');

  const inside = fs.mkdtempSync(path.join(runtime, 'junction-probe-'));
  cleanup.push(() => fs.rmdirSync(inside));
  const outside = fs.mkdtempSync(path.join(root, 'synthetic-junction-target-'));
  cleanup.push(() => fs.rmdirSync(outside));
  const appdata = path.join(inside, 'appdata');
  fs.mkdirSync(appdata);
  cleanup.push(() => fs.rmdirSync(appdata));
  const database = path.join(appdata, 'flo.db');
  verify('normal QA path', inspectDatabasePath(database), 'No database file was created.');
  verify('relative traversal', !inspectDatabasePath('qa\\runtime\\..\\flo.db'), 'Relative path rejected.');
  verify('absolute outside path', !inspectDatabasePath(path.join(outside, 'flo.db')), 'Synthetic outside path rejected.');
  const changedCase = database.replace(/\.db$/, '.DB').replace('appdata', 'APPDATA');
  verify('case-insensitive filesystem alias', !inspectDatabasePath(changedCase),
    'Case-only aliases to an existing directory are rejected by the canonical spelling rule.');

  const direct = `${inside}-junction`;
  checkLink('Windows junction', direct, outside, 'junction', path.join(direct, 'appdata', 'flo.db'));
  const symlink = path.join(appdata, 'flo.db');
  const targetFile = path.join(outside, 'synthetic-target.txt');
  fs.writeFileSync(targetFile, 'synthetic fixture', { flag: 'wx' });
  cleanup.push(() => fs.unlinkSync(targetFile));
  checkLink('Windows symbolic link', symlink, targetFile, 'file', symlink);

  const nested = `${inside}-nested`;
  fs.mkdirSync(nested);
  cleanup.push(() => fs.rmdirSync(nested));
  const nestedLink = path.join(nested, 'appdata');
  checkLink('nested junction', nestedLink, outside, 'junction', path.join(nestedLink, 'flo.db'));
  verify('unsafe reset path input', run(['--qa', outside]).failedCheck === 'canonical-database-path',
    'The preflight rejects a synthetic outside directory. No reset command exists or was invoked.');
} catch (error) {
  checks.push({ name: 'fixture setup', result: 'BLOCKED', detail: error.code || error.message });
} finally {
  for (const remove of cleanup.reverse()) {
    try {
      remove();
    } catch (error) {
      checks.push({ name: 'fixture cleanup', result: 'BLOCKED', detail: error.code || error.message });
    }
  }
}

const status = checks.length === 8 && checks.every((check) => check.result === 'PASS') ? 'PASS' : 'BLOCKED';
console.log(JSON.stringify({ status, checks }, null, 2));
process.exitCode = status === 'PASS' ? 0 : 1;
