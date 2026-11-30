import { test, expect } from '@playwright/test';
import { E2E_BASE_URL as BASE, E2E_KDS_BASE_URL as KDS } from './helpers/urls';
import { E2E_PASSWORD, getE2eToken } from './helpers/test-auth';
const UI = process.env.FLO_E2E_UI_ORIGIN || KDS;

test('KDS menu display switches customer names and keeps screen language independently', async ({
  page,
}, testInfo) => {
  const headers = { Authorization: `Bearer ${getE2eToken()}` };
  const order = await page.request.post(`${BASE}/api/orders`, {
    headers,
    data: { type: 'takeaway', items: [{ product_id: 'e2e-product', quantity: 1 }] },
  });
  expect(order.ok(), await order.text()).toBeTruthy();
  const orderId = (await order.json()).order.id;
  await page.routeWebSocket('**/kds', (ws) => ws.close());
  const origin = new URL(UI);
  if (!['127.0.0.1', 'localhost'].includes(origin.hostname)) throw new Error('Local preview only');
  await page.route(`${origin.origin}/api/**`, async (route) => {
    const url = new URL(route.request().url());
    const response = await route.fetch({ url: `${KDS}${url.pathname}${url.search}` });
    if (url.pathname === '/api/kds/orders' && response.ok()) {
      const body = await response.json();
      for (const o of body.orders ?? [])
        if (o.id === orderId)
          for (const item of o.items ?? [])
            item.menu_display = { thai: 'ข้าวผัดทดสอบ', customer: '测试炒饭', locale: 'zh' };
      await route.fulfill({ response, json: body });
    } else await route.fulfill({ response });
  });
  await page.goto(`${UI}/kds-standalone`);
  await expect(
    page.getByTestId('kds-login-form').or(page.getByTestId('kds-workspace')),
  ).toBeVisible();
  if (await page.getByTestId('kds-login-form').isVisible()) {
    await page.getByTestId('kds-login-email').fill('manager@flo.local');
    await page.getByTestId('kds-login-password').fill(E2E_PASSWORD);
    await page.getByTestId('kds-login-submit').click();
  }
  await expect(page.getByText('ข้าวผัดทดสอบ / 测试炒饭', { exact: true })).toBeVisible();
  await page.getByTestId('kds-settings-button').click();
  await page.getByTestId('kds-settings-tab-menu').click();
  await page.getByTestId('kds-ui-language-th').click();
  await expect(page.getByTestId('kds-settings-tab-menu')).toHaveText('การแสดงผลเมนู');
  await page.getByTestId('kds-menu-display-customer').click();
  await expect(page.getByTestId('kds-menu-display-customer')).toHaveAttribute(
    'aria-checked',
    'true',
  );
  await page.screenshot({ path: testInfo.outputPath('kds-menu-settings.png') });
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('kds-settings-dialog')).toHaveCount(0);
  await expect(page.getByText('测试炒饭', { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByText('测试炒饭', { exact: true })).toBeVisible();
  await page.getByTestId('kds-settings-button').click();
  await page.getByTestId('kds-settings-tab-menu').click();
  await expect(page.getByTestId('kds-ui-language-th')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('kds-menu-display-customer')).toHaveAttribute(
    'aria-checked',
    'true',
  );
  await expect(page.getByTestId('kds-menu-display-thai_customer')).toHaveAttribute(
    'aria-checked',
    'false',
  );
  await page.getByTestId('kds-ui-language-en').click();
  await expect(page.getByTestId('kds-settings-tab-menu')).toHaveText('Menu display');
  await page.getByTestId('kds-menu-display-thai_customer').click();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('kds-settings-dialog')).toHaveCount(0);
  await expect(page.getByText('ข้าวผัดทดสอบ / 测试炒饭', { exact: true })).toBeVisible();
  await page.setViewportSize({ width: 768, height: 1024 });
  await page.getByTestId('kds-settings-button').click();
  await page.getByTestId('kds-settings-tab-menu').click();
  await page.screenshot({ path: testInfo.outputPath('kds-menu-tablet.png') });
});
