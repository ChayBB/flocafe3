import { expect, test, type Page } from '@playwright/test';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { E2E_PASSWORD, getE2eToken, setLanguage } from './helpers/test-auth';
import { E2E_BASE_URL } from './helpers/urls';

const accessApi = `${E2E_BASE_URL}/api/qr-cloud/order-access`;

async function signInAsOwner(page: Page) {
  await page.goto(`${E2E_BASE_URL}/auth/login`);
  await page.getByLabel('Email').fill('owner@flo.local');
  await page.getByLabel('Password').fill(E2E_PASSWORD);
  await page.getByRole('button', { name: 'Sign In' }).click();
  await page.waitForURL((url) => !url.pathname.includes('/auth/login'));
  await setLanguage(page, 'en');
}

test('the owner pauses QR ordering, sets opening hours and sees both in the history', async ({
  page,
}) => {
  await signInAsOwner(page);
  const auth = { Authorization: `Bearer ${getE2eToken()}` };
  try {
    await page.goto(`${E2E_BASE_URL}/settings?tab=orderflow`);
    const card = page.getByTestId('order-access-control');
    await expect(card.getByRole('heading', { name: 'Order access control' })).toBeVisible();
    await expect(card.getByTestId('order-access-state')).toHaveText('Open');
    await expect(card.getByTestId('order-access-open')).toBeDisabled();

    await card.getByTestId('order-access-paused').click();
    await expect(card.getByTestId('order-access-state')).toHaveText('Paused');
    await expect(card.getByTestId('order-access-audit')).toContainText('Status Open → Paused');
    const paused = await (await page.request.get(accessApi, { headers: auth })).json();
    expect(paused.access).toMatchObject({ state: 'PAUSED', code: 'STORE_PAUSED' });

    await card.getByText('Limit ordering to opening hours').click();
    await card.getByText('Monday', { exact: true }).click();
    await card.getByRole('textbox', { name: 'Closes' }).fill('02:00');
    await expect(card.getByText('Past midnight', { exact: true })).toBeVisible();
    await card.getByTestId('order-access-save').click();
    await expect(card.getByText('Saved', { exact: true })).toBeVisible();
    await expect(card.getByTestId('order-access-audit')).toContainText(
      'Opening hours or limits changed',
    );
    const saved = await (await page.request.get(accessApi, { headers: auth })).json();
    expect(saved.access.config).toMatchObject({
      manual_state: 'PAUSED',
      hours_enabled: true,
      days: [{ opens: '10:00', closes: '02:00' }, null, null, null, null, null, null],
    });

    await page.reload();
    await expect(card.getByTestId('order-access-state')).toHaveText('Paused');
    await card.getByTestId('order-access-open').click();
    await expect(card.getByTestId('order-access-audit').locator('li').first()).toContainText(
      'Status Paused → Open',
    );
  } finally {
    await page.request.put(accessApi, {
      headers: auth,
      data: { manual_state: 'OPEN', hours_enabled: false },
    });
  }
});

// The Cloud QR page as `scripts/build-cloud-ordering.cjs` emits it, with the Cloud API mocked.
const bundle = path.resolve(__dirname, '../../dist/cloud-ordering');
const TABLE = '3f2b8c1e-5d4a-4e6f-9a7b-1c2d3e4f5a6b';
const TOKEN = 'T'.repeat(43);
const types: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
};
let server: http.Server | undefined;
let origin = '';

