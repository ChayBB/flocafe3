const { execFileSync } = require('node:child_process');
const { review, resolveConfig } = require('./compose-review.cjs');
const fs = require('node:fs');
const path = require('node:path');

const workspace = path.resolve(__dirname, '../..');
const composeArgs = ['compose', '--env-file', 'qa/config/docker-compose.qa.env', '-f', 'qa/config/docker-compose.runtime.yml'];
const docker = (...args) => execFileSync('docker', ['--context', 'desktop-linux', ...args], {
  cwd: workspace, encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'],
}).trim();
const compose = (...args) => docker(...composeArgs, ...args);
const ids = () => docker('ps', '-aq', '--filter', 'label=com.docker.compose.project=flocafe3-qa').split(/\s+/).filter(Boolean);

function checkExistingResources() {
  const volumes = docker('volume', 'ls', '--format', '{{.Name}}').split(/\s+/);
  for (const name of ['flocafe3-qa_qa_runtime', 'flocafe3-qa_qa_logs'].filter((value) => volumes.includes(value))) {
    const info = JSON.parse(docker('volume', 'inspect', name))[0];
    if (info.Driver !== 'local' || (info.Options && Object.keys(info.Options).length) ||
      info.Labels?.['com.docker.compose.project'] !== 'flocafe3-qa')
      throw new Error('Existing QA volume has unverified ownership or driver configuration');
  }
  const networks = docker('network', 'ls', '--format', '{{.Name}}').split(/\s+/);
  if (networks.includes('flocafe3-qa_qa_only')) {
    const info = JSON.parse(docker('network', 'inspect', 'flocafe3-qa_qa_only'))[0];
    if (!info.Internal || info.EnableIPv6 || info.Labels?.['com.docker.compose.project'] !== 'flocafe3-qa')
      throw new Error('Existing QA network has unverified ownership or configuration');
  }
}

function inspectBoundary(id) {
  const info = JSON.parse(docker('inspect', id))[0];
  const service = info.Config.Labels?.['com.docker.compose.service'];
  if (!['flocafe', 'mock-printer'].includes(service) || info.Config.Labels?.['com.docker.compose.project'] !== 'flocafe3-qa')
    throw new Error('Unexpected container ownership');
  const host = info.HostConfig;
  const bindings = host.PortBindings ?? {};
  if (Object.keys(bindings).length !== 0 || Object.keys(info.NetworkSettings.Ports ?? {}).length !== 0)
    throw new Error('Unexpected runtime port binding');
  const allowedEnvironment = new Set(['PATH', 'NODE_VERSION', 'YARN_VERSION', 'NODE_ENV', 'FLO_QA_MODE',
    'TMPDIR', 'E2E_BASE_URL', 'E2E_KDS_BASE_URL', 'E2E_SERVER_APP_BASE_URL', 'FLO_MATRIX_OFFLINE',
    'FLO_WHATSAPP_SOCKET_DISABLED', 'FLO_E2E_SKIP_OPTIONAL_NETWORK']);
  if (info.Config.Env.some((entry) => !allowedEnvironment.has(entry.split('=')[0])))
    throw new Error('Unexpected runtime environment variable');
  if (info.Config.User !== '10001:10001' || !host.ReadonlyRootfs || host.Privileged ||
    !host.CapDrop?.includes('ALL') || !host.SecurityOpt?.some((value) => value.startsWith('no-new-privileges')) ||
    host.Dns?.join() !== '127.0.0.1' || Object.keys(info.NetworkSettings.Networks).join() !== 'flocafe3-qa_qa_only')
    throw new Error('Container boundary mismatch');
  const allowed = service === 'flocafe' ? ['qa_runtime', 'qa_logs'] : ['qa_logs'];
  const persistentMounts = info.Mounts.filter((mount) => mount.Type !== 'tmpfs');
  if (JSON.stringify(host.Tmpfs) !== JSON.stringify({ '/tmp': 'size=67108864,mode=1777,noexec,nosuid' }) ||
    info.Mounts.some((mount) => mount.Type === 'tmpfs' && mount.Destination !== '/tmp') ||
    persistentMounts.length !== allowed.length || persistentMounts.some((mount) => mount.Type !== 'volume' ||
    !allowed.some((name) => mount.Name === `flocafe3-qa_${name}` && mount.Destination === `/qa/${name.slice(3)}`)))
    throw new Error('Unexpected container mount');
  return { id, service, running: info.State.Running, startedAt: info.State.StartedAt, imageId: info.Image };
}

function health() {
  const containers = ids().map(inspectBoundary);
  if (containers.length !== 2 || containers.some((entry) => !entry.running)) throw new Error('QA services are not both running');
  const network = JSON.parse(docker('network', 'inspect', 'flocafe3-qa_qa_only'))[0];
  if (!network.Internal || network.EnableIPv6 || network.Labels?.['com.docker.compose.project'] !== 'flocafe3-qa' ||
    Object.keys(network.Containers ?? {}).length !== 2) throw new Error('Unexpected runtime network');
  const application = containers.find((entry) => entry.service === 'flocafe');
  const result = JSON.parse(docker('exec', application.id, 'node', 'qa/scripts/container-health.cjs'));
  result.containers = containers;
  fs.writeFileSync(path.join(workspace, 'qa/reports/QA_RUNTIME_RESULTS.json'), JSON.stringify(result, null, 2) + '\n');
  return result;
}

(async () => {
  const action = process.argv[2];
  if (process.argv.length !== 3 || !['start', 'health', 'stop'].includes(action)) throw new Error('Required action: start, health or stop');
  const reviewResult = review(resolveConfig(true), true);
  if (reviewResult.status !== 'PASS') throw new Error(reviewResult.failures.join('; '));
  if (action === 'stop') {
    ids().forEach(inspectBoundary);
    compose('stop', '--timeout', '20');
    console.log('Stopped QA services; QA database volumes retained.');
    return;
  }
  if (action === 'start') {
    const existing = ids().map(inspectBoundary);
    if (existing.some((entry) => entry.running)) throw new Error('QA services are already running; use health or stop');
    checkExistingResources();
    docker('image', 'inspect', 'flocafe3-qa-local:phase3-runtime');
    compose('up', '--detach', '--no-build', '--pull', 'never');
    const started = ids().map(inspectBoundary).find((entry) => entry.service === 'flocafe');
    if (!started) throw new Error('QA application container missing');
    let ready = false;
    for (let attempt = 0; attempt < 45; attempt++) {
      const logs = compose('logs', '--since', started.startedAt, '--no-color', 'flocafe');
      if (logs.includes('[E2E] Main, KDS, and Server App servers ready')) { ready = true; break; }
      if (attempt % 5 === 0) console.log('Waiting for isolated FloCafe startup...');
      const services = ids().map(inspectBoundary);
      if (services.some((entry) => !entry.running)) throw new Error('QA service exited; inspect Compose logs');
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    if (!ready) throw new Error('QA startup readiness timed out');
  }
  console.log(JSON.stringify(health(), null, 2));
})().catch((error) => {
  console.error(error.message.split('\n')[0]);
  process.exitCode = 1;
});
