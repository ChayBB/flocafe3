const { execFileSync } = require('node:child_process');
const { randomBytes, createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const workspace = path.resolve(__dirname, '../..');
const profile = path.join(workspace, 'qa/config/playwright-seccomp.json');
const expectedProfileHash = 'cc3e61cabda6bbc1e53e54d27ba4d55a9d3be829b6dd1a596f4a7b31b1cc7849';
const name = `flocafe3-qa-browser-auth-${randomBytes(6).toString('hex')}`;
const volume = `${name}-results`;
const output = path.join(workspace, 'qa/reports/browser-auth', name);
const summaryFile = path.join(workspace, 'qa/reports/QA_BROWSER_AUTH_RESULTS.json');
const docker = (...args) => execFileSync('docker', ['--context', 'desktop-linux', ...args], {
  cwd: workspace, encoding: 'utf8', timeout: 180000, stdio: ['ignore', 'pipe', 'pipe'],
}).trim();
let created = false;
let passed = false;
try {
  if (process.argv.length !== 3 || process.argv[2] !== '--qa') throw new Error('Required: browser-runner.cjs --qa');
  if (createHash('sha256').update(fs.readFileSync(profile)).digest('hex') !== expectedProfileHash)
    throw new Error('Unexpected browser sandbox profile');
  execFileSync(process.execPath, ['qa/scripts/runtime.cjs', 'health'], { cwd: workspace, encoding: 'utf8' });
  const existing = docker('volume', 'ls', '--format', '{{.Name}}').split(/\s+/).includes(volume);
  if (existing) {
    const info = JSON.parse(docker('volume', 'inspect', volume))[0];
    if (info.Labels?.['flocafe.qa.browser'] !== 'auth' || info.Driver !== 'local' ||
      (info.Options && Object.keys(info.Options).length)) throw new Error('Unexpected browser results volume');
  } else docker('volume', 'create', '--label', 'flocafe.qa.browser=auth', volume);
  docker('create', '--pull=never', '--name', name, '--label', 'flocafe.qa.browser=auth',
    '--network', 'flocafe3-qa_qa_only', '--dns', '127.0.0.1', '--read-only', '--user', '10001:10001',
    '--cap-drop=ALL', '--cap-add=SYS_CHROOT', '--security-opt', 'no-new-privileges', '--security-opt', `seccomp=${profile}`,
    '--memory=1g', '--pids-limit=256', '--shm-size=256m', '--init',
    '--tmpfs', '/tmp:size=536870912,mode=1777,noexec,nosuid',
    '--mount', `type=volume,source=${volume},target=/qa/results`, 'flocafe3-qa-browser:auth');
  created = true;
  const info = JSON.parse(docker('inspect', name))[0];
  if (info.Config.User !== '10001:10001' || !info.HostConfig.ReadonlyRootfs || info.HostConfig.Privileged ||
    !info.HostConfig.CapDrop.includes('ALL') || Object.keys(info.HostConfig.PortBindings ?? {}).length ||
    JSON.stringify((info.HostConfig.CapAdd ?? []).map((capability) => capability.replace(/^CAP_/, ''))) !== JSON.stringify(['SYS_CHROOT']) ||
    Object.keys(info.NetworkSettings.Networks).join() !== 'flocafe3-qa_qa_only' ||
    info.Mounts.some((mount) => mount.Type !== 'volume' || mount.Name !== volume || mount.Destination !== '/qa/results'))
    throw new Error('Browser container boundary mismatch');
  try { console.log(docker('start', '--attach', name)); }
  catch (error) {
    console.log(error.stdout?.toString() || 'Browser run failed before producing stdout.');
    if (error.stderr) console.error(error.stderr.toString().slice(0, 8000));
  }
  fs.mkdirSync(output, { recursive: true });
  docker('cp', `${name}:/qa/results/.`, output);
  const result = JSON.parse(fs.readFileSync(path.join(output, 'auth-results.json'), 'utf8'));
  result.runtimeDatabase = JSON.parse(fs.readFileSync(path.join(workspace, 'qa/reports/QA_RUNTIME_RESULTS.json'), 'utf8')).database;
  result.runner = { name, imageId: info.Image, seccompSha256: expectedProfileHash, volume,
    addedCapability: 'SYS_CHROOT for Chromium namespace sandbox filesystem jail',
    evidenceDirectory: path.relative(workspace, output).replaceAll('\\', '/'), cleanup: 'PENDING' };
  fs.writeFileSync(path.join(output, 'auth-results.json'), JSON.stringify(result, null, 2) + '\n');
  passed = result.status === 'PASS';
} catch (error) {
  console.error(error.message.split('\n')[0]);
} finally {
  if (created) {
    const info = JSON.parse(docker('inspect', name))[0];
    if (info.Config.Labels?.['flocafe.qa.browser'] !== 'auth') throw new Error('Runner cleanup ownership mismatch');
    docker('rm', '--force', '--volumes', name);
    const resultFile = path.join(output, 'auth-results.json');
    if (fs.existsSync(resultFile)) {
      const result = JSON.parse(fs.readFileSync(resultFile, 'utf8'));
      if (result.runner?.name === name) {
        result.runner.cleanup = 'PASS';
        fs.writeFileSync(resultFile, JSON.stringify(result, null, 2) + '\n');
        fs.writeFileSync(summaryFile, JSON.stringify(result, null, 2) + '\n');
      }
    }
  }
}
process.exitCode = passed ? 0 : 1;