async function serveBundle() {
  if (server) return;
  if (!fs.existsSync(path.join(bundle, 'index.html')))
    throw new Error(
      'Build the Cloud page first: FLO_E2E_DB_PATH=<test db> node scripts/build-cloud-ordering.cjs',
    );
  server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://local');
    const file = path.join(bundle, url.pathname === '/' ? 'index.html' : url.pathname);
    if (!file.startsWith(bundle) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'Content-Type': types[path.extname(file)] ?? 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

test.afterAll(async () => {
  await new Promise((resolve) => (server ? server.close(resolve) : resolve(undefined)));
});

const PAD_THAI = {
  id: '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d',
  name: 'Pad Thai',
  price_satang: 12000,
  category: 'Noodles',
};
const sentOrder = (id: string, status: string) => ({
  id,
  status,
  pos_order_number: null,
  items: [{ name: 'Pad Thai', quantity: 1, addons: [], status: null, total_satang: 12000 }],
});

async function mockCloud(
  page: Page,
  options: { access: { state: string; code: string | null }; orders?: unknown[]; refuse?: string },
) {
  const posted: unknown[] = [];
  await page.route(`${origin}/api/v1/**`, async (route) => {
    const url = new URL(route.request().url());
    const json = (body: unknown, status = 200) =>
      route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    switch (url.pathname) {
      case '/api/v1/table-qr/session':
        return json({ table_token: TOKEN });
      case '/api/v1/menu':
        return json({ items: [PAD_THAI], order_access: options.access });
      case '/api/v1/table-session/orders':
        return json({
          table_name: 'A1',
          bill_awaiting_payment: false,
          bill_requested: false,
          orders: options.orders ?? [],
          order_access: options.access,
        });
      case '/api/v1/orders':
        posted.push(route.request().postDataJSON());
        return json({ error: 'the store is not taking this order', code: options.refuse }, 409);
      default:
        return json({ error: 'not mocked' }, 404);
    }
  });
  return posted;
}

test('a paused store tells the Cloud QR guest why and keeps the send button off', async ({
  page,
}) => {
  await serveBundle();
  await page.setViewportSize({ width: 390, height: 844 });
  const posted = await mockCloud(page, {
    access: { state: 'PAUSED', code: 'STORE_PAUSED' },
    orders: [
      sentOrder('7d1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c41', 'expired'),
      sentOrder('7d1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c42', 'delivery_unknown'),
      sentOrder('7d1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c43', 'rejected'),
    ],
  });
  await page.goto(`${origin}/#table=${TABLE}`);
  await expect(page.getByRole('status').first()).toHaveText(
    'ร้านหยุดรับออเดอร์ชั่วคราว กรุณาลองใหม่อีกครู่',
  );

  await page.getByRole('heading', { name: 'Pad Thai', exact: true }).click();
  await page.getByRole('button', { name: 'ใบสั่งปัจจุบัน' }).click();
  // Each sent order shows what really happened to it, never a guessed kitchen stage.
  await expect(page.getByText('หมดเวลา ร้านไม่ได้รับออเดอร์นี้', { exact: true })).toBeVisible();
  await expect(page.getByText('กำลังตรวจสอบกับร้าน', { exact: true })).toBeVisible();
  await expect(page.getByText('ร้านไม่รับออเดอร์นี้', { exact: true })).toBeVisible();
  await expect(page.getByText('กำลังปรุง', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'เพิ่มเข้าคำสั่งซื้อ' })).toBeDisabled();
  expect(posted).toHaveLength(0);
});

test('a store that closes while the guest orders refuses the send and keeps the cart', async ({
  page,
}) => {
  await serveBundle();
  await page.setViewportSize({ width: 390, height: 844 });
  const posted = await mockCloud(page, {
    access: { state: 'OPEN', code: null },
    refuse: 'STORE_CLOSED',
  });
  await page.goto(`${origin}/#table=${TABLE}`);
  await page.getByRole('heading', { name: 'Pad Thai', exact: true }).click();
  await page.getByRole('button', { name: 'ใบสั่งปัจจุบัน' }).click();
  const send = page.getByRole('button', { name: 'ส่งเข้าครัว' });
  await send.click();
  await expect(
    page.getByRole('status').filter({ hasText: 'ร้านปิดแล้ว ขณะนี้ยังสั่งอาหารไม่ได้' }).first(),
  ).toBeVisible();
  await expect(send).toBeDisabled();
  await expect(page.getByTestId('cloud-order-sent')).toHaveCount(0);
  await expect(page.getByText('Pad Thai').last()).toBeVisible();
  expect(posted).toHaveLength(1);
});
