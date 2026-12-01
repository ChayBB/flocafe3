const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { randomBytes } = require('node:crypto');
const { lookup } = require('node:dns').promises;

let API;
let STAFF;
const results = { scope: 'Master plan first authentication batch', browserSandboxRequested: true, cases: [] };
const allowed = new Set();
let browser;

async function context() {
  const value = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await value.route('**/*', (route) => allowed.has(new URL(route.request().url()).origin) ? route.continue() : route.abort());
  await value.addInitScript(() => {
    if (!localStorage.getItem('pos-settings')) localStorage.setItem('pos-settings', JSON.stringify({ state: { language: 'en' } }));
  });
  return value;
}

async function staffLogin(page, code) {
  await page.goto(`${STAFF}/server-standalone`);
  const response = page.waitForResponse((entry) => entry.url() === `${STAFF}/api/auth/login` && entry.request().method() === 'POST');
  await page.locator('form input').fill(code);
  return response;
}

async function openTables(page) {
  const profile = page.getByTestId('server-app-staff-profile');
  await profile.or(page.getByTestId('server-app-header')).first().waitFor();
  if (await profile.isVisible()) await profile.getByRole('button', { name: /^(Back|ย้อนกลับ)$/ }).click();
  await page.getByTestId('server-app-header').waitFor();
  const picker = page.getByTestId('server-app-table-picker');
  if (!await picker.isVisible()) await page.getByTestId('server-app-table-button').click();
  await picker.waitFor();
}

async function run(id, execute) {
  const ctx = await context();
  const page = await ctx.newPage();
  page.setDefaultTimeout(15000);
  const entry = { id, status: 'FAIL' };
  try {
    entry.actual = await execute(page, ctx);
    await page.screenshot({ path: `/qa/results/${id}.png` });
    entry.status = 'PASS';
  } catch (error) {
    entry.error = error.message.replaceAll('E2ePass123!', '[fixture password]');
    await page.screenshot({ path: `/qa/results/${id}-failure.png` }).catch(() => {});
  } finally {
    results.cases.push(entry);
    await ctx.close();
    console.log(`${id}: ${entry.status}`);
  }
}

