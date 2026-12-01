const { execFileSync } = require('node:child_process');
const path = require('node:path');

const expectedEnvironment = {
  NODE_ENV: 'test', TMPDIR: '/qa/runtime',
  E2E_BASE_URL: 'http://127.0.0.1:31641',
  E2E_KDS_BASE_URL: 'http://127.0.0.1:31642',
  E2E_SERVER_APP_BASE_URL: 'http://127.0.0.1:31643',
  FLO_MATRIX_OFFLINE: '1', FLO_WHATSAPP_SOCKET_DISABLED: '1', FLO_E2E_SKIP_OPTIONAL_NETWORK: '1',
};
const serviceKeys = new Set([
  'profiles', 'restart', 'cap_drop', 'cpus', 'command', 'entrypoint', 'environment', 'image',
  'init', 'mem_limit', 'networks', 'pids_limit', 'pull_policy', 'read_only', 'security_opt',
  'user', 'volumes', 'working_dir', 'ports',
]);
const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);

function review(config, runtime = false) {
  const failures = [];
  const check = (condition, message) => { if (!condition) failures.push(message); };
  check(config.name === 'flocafe3-qa', 'Unexpected project name');
  check(same(Object.keys(config.services ?? {}).sort(), ['flocafe', 'mock-printer']), 'Unexpected services');
  const network = config.networks?.qa_only;
  check(same(Object.keys(config.networks ?? {}), ['qa_only']), 'Unexpected networks');
  check(network?.internal === true && network.driver === 'bridge' && !network.external,
    'QA network must be an internal project bridge');
  check(network?.name === 'flocafe3-qa_qa_only' && !network.driver_opts && !network.enable_ipv6,
    'Unexpected network configuration');
  check(network && Object.keys(network).every((key) => ['name', 'driver', 'ipam', 'internal'].includes(key)) &&
    same(network.ipam, {}), 'Unreviewed network option');
  check(same(Object.keys(config.volumes ?? {}).sort(), ['qa_logs', 'qa_runtime']), 'Unexpected volumes');
  for (const [name, volume] of Object.entries(config.volumes ?? {})) {
    check(same(volume, { name: `flocafe3-qa_${name}` }), `Unexpected volume configuration: ${name}`);
  }
  for (const [name, service] of Object.entries(config.services ?? {})) {
    const prefix = `${name}: `;
    check(service.working_dir === (runtime || name === 'flocafe' ? '/app' : undefined), prefix + 'Unexpected working directory');
    check(Object.keys(service).every((key) => serviceKeys.has(key) ||
      (runtime && ['dns', 'tmpfs', 'depends_on'].includes(key))), prefix + 'Unreviewed service option');
    check(service.user === '10001:10001' && service.read_only === true && service.init === true,
      prefix + 'Unprivileged read-only boundary required');
    check(same(service.cap_drop, ['ALL']) && same(service.security_opt, ['no-new-privileges:true']),
      prefix + 'Privilege restrictions required');
    check(same(service.networks, { qa_only: null }), prefix + 'Unexpected network attachment');
    check(service.image === (runtime ? 'flocafe3-qa-local:phase3-runtime' : 'flocafe3-qa-local:phase32-review') && service.pull_policy === 'never',
      prefix + 'Unexpected image or pull policy');
    check((runtime ? service.profiles === undefined : same(service.profiles, ['validation'])) && service.restart === 'no', prefix + 'Unexpected profile or restart policy');
    check(same(service.entrypoint, runtime ? ['node'] : ['node', '--eval']) && service.command?.length === 1 &&
      service.command[0] === (runtime ? (name === 'flocafe' ? 'tests/e2e-server.cjs' : 'qa/scripts/mock-printer.cjs') : name === 'flocafe'
        ? "throw new Error('Phase 3.2 review only. Verified runtime launcher required.')"
        : "throw new Error('Phase 3.2 review only. Approved ESC/POS mock adapter required.')"),
    prefix + 'Unexpected launch command');
    if (runtime) {
      check(same(service.dns, ['127.0.0.1']) && same(service.tmpfs, ['/tmp:size=67108864,mode=1777,noexec,nosuid']),
        prefix + 'DNS and temporary filesystem restrictions required');
      check(same(service.depends_on, name === 'flocafe' ? {
        'mock-printer': { condition: 'service_started', required: true },
      } : undefined), prefix + 'Unexpected dependency');
    }
    check(Number(service.cpus) > 0 && Number(service.cpus) <= 1 &&
      Number(service.mem_limit) > 0 && Number(service.mem_limit) <= 1073741824 &&
      service.pids_limit > 0 && service.pids_limit <= 128, prefix + 'Resource limits required');
    const environment = service.environment ?? {};
    check(same(Object.keys(environment).sort(), Object.keys(name === 'flocafe' ? expectedEnvironment : {}).sort()) &&
      Object.entries(environment).every(([key, value]) => expectedEnvironment[key] === value),
    prefix + 'Unexpected environment or endpoint');
    const mounts = service.volumes ?? [];
    check(mounts.length === (name === 'flocafe' ? 2 : runtime ? 1 : 0) && mounts.every((mount) =>
      mount.type === 'volume' && ['qa_runtime', 'qa_logs'].includes(mount.source) &&
      (name === 'flocafe' || mount.source === 'qa_logs') &&
      mount.target === (mount.source === 'qa_runtime' ? '/qa/runtime' : '/qa/logs') &&
      Object.keys(mount).every((key) => ['type', 'source', 'target', 'volume'].includes(key)) &&
      same(mount.volume, {})) && new Set(mounts.map((mount) => mount.source)).size === mounts.length,
    prefix + 'Only QA-owned named-volume mounts are allowed');
    const ports = service.ports ?? [];
    check(ports.length === (!runtime && name === 'flocafe' ? 3 : 0) && ports.every((port) =>
      port.host_ip === '127.0.0.1' && port.protocol === 'tcp' && port.mode === 'ingress' &&
      [31641, 31642, 31643].includes(port.target) && String(port.target) === port.published) &&
      new Set(ports.map((port) => port.target)).size === ports.length,
    prefix + 'Only dedicated loopback ports are allowed');
  }
  return { status: failures.length ? 'FAIL' : 'PASS', scope: 'Resolved configuration only; no runtime containment proof', failures };
}

function resolveConfig(runtime = false) {
  const workspace = path.resolve(__dirname, '../..');
  return JSON.parse(execFileSync('docker', [
    'compose', '--env-file', 'qa/config/docker-compose.qa.env', '-f', runtime ? 'qa/config/docker-compose.runtime.yml' : 'qa/config/docker-compose.qa.yml',
    '--profile', 'validation', 'config', '--format', 'json',
  ], { cwd: workspace, encoding: 'utf8', timeout: 15000 }));
}

if (require.main === module) {
  try {
    if (process.argv.length > 3 || (process.argv[2] && process.argv[2] !== '--runtime')) throw new Error('Invalid review mode');
    const runtime = process.argv[2] === '--runtime';
    const result = review(resolveConfig(runtime), runtime);
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = result.status === 'PASS' ? 0 : 1;
  } catch {
    console.error('Unable to resolve QA Compose configuration. Review did not pass.');
    process.exitCode = 1;
  }
}
module.exports = { review, resolveConfig };
