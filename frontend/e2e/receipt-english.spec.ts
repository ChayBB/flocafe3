import { test, expect } from '@playwright/test';
import { E2E_BASE_URL as BASE } from './helpers/urls';
import { E2E_PASSWORD, getE2eToken } from './helpers/test-auth';
const UI = process.env.FLO_E2E_UI_ORIGIN || BASE;

test('cashier prints English menu and receipt labels regardless of customer language', async ({
  page,
}, testInfo) => {
  const headers = { Authorization: `Bearer ${getE2eToken()}` };
  const product = await page.request.post(`${BASE}/api/products`, {
    headers,
    data: { name: 'English fried rice', price: 90 },
  });
  expect(product.ok()).toBeTruthy();
  const productId = (await product.json()).product.id;
  expect(
    (
      await page.request.put(`${BASE}/api/menu-translations/settings`, {
        headers,
        data: { locales: ['en', 'zh'] },
      })
    ).ok(),
  ).toBeTruthy();
  expect(
    (
      await page.request.put(`${BASE}/api/menu-translations/product/${productId}/zh`, {
        headers,
        data: { name: '测试炒饭', status: 'published' },
      })
    ).ok(),
  ).toBeTruthy();
  const order = await page.request.post(`${BASE}/api/orders`, {
    headers,
    data: {
      type: 'takeaway',
      items: [{ product_id: productId, quantity: 1, customer_menu_locale: 'zh' }],
    },
  });
  expect(order.ok(), await order.text()).toBeTruthy();
  const orderData = (await order.json()).order;
  const bill = await page.request.post(`${BASE}/api/bills/generate`, {
    headers,
    data: { order_id: orderData.id },
  });
  expect(bill.ok(), await bill.text()).toBeTruthy();
  const origin = new URL(UI);
  if (!['127.0.0.1', 'localhost'].includes(origin.hostname)) throw new Error('Local preview only');
  await page.route(`${origin.origin}/api/**`, async (route) => {
    const url = new URL(route.request().url());
    const response = await route.fetch({ url: `${BASE}${url.pathname}${url.search}` });
    await route.fulfill({ response });
  });
  await page.addInitScript(() => {
    localStorage.setItem(
      'flo-printer-settings',
      JSON.stringify({ state: { printMethod: 'browser' }, version: 1 }),
    );
    const original = window.open.bind(window);
    window.open = ((...args: Parameters<typeof window.open>) => {
      const popup = original(...args);
      if (popup)
        popup.print = () => {
          localStorage.setItem('english-bill-printed', popup.document.body.innerText);
        };
      return popup;
    }) as typeof window.open;
  });
  await page.goto(`${UI}/auth/login`);
  await page.locator('#email').fill('manager@flo.local');
  await page.locator('#password').fill(E2E_PASSWORD);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL(/\/(pos|orders)/);
  await page.goto(`${UI}/orders`);
  await page.getByText(orderData.order_number, { exact: false }).first().click();
  const panel = page.getByTestId('orders-detail-panel');
  await expect(panel).toBeVisible();
  await panel.locator('[data-slot="dropdown-menu-trigger"]').first().click();
  await expect(page.getByTestId('print-bill-english')).toHaveText('Print in English');
  await page.screenshot({ path: testInfo.outputPath('cashier-english-menu.png') });
  await page.getByTestId('print-bill-english').click();
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('english-bill-printed')))
    .toContain('English fried rice');
  const printed = await page.evaluate(() => localStorage.getItem('english-bill-printed'));
  expect(printed).toContain('Total');
  expect(printed).not.toContain('ข้าวผัดทดสอบบิล');
  const stored = await page.request.get(`${BASE}/api/orders/${orderData.id}`, { headers });
  expect((await stored.json()).order.items[0].product_name).toBe('English fried rice');
});