(async () => {
  const { address } = await lookup('flocafe', { family: 4 });
  assert.match(address, /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/);
  API = `http://${address}:31641`;
  STAFF = `http://${address}:31643`;
  [API, STAFF, `http://${address}:31642`].forEach((origin) => allowed.add(origin));
  browser = await chromium.launch({ chromiumSandbox: true });
  results.browserVersion = browser.version();
  const browserCommands = fs.readdirSync('/proc').filter((entry) => /^\d+$/.test(entry)).flatMap((entry) => {
    try {
      const args = fs.readFileSync(`/proc/${entry}/cmdline`, 'utf8').split('\0');
      return args[0]?.includes('/ms-playwright/') ? [args] : [];
    } catch { return []; }
  });
  assert.ok(browserCommands.length > 0);
  assert.equal(browserCommands.some((args) => args.includes('--no-sandbox')), false);
  results.sandboxDisableFlagAbsent = true;
  results.browserSandboxVerified = true;
  const setup = await context();
  const login = await setup.request.post(`${API}/api/auth/login`, { data: { email: 'owner@flo.local', password: 'E2ePass123!' } });
  assert.equal(login.status(), 200);
  const owner = await login.json();
  const headers = { Authorization: `Bearer ${owner.access_token}` };
  const suffix = randomBytes(4).toString('hex');
  const create = async (name, code) => {
    const response = await setup.request.post(`${API}/api/staff`, { headers,
      data: { name, password: code, role: 'server', staff_code: code } });
    assert.equal(response.status(), 201);
    const body = await response.json();
    return body.user?.id ?? body.staff?.id;
  };
  await create(`QA Duplicate A ${suffix}`, '8625');
  await create(`QA Duplicate B ${suffix}`, '8625');
  const disabledId = await create(`QA Disabled ${suffix}`, '7356');
  assert.ok(disabledId);
  assert.equal((await setup.request.post(`${API}/api/staff/${disabledId}/deactivate`, { headers })).ok(), true);
  await setup.close();

  await run('QA-AUTH-001', async (page, ctx) => {
    await page.goto(`${API}/auth/login`);
    await page.getByLabel('Email', { exact: true }).fill('owner@flo.local');
    await page.getByLabel('Password', { exact: true }).fill('E2ePass123!');
    const response = page.waitForResponse((entry) => entry.url() === `${API}/api/auth/login` && entry.request().method() === 'POST');
    await page.getByRole('button', { name: 'Sign In', exact: true }).click();
    const logged = await response;
    assert.equal(logged.status(), 200);
    const body = await logged.json();
    assert.equal(body.user.role, 'owner');
    await page.waitForURL((url) => !url.pathname.includes('/auth/login'));
    await page.getByTestId('pos-product-grid').waitFor();
    const restored = page.waitForResponse((entry) => entry.url() === `${API}/api/auth/me` && entry.request().method() === 'GET');
    await page.reload();
    const restoredResponse = await restored;
    assert.equal(restoredResponse.status(), 200);
    const restoredUser = (await restoredResponse.json()).user;
    assert.equal(restoredUser.id, 'e2e-owner');
    assert.equal(restoredUser.role, 'owner');
    await page.getByTestId('pos-product-grid').waitFor();
    const savedTenant = await page.evaluate(() => JSON.parse(localStorage.getItem('tenant')));
    assert.equal(savedTenant.id, body.tenants[0].id);
    const token = await page.evaluate(() => localStorage.getItem('token'));
    const staff = await ctx.request.get(`${API}/api/staff`, { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(staff.status(), 200);
    return { login: 200, roleAfterReload: restoredUser.role, tenantId: savedTenant.id, staffAdministration: 200 };
  });

  await run('QA-AUTH-002', async (page) => {
    let attempts = 0;
    page.on('request', (request) => { if (request.url() === `${STAFF}/api/auth/login` && request.method() === 'POST') attempts++; });
    await page.goto(`${STAFF}/server-standalone`);
    await page.locator('form input').fill('424');
    assert.equal(attempts, 0);
    const response = page.waitForResponse((entry) => entry.url() === `${STAFF}/api/auth/login` && entry.request().method() === 'POST');
    await page.locator('form input').fill('4242');
    const logged = await response;
    assert.equal(logged.status(), 200);
    assert.equal((await logged.json()).user.role, 'server');
    await openTables(page);
    assert.equal(attempts, 1);
    assert.ok(await page.getByTestId('server-app-table-picker').getByRole('button').count() > 0);
    assert.match(await page.getByTestId('server-app-table-button').getAttribute('aria-label'), /เลือกโต๊ะ/);
    assert.equal(await page.locator('html').evaluate((element) => element.classList.contains('dark')), false);
    return { loginAttempts: attempts, role: 'server', tablePickerVisible: true, uiLanguage: 'th', theme: 'light' };
  });

  for (const [id, code, expectedCode] of [['QA-AUTH-003', '8625', 'ambiguous_credentials'], ['QA-AUTH-004', '7356', null]]) {
    await run(id, async (page, ctx) => {
      const response = await staffLogin(page, code);
      assert.equal(response.status(), 401);
      const body = await response.json();
      if (expectedCode) assert.equal(body.code, expectedCode);
      await page.locator('form input').waitFor();
      assert.equal(await page.evaluate(() => localStorage.getItem('flocafe:server-app-token')), null);
      const protectedRead = await ctx.request.get(`${STAFF}/api/orders`);
      assert.equal(protectedRead.status(), 401);
      if (id === 'QA-AUTH-004') {
        await page.goto(`${API}/orders`);
        await page.waitForURL((url) => url.pathname.includes('/auth/login'));
      }
      return { login: 401, authenticatedSession: false, protectedOrders: protectedRead.status(), code: body.code,
        posRevisitRedirectedToLogin: id === 'QA-AUTH-004' ? true : undefined };
    });
  }

  await run('QA-AUTH-005', async (page, ctx) => {
    assert.equal((await staffLogin(page, '4242')).status(), 200);
    await openTables(page);
    const token = await page.evaluate(() => localStorage.getItem('flocafe:server-app-token'));
    assert.ok(token);
    await page.getByTestId('server-app-staff-name').click();
    const logout = page.waitForResponse((entry) => entry.url().endsWith('/api/auth/logout') && entry.request().method() === 'POST');
    await page.getByRole('button', { name: /^(Logout|ออกจากระบบ)$/ }).click();
    assert.ok((await logout).ok());
    await page.locator('form input').waitFor();
    const stale = await ctx.request.get(`${STAFF}/api/orders`, { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(stale.status(), 401);
    return { logout: 200, staleProtectedOrders: stale.status() };
  });
})().catch((error) => { results.setupError = error.message.replaceAll('E2ePass123!', '[fixture password]'); }).finally(async () => {
  if (browser) await browser.close();
  for (const id of ['QA-AUTH-001', 'QA-AUTH-002', 'QA-AUTH-003', 'QA-AUTH-004', 'QA-AUTH-005']) {
    if (!results.cases.some((entry) => entry.id === id)) results.cases.push({ id, status: 'BLOCKED', actual: 'Runner setup did not complete; case not executed' });
  }
  results.status = !results.setupError && results.cases.length === 5 && results.cases.every((entry) => entry.status === 'PASS') ? 'PASS' : 'FAIL';
  fs.writeFileSync('/qa/results/auth-results.json', JSON.stringify(results, null, 2) + '\n');
  console.log(JSON.stringify(results, null, 2));
  process.exitCode = results.status === 'PASS' ? 0 : 1;
});
