const { execFileSync } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

if (process.argv[2] !== '--qa' || process.argv.length !== 3) {
  console.error('Required: node qa/scripts/docker-isolation-probe.cjs --qa');
  process.exit(1);
}

const runId = `flocafe3-qa-probe-${randomBytes(6).toString('hex')}`;
const label = `flocafe.qa.probe=${runId}`;
const image = 'redis:7-alpine';
const containers = [];
const networks = [];
const result = { status: 'FAIL', runId, scope: 'Disposable infrastructure probes only; no FloCafe workload', checks: [], cleanup: [] };
const docker = (...args) => execFileSync('docker', ['--context', 'desktop-linux', ...args], {
  encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'pipe'],
}).trim();
const check = (name, pass) => {
  result.checks.push({ name, status: pass ? 'PASS' : 'FAIL' });
  if (!pass) throw new Error(name);
};

try {
  result.engineVersion = docker('info', '--format', '{{.ServerVersion}}');
  result.imageId = docker('image', 'inspect', image, '--format', '{{.Id}}');
  for (const suffix of ['inside', 'outside']) {
    const name = `${runId}-${suffix}`;
    docker('network', 'create', '--internal', '--label', label, name);
    networks.push(name);
    const info = JSON.parse(docker('network', 'inspect', name))[0];
    check(`${suffix} network is internal`, info.Internal === true && info.Driver === 'bridge');
  }
  for (let index = 0; index < networks.length; index++) {
    const name = `${runId}-peer-${index}`;
    docker('run', '--detach', '--pull=never', '--name', name, '--label', label,
      '--network', networks[index], '--read-only', '--user', '10001:10001',
      '--mount', 'type=tmpfs,destination=/data,tmpfs-size=1048576',
      '--cap-drop=ALL', '--security-opt=no-new-privileges', '--memory=64m', '--pids-limit=32',
      '--entrypoint', 'redis-server', image, '--save', '', '--appendonly', 'no',
      '--bind', '0.0.0.0', '--port', '16379', '--protected-mode', 'no', '--dir', '/tmp');
    containers.push(name);
  }
  for (const name of containers) {
    const info = JSON.parse(docker('inspect', name))[0];
    check(`${name} boundary`, info.Config.User === '10001:10001' &&
      info.HostConfig.ReadonlyRootfs && !info.HostConfig.Privileged &&
      info.HostConfig.CapDrop.includes('ALL') && info.HostConfig.SecurityOpt.includes('no-new-privileges') &&
      info.Mounts.length === 1 && info.Mounts[0].Type === 'tmpfs' && info.Mounts[0].Destination === '/data' &&
      Object.keys(info.HostConfig.PortBindings ?? {}).length === 0 &&
      Object.keys(info.NetworkSettings.Networks).length === 1);
  }
  const outside = JSON.parse(docker('inspect', containers[1]))[0];
  const outsideIp = outside.NetworkSettings.Networks[networks[1]].IPAddress;
  check('private peer responds', docker('exec', containers[0], 'redis-cli', '-h', containers[0], '-p', '16379', 'PING') === 'PONG');
  check('disallowed synthetic peer is healthy', docker('exec', containers[1], 'redis-cli', '-p', '16379', 'PING') === 'PONG');
  check('cross-network synthetic destination blocked', docker('exec', containers[0], 'sh', '-c',
    `if timeout 3 redis-cli -h ${outsideIp} -p 16379 PING >/dev/null 2>&1; then exit 1; else echo BLOCKED; fi`) === 'BLOCKED');
  check('no IPv4 default route', docker('exec', containers[0], 'sh', '-c',
    "if awk 'NR>1 && $2 == \"00000000\" {found=1} END {exit !found}' /proc/net/route; then exit 1; else echo NONE; fi") === 'NONE');
  check('root filesystem rejects writes', docker('exec', containers[0], 'sh', '-c',
    'if touch /tmp/flocafe-qa-write-probe 2>/dev/null; then exit 1; else echo READ_ONLY; fi') === 'READ_ONLY');
  result.status = 'PASS';
} catch (error) {
  result.error = error.message.split('\n')[0];
} finally {
  for (const [kind, names] of [['container', containers], ['network', networks]]) {
    for (const name of [...names].reverse()) {
      try {
        const info = JSON.parse(docker(kind, 'inspect', name))[0];
        const labels = kind === 'container' ? info.Config.Labels : info.Labels;
        if (labels?.['flocafe.qa.probe'] !== runId) throw new Error('Ownership label mismatch');
        if (kind === 'container') docker('container', 'rm', '--force', '--volumes', name);
        else docker('network', 'rm', name);
        result.cleanup.push({ name, status: 'PASS' });
      } catch {
        result.cleanup.push({ name, status: 'FAIL' });
        result.status = 'FAIL';
      }
    }
  }
}
fs.writeFileSync(path.resolve(__dirname, '../reports/QA_DOCKER_PROBE_RESULTS.json'), JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify(result, null, 2));
process.exitCode = result.status === 'PASS' ? 0 : 1;
