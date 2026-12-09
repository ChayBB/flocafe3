/**
 * Trusted staff devices: only paired devices see the PIN picker and may use PIN or staff-code
 * sign-in; a password sign-in or a one-time pairing code pairs a device. Also covers the switch that
 * turns off guest ordering on the Server App port.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/trusted-devices.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-trusted-devices-'));

Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron')
    return { app: { isPackaged: true, getPath: () => testDir, getVersion: () => 'test' } };
  return originalLoad.apply(this, arguments as any);
};
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-trusted-devices';

const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const {
  initTestDb,
  createApp,
  assertEqualOrThrow,
  assertOrThrow,
  closeDatabase,
  now,
} = require('./helpers/test-setup');
const { authRoutes, getJWTSecret } = require('../main/routes/auth');
const { trustedDeviceRoutes } = require('../main/routes/trusted-devices');
const { setRelayLoopbackTrusted } = require('../main/lib/guest-qr');
const { setServerAppGuestRoutesEnabled } = require('../main/lib/server-app-guest-routes');
const devices = require('../main/services/trusted-devices');

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });

const cookieOf = (setCookie: string[] | string | undefined | null): string | null => {
  const list = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  const found = list.find((value) => value.startsWith(`${devices.DEVICE_COOKIE}=`));
  return found ? found.split(';')[0] : null;
};

async function main() {
  console.log('Trusted staff devices');
  console.log('='.repeat(60));
  const db = initTestDb();
  const ts = now();
  db.prepare(
    `INSERT INTO users (id, name, email, password, role, pin_hash, staff_code_hash, is_active, created_at, updated_at)
     VALUES ('owner-1', 'Alice Owner', 'owner@test.local', ?, 'owner', ?, ?, 1, ?, ?)`,
  ).run(
    bcrypt.hashSync('OwnerPass1!', 4),
    bcrypt.hashSync('2468', 4),
    bcrypt.hashSync('8642', 4),
    ts,
    ts,
  );
  for (const key of ['kds_enabled', 'server_app_enabled'])
    db.prepare('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, ?)').run(
      key,
      'true',
      ts,
    );

  const ownerToken = jwt.sign(
    { userId: 'owner-1', email: 'owner@test.local', role: 'owner' },
    getJWTSecret(),
    { expiresIn: '1h' },
  );
  const ownerAuth = { Authorization: `Bearer ${ownerToken}` };
  const app = createApp({ '/api/auth': authRoutes, '/api/trusted-devices': trustedDeviceRoutes });

  const loopback = await request(app).get('/api/auth/pin-users');
  assertEqualOrThrow(loopback.body.device_trusted, true, 'the POS PC itself is trusted');
  assertOrThrow(loopback.body.users.length > 0, 'and sees the staff list');

  devices.setLoopbackTrustedForTests(false);
  const unknown = await request(app).get('/api/auth/pin-users');
  assertEqualOrThrow(unknown.status, 200, 'an unknown device gets an answer');
  assertEqualOrThrow(unknown.body.users.length, 0, 'but no staff names');
  assertEqualOrThrow(unknown.body.device_trusted, false, 'and is told it is not paired');
  const pinRefused = await request(app)
    .post('/api/auth/pin-login')
    .send({ user_id: 'owner-1', pin: '2468' });
  assertEqualOrThrow(pinRefused.status, 403, 'PIN sign-in is refused on an unknown device');
  assertEqualOrThrow(pinRefused.body.code, 'device_not_paired', 'with device_not_paired');

  const login = await request(app)
    .post('/api/auth/login')
    .send({ email: 'owner@test.local', password: 'OwnerPass1!' });
  assertEqualOrThrow(login.status, 200, 'a password sign-in works on an unknown device');
  const setCookie = String(login.headers['set-cookie'] ?? '');
  const cookie = cookieOf(login.headers['set-cookie']) as string;
  assertOrThrow(cookie !== null, 'and pairs it with a device cookie');
  assertOrThrow(
    /HttpOnly/i.test(setCookie) && /SameSite=Strict/i.test(setCookie),
    'the cookie is HttpOnly and SameSite=Strict',
  );
  const paired = await request(app).get('/api/auth/pin-users').set('Cookie', cookie);
  assertEqualOrThrow(paired.body.device_trusted, true, 'the paired device is trusted');
  assertOrThrow(
    paired.body.users.some((u: any) => u.id === 'owner-1'),
    'and sees the staff list',
  );
  const pinOk = await request(app)
    .post('/api/auth/pin-login')
    .set('Cookie', cookie)
    .send({ user_id: 'owner-1', pin: '2468' });
  assertEqualOrThrow(pinOk.status, 200, 'PIN sign-in works on the paired device');
  const stored = db.prepare('SELECT token_hash, paired_via FROM trusted_devices').all();
  assertEqualOrThrow(stored.length, 1, 'one device is stored');
  assertOrThrow(!cookie.includes(stored[0].token_hash), 'only a hash of the token is stored');
  assertEqualOrThrow(stored[0].paired_via, 'password', 'recorded as paired by password');

  const codeRes = await request(app).post('/api/trusted-devices/pairing-code').set(ownerAuth);
  assertEqualOrThrow(codeRes.status, 200, 'a manager creates a pairing code');
  const code = codeRes.body.code as string;
  assertOrThrow(/^[A-Z2-9]{8}$/.test(code), 'an 8-character code');
  const wrong = await request(app).post('/api/auth/pair-device').send({ code: 'AAAA2222' });
  assertEqualOrThrow(wrong.status, 400, 'a wrong code is refused');
  const redeemed = await request(app)
    .post('/api/auth/pair-device')
    .send({ code: `${code.slice(0, 4)}-${code.slice(4).toLowerCase()}` });
  assertEqualOrThrow(redeemed.status, 200, 'the code pairs a device (dash and case ignored)');
  const codeCookie = cookieOf(redeemed.headers['set-cookie']) as string;
  assertOrThrow(codeCookie !== null && codeCookie !== cookie, 'with its own device cookie');
  const reused = await request(app).post('/api/auth/pair-device').send({ code });
  assertEqualOrThrow(reused.status, 400, 'a code works only once');
  const late = devices.createPairingCode('owner-1', Date.now() - 11 * 60_000);
  const expired = await request(app).post('/api/auth/pair-device').send({ code: late.code });
  assertEqualOrThrow(expired.status, 400, 'an expired code is refused');

  const list = await request(app).get('/api/trusted-devices').set(ownerAuth);
  assertEqualOrThrow(list.body.devices.length, 2, 'both devices are listed');
  const viaCode = list.body.devices.find((d: any) => d.paired_via === 'code');
  assertEqualOrThrow(viaCode.paired_by_name, 'Alice Owner', 'with who created the code');
  await request(app).delete(`/api/trusted-devices/${viaCode.id}`).set(ownerAuth);
  const revoked = await request(app).get('/api/auth/pin-users').set('Cookie', codeCookie);
  assertEqualOrThrow(revoked.body.device_trusted, false, 'a removed device is no longer trusted');

  devices.setLoopbackTrustedForTests(true);
  const forwarded = await request(app)
    .get('/api/auth/pin-users')
    .set('X-Forwarded-For', '203.0.113.9');
  assertEqualOrThrow(
    forwarded.body.device_trusted,
    false,
    'a proxied loopback request is not trusted',
  );
  setRelayLoopbackTrusted(true);
  const relayed = await request(app).get('/api/auth/pin-users');
  assertEqualOrThrow(
    relayed.body.device_trusted,
    false,
    'loopback is not trusted while the QR relay runs',
  );
  setRelayLoopbackTrusted(false);
  devices.setLoopbackTrustedForTests(false);

  process.env.KDS_PORT = String(await freePort());
  process.env.SERVER_APP_PORT = String(await freePort());
  const { startKdsServer, stopKdsServer, getKdsPort } = require('../main/kds-server');
  const { startServerApp, stopServerApp, getServerAppPort } = require('../main/server-app');
  await startKdsServer();
  await startServerApp();
  const kds = `http://127.0.0.1:${getKdsPort()}`;
  const serverApp = `http://127.0.0.1:${getServerAppPort()}`;
  const post = (url: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
  try {
    for (const [label, base] of [
      ['KDS', kds],
      ['Server App', serverApp],
    ]) {
      const hidden = await (await fetch(`${base}/api/auth/pin-users`)).json();
      assertEqualOrThrow(hidden.users.length, 0, `${label}: no staff names for an unknown device`);
      const shown = await (
        await fetch(`${base}/api/auth/pin-users`, { headers: { Cookie: cookie } })
      ).json();
      assertEqualOrThrow(shown.device_trusted, true, `${label}: one pairing covers every port`);
      const pin = await post(`${base}/api/auth/pin-login`, { user_id: 'owner-1', pin: '2468' });
      assertEqualOrThrow(pin.status, 403, `${label}: PIN sign-in refused on an unknown device`);
    }
    const staffCode = await post(`${serverApp}/api/auth/login`, { staff_code: '8642' });
    assertEqualOrThrow(
      staffCode.status,
      403,
      'Server App: a staff code is refused on an unknown device',
    );
    const staffCodeOk = await post(
      `${serverApp}/api/auth/login`,
      { staff_code: '8642' },
      { Cookie: cookie },
    );
    assertEqualOrThrow(staffCodeOk.status, 200, 'and accepted on a paired device');
    const phone = await post(`${serverApp}/api/auth/pair-device`, {
      code: devices.createPairingCode('owner-1').code,
    });
    assertEqualOrThrow(phone.status, 200, 'Server App: a phone pairs with a code');

    const guestOn = await fetch(`${serverApp}/api/guest/table?table=x`);
    const guestOnBody = await guestOn.json().catch(() => ({}));
    assertOrThrow(guestOnBody.code !== 'guest_routes_disabled', 'guest routes answer by default');
    setServerAppGuestRoutesEnabled(false);
    const guestOff = await fetch(`${serverApp}/api/guest/table?table=x`);
    assertEqualOrThrow(guestOff.status, 404, 'with guest routes off, the guest API is gone');
    assertEqualOrThrow(
      (await guestOff.json()).code,
      'guest_routes_disabled',
      'with guest_routes_disabled',
    );
    const page = await fetch(`${serverApp}/server-standalone/?table=x&t=y`);
    assertEqualOrThrow(page.status, 404, 'and the guest table page is gone');
    const staffInfo = await fetch(`${serverApp}/api/server-app/info`);
    assertOrThrow(staffInfo.status !== 404, 'staff routes still answer');
    setServerAppGuestRoutesEnabled(true);
  } finally {
    await stopServerApp();
    await stopKdsServer();
    closeDatabase();
    Module._load = originalLoad;
  }
  console.log('All trusted device checks passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
