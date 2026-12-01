const assert = require('node:assert/strict');
const { review, resolveConfig } = require('./compose-review.cjs');

const baseline = resolveConfig();
assert.equal(review(baseline).status, 'PASS');
const mutations = [
  (config) => { config.services.flocafe.privileged = true; },
  (config) => { config.services.flocafe.user = '0:0'; },
  (config) => { config.services.flocafe.read_only = false; },
  (config) => { config.services.flocafe.networks = { default: null }; },
  (config) => { config.networks.qa_only.internal = false; },
  (config) => { config.networks.qa_only.ipam = { config: [{ subnet: '192.0.2.0/24' }] }; },
  (config) => { config.services.flocafe.working_dir = '/qa/runtime'; },
  (config) => { config.volumes.qa_runtime.external = true; },
  (config) => { config.services.flocafe.volumes[0].type = 'bind'; },
  (config) => { config.services.flocafe.volumes[0].target = '/app'; },
  (config) => { config.services.flocafe.volumes[1] = config.services.flocafe.volumes[0]; },
  (config) => { config.services.flocafe.ports[0].host_ip = '0.0.0.0'; },
  (config) => { config.services.flocafe.ports[0].published = '3001'; },
  (config) => { config.services.flocafe.environment.PRODUCTION_TOKEN = 'synthetic'; },
  (config) => { config.services.flocafe.environment.E2E_BASE_URL = 'https://example.invalid'; },
  (config) => { config.services.flocafe.command = ['start']; },
  (config) => { config.services.flocafe.cap_add = ['SYS_ADMIN']; },
  (config) => { config.services.flocafe.devices = ['/dev/example']; },
  (config) => { config.services.flocafe.mem_limit = '0'; },
  (config) => { config.services.extra = config.services.flocafe; },
];
for (const mutate of mutations) {
  const candidate = structuredClone(baseline);
  mutate(candidate);
  assert.equal(review(candidate).status, 'FAIL', mutate.toString());
}
console.log(`Compose configuration review passed; ${mutations.length} unsafe mutations rejected.`);
const runtime = resolveConfig(true);
assert.equal(review(runtime, true).status, 'PASS');
for (const mutate of mutations.filter((_, index) => ![11, 12].includes(index))) {
  const candidate = structuredClone(runtime);
  mutate(candidate);
  assert.equal(review(candidate, true).status, 'FAIL', mutate.toString());
}
const unrestrictedDns = structuredClone(runtime);
unrestrictedDns.services.flocafe.dns = ['8.8.8.8'];
assert.equal(review(unrestrictedDns, true).status, 'FAIL');
const publishedRuntime = structuredClone(runtime);
publishedRuntime.services.flocafe.ports = [{ host_ip: '127.0.0.1', target: 31641, published: '31641', mode: 'ingress', protocol: 'tcp' }];
assert.equal(review(publishedRuntime, true).status, 'FAIL');
console.log('Runtime configuration and rejection checks passed.');
