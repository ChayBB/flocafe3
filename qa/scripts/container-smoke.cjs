const fs = require('node:fs');
const net = require('node:net');
const dns = require('node:dns').promises;

const result = { status: 'FAIL', scope: 'Environment smoke checks; no master-plan cases', checks: [] };
const check = (name, passed) => {
  result.checks.push({ name, status: passed ? 'PASS' : 'FAIL' });
  if (!passed) throw new Error(name);
};

(async () => {
  check('no IPv4 default route', !fs.readFileSync('/proc/net/route', 'utf8').split('\n')
    .slice(1).some((line) => line.trim().split(/\s+/)[1] === '00000000'));
  check('mock printer resolves on private network', Boolean((await dns.lookup('mock-printer')).address));
  const resolver = new dns.Resolver({ timeout: 1000, tries: 1 });
  let publicDnsBlocked = false;
  try { await resolver.resolve4('flocafe-qa-egress.example.invalid'); }
  catch { publicDnsBlocked = true; }
  check('unapproved DNS name does not resolve', publicDnsBlocked);
  const outsideBlocked = await new Promise((resolve) => {
    const socket = net.connect({ host: '192.0.2.1', port: 19100 });
    const finish = (blocked) => { socket.destroy(); resolve(blocked); };
    socket.setTimeout(1500, () => finish(true));
    socket.once('error', () => finish(true));
    socket.once('connect', () => finish(false));
  });
  check('synthetic external destination unreachable', outsideBlocked);
  const login = await fetch('http://127.0.0.1:31641/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'manager@flo.local', password: 'E2ePass123!' }),
    signal: AbortSignal.timeout(5000),
  });
  const auth = await login.json();
  check('synthetic manager login', login.ok && Boolean(auth.access_token));
  const before = fs.existsSync('/qa/logs/print-capture.jsonl') ? fs.readFileSync('/qa/logs/print-capture.jsonl', 'utf8').length : 0;
  const print = await fetch('http://127.0.0.1:31641/api/printers/qa-mock-printer/test', {
    method: 'POST', headers: { Authorization: `Bearer ${auth.access_token}`, 'Content-Type': 'application/json' },
    body: '{}', signal: AbortSignal.timeout(15000),
  });
  const printed = await print.json();
  check('real printer API sends to mock', print.ok && printed.success === true);
  const capture = fs.readFileSync('/qa/logs/print-capture.jsonl', 'utf8').slice(before).trim().split('\n').filter(Boolean).map(JSON.parse);
  check('mock captures print bytes', capture.some((entry) => entry.bytes > 32));
  result.printCaptures = capture;
  result.status = 'PASS';
})().catch((error) => { result.error = error.message; }).finally(() => {
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.status === 'PASS' ? 0 : 1;
});
