import { test, expect } from '@playwright/test';
import { E2E_BASE_URL as BASE, E2E_SERVER_APP_BASE_URL as SERVER } from './helpers/urls';
import { getE2eToken } from './helpers/test-auth';
const UI = process.env.FLO_E2E_UI_ORIGIN || SERVER;
test('staff language switches translated Quick Menu names and keeps selection after reload', async ({
  page,
}, testInfo) => {
  const owner = { Authorization: `Bearer ${getE2eToken()}` };
  const token = getE2eToken('e2e-manager', 'manager@flo.local', 'manager');
  const table = await page.request.post(`${BASE}/api/tables`, {
    headers: owner,
    data: { number: 'Staff language test' },
  });
  expect(table.ok()).toBeTruthy();
  const productRes = await page.request.post(`${BASE}/api/products`, {
    headers: owner,
    data: { name: 'English rice staff', price: 70 },
  });
  expect(productRes.ok()).toBeTruthy();
  const product = (await productRes.json()).product;
  expect(
    (
      await page.request.put(`${BASE}/api/menu-translations/settings`, {
        headers: owner,
        data: { locales: ['th'] },
      })
    ).ok(),
  ).toBeTruthy();
  expect(
    (
      await page.request.put(`${BASE}/api/menu-translations/product/${product.id}/th`, {
        headers: owner,
        data: { name: 'ข้าวทดสอบพนักงาน', status: 'published' },
      })
    ).ok(),
  ).toBeTruthy();
  expect(
    (
      await page.request.put(`${BASE}/api/quick-order/prefs`, {
        headers: { Authorization: `Bearer ${token}` },
        data: { panelState: 'open', lastTab: 'pinned', pins: [product.id] },
      })
    ).ok(),
  ).toBeTruthy();
  const origin = new URL(UI);
  if (!['127.0.0.1', 'localhost'].includes(origin.hostname)) throw new Error('Local preview only');
  if (UI !== SERVER)
    await page.route(`${origin.origin}/api/**`, async (route) => {
      const url = new URL(route.request().url());
      const response = await route.fetch({ url: `${SERVER}${url.pathname}${url.search}` });
      await route.fulfill({ response });
    });
  await page.addInitScript(
    (value) => localStorage.setItem('flocafe:server-app-token', value),
    token,
  );
  await page.goto(`${UI}/server-standalone`);
  const profile = page.getByTestId('server-app-staff-profile');
  await expect(profile.or(page.getByTestId('quick-order-toolbar')).first()).toBeVisible();
  if (await profile.isVisible())
    await profile
      .locator('button')
      .filter({ has: page.locator('svg.lucide-arrow-left') })
      .click();
  const picker = page.getByTestId('server-app-table-picker');
  if (await picker.isVisible()) await page.getByTestId('server-app-table-button').click();
  const card = page.locator(`[data-testid="quick-order-card"][data-product-id="${product.id}"]`);
  await expect(card).toContainText('ข้าวทดสอบพนักงาน');
  await expect(
    page.getByTestId('pos-product-card').filter({ hasText: 'ข้าวทดสอบพนักงาน' }),
  ).toBeVisible();
  await page.getByTestId('server-app-language-button').click();
  await expect(card).toContainText('English rice staff');
  await expect(
    page.getByTestId('pos-product-card').filter({ hasText: 'English rice staff' }),
  ).toBeVisible();
  await page.reload();
  if (await profile.isVisible())
    await profile
      .locator('button')
      .filter({ has: page.locator('svg.lucide-arrow-left') })
      .click();
  if (await picker.isVisible()) await page.getByTestId('server-app-table-button').click();
  await expect(card).toContainText('English rice staff');
  await page.screenshot({ path: testInfo.outputPath('staff-english-menu.png') });
});
