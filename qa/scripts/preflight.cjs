const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const workspace = path.resolve(__dirname, '../..');
const runtime = path.join(workspace, 'qa', 'runtime');
const ports = [31641, 31642, 31643];

function inspectDatabasePath(input) {
  if (!input || !path.isAbsolute(input) || path.normalize(input) !== input) return false;
  const relative = path.relative(runtime, input);
  if (!/^[a-z0-9_-]+[\\/]appdata[\\/]flo\.db$/i.test(relative)) return false;
  if (path.resolve(runtime, relative) !== input) return false;

  // Compare each existing ancestor against its final path. Checking only the
  // database would miss a junction whose child does not exist yet.
  for (let current = input; ; current = path.dirname(current)) {
    try {
      const entry = fs.lstatSync(current);
      if (entry.isSymbolicLink() || fs.realpathSync.native(current) !== current) return false;
      if (current !== input && !entry.isDirectory()) return false;
      if (current === input && (!entry.isFile() || entry.nlink !== 1)) return false;
    } catch (error) {
      if (error.code !== 'ENOENT') return false;
    }
    if (current === path.dirname(current)) return true;
  }
}

function inspectPortSnapshot() {
  const netstat = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'netstat.exe');
  const output = execFileSync(netstat, ['-ano', '-p', 'tcp'], { encoding: 'utf8', timeout: 5000 });
  const localPorts = output.split(/\r?\n/).flatMap((line) => {
    const match = /^\s*TCP\s+\S+:(\d+)\s+/i.exec(line);
    return match ? [Number(match[1])] : [];
  });
  return ports.filter((port) => localPorts.includes(port));
}

function run(args) {
  const checks = [];
  function check(name, pass, detail) {
    checks.push({ name, result: pass ? 'PASS' : 'BLOCKED', detail });
    if (pass) return;
    throw new Error(name);
  }
  const result = { status: 'BLOCKED', checks };
  try {
    const [mode, database] = args;
    check('explicit-qa-mode', mode === '--qa' && args.length === 2, 'Required syntax is --qa <absolute QA database path>.');
    check('canonical-database-path', inspectDatabasePath(database), 'Database must be qa/runtime/<run-id>/appdata/flo.db with canonical ancestors.');
    const occupied = inspectPortSnapshot();
    check('port-snapshot', occupied.length === 0, occupied.length ? `Occupied QA ports: ${occupied.join(', ')}` : 'No matching local sockets. Ports are not reserved.');
    check('runtime-containment', false, 'No approved launch adapter proving filesystem, network and printer containment is configured. Refusing to initialize or start FloCafe.');
  } catch (error) {
    result.failedCheck = error.message;
  }
  return result;
}

if (require.main === module) {
  console.log(JSON.stringify(run(process.argv.slice(2)), null, 2));
  process.exitCode = 1;
}

module.exports = { inspectDatabasePath, run };
