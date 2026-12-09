import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

// The Cloud QR page as `scripts/build-cloud-ordering.cjs` emits it, with the Cloud API and the
// baked menu presentation mocked.
const bundle = path.resolve(__dirname, '../../dist/cloud-ordering');
const TABLE = '3f2b8c1e-5d4a-4e6f-9a7b-1c2d3e4f5a6b';
const TOKEN = 'B'.repeat(43);
const types: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
};

const presentation = {
  categories: [
    { id: 'food', name: 'อาหารจานเดียว', parent_id: null, sort_order: 0, is_active: true },
    { id: 'pick', name: 'ตามใจฉัน', parent_id: null, sort_order: 1, is_active: true },
    { id: 'drinks', name: 'เครื่องดื่ม', parent_id: null, sort_order: 2, is_active: true },
  ].map((category) => ({ slug: '', description: null, color: null, icon: null, ...category })),
  products: [
    ['p-rice', 'ข้าวผัด', 'food'],
    ['p-pick', 'ตามใจฉัน', 'pick'],
    ['p-ice', 'น้ำแข็ง', 'drinks'],
    ['p-beer', 'เบียร์ลีโอ', 'drinks'],
    ['p-coke', 'โค๊ก', 'drinks'],
    ['p-water', 'น้ำเปล่า', 'drinks'],
    ['p-soda', 'โซดา', 'drinks'],
  ].map(([id, name, categoryId]) => ({ id, name, categoryId, tags: [], variants: [] })),
  popular: ['p-rice'],
};
const categoryName = new Map(presentation.categories.map((c) => [c.id, c.name]));
const items = presentation.products.map((product, index) => ({
  id: `0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c${String(index).padStart(2, '0')}`,
  name: product.name,
  price_satang: 5000,
  category: categoryName.get(product.categoryId) ?? null,
}));
const drinks = ['น้ำแข็ง', 'เบียร์ลีโอ', 'โค๊ก', 'น้ำเปล่า', 'โซดา'];

let server: http.Server;
let origin: string;

test.beforeAll(async () => {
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
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

test.afterAll(async () => {
  await new Promise((resolve) => server?.close(resolve));
});

test('the drinks chip lists every drink and no category chip repeats a quick filter', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route('**/menu-presentation.json', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(presentation),
    }),
  );
  await page.route(`${origin}/api/v1/**`, async (route) => {
    const json = (body: unknown) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    switch (new URL(route.request().url()).pathname) {
      case '/api/v1/table-qr/session':
        return json({ table_token: TOKEN });
      case '/api/v1/menu':
        return json({
          items,
          menu_revision: '7c1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d',
          scroll_percent: 87,
        });
      case '/api/v1/table-session/orders':
        return json({
          orders: [
            {
              id: 'sent-order',
              status: 'created',
              pos_order_number: 'ORD-FIXTURE',
              items: [
                {
                  name: 'ข้าวผัด หมู/กุ้ง/ไก่ – ไก่',
                  has_variant: true,
                  quantity: 1,
                  note: 'ไก่ | ไม่เผ็ด',
                  addons: [],
                },
                {
                  name: 'ข้าวต้ม หมู/กุ้ง – จานเล็ก',
                  has_variant: true,
                  quantity: 1,
                  note: 'จานเล็ก กุ้ง',
                  addons: [{ name: 'กุ้ง', quantity: 1 }],
                },
                {
                  name: 'ชา – สูตรร้าน',
                  has_variant: false,
                  quantity: 1,
                  note: '',
                  addons: [],
                },
              ],
            },
          ],
          bill: null,
        });
      default:
        return route.fulfill({ status: 404, body: '' });
    }
  });
  await page.goto(`${origin}/#table=${TABLE}`);

  const grid = page.getByTestId('pos-product-grid');
  const row = grid.getByTestId('pos-category-row');
  const drinksChip = grid.getByTestId('pos-quick-filter-drinks');
  await expect(drinksChip).toBeVisible();
  await expect(row.getByRole('button', { name: 'อาหารจานเดียว' })).toBeVisible();

  const labels = (await row.getByRole('button').allTextContents()).map((text) => text.trim());
  expect(new Set(labels).size, `row chips repeat: ${labels.join(', ')}`).toBe(labels.length);
  await expect(row.locator('[data-chip-key="drinks"]'), 'the drinks category chip').toHaveCount(0);
  await expect(row.locator('[data-chip-key="pick"]'), 'the ตามใจฉัน category chip').toHaveCount(0);
  const drinksLabel = (await drinksChip.textContent())!.trim();
  expect(labels.filter((label) => label === drinksLabel)).toHaveLength(1);

  await drinksChip.click();
  await expect(drinksChip).toHaveAttribute('aria-pressed', 'true');
  const cards = grid.getByTestId('pos-product-card');
  await expect(cards).toHaveCount(drinks.length);
  for (const name of drinks) await expect(cards.filter({ hasText: name })).toHaveCount(1);
  await expect(cards.first()).toContainText('น้ำแข็ง');
  await expect(cards.filter({ hasText: 'ข้าวผัด' })).toHaveCount(0);

  await page.getByRole('button', { name: 'ใบสั่งปัจจุบัน', exact: true }).click();
  const ticket = page.getByRole('dialog');
  await expect(ticket.getByText('ข้าวผัดไก่', { exact: true })).toBeVisible();
  await expect(ticket.getByText('ข้าวต้มกุ้ง (จานเล็ก)', { exact: true })).toBeVisible();
  await expect(ticket.getByText('ชา – สูตรร้าน', { exact: true })).toBeVisible();
  await expect(ticket.getByText('ไม่เผ็ด', { exact: true })).toBeVisible();
  await expect(ticket.getByText('จานเล็ก กุ้ง', { exact: true })).toHaveCount(0);
});

test('Cloud customer menu and option names follow the selected language', async ({
  page,
}, testInfo) => {
  const englishSnapshot = {
    baseLocale: 'th',
    popular: [],
    categories: [{ ...presentation.categories[0], translations: { en: { name: 'Food' } } }],
    products: [
      {
        id: 'p-rice',
        name: 'ข้าว',
        categoryId: 'food',
        tags: [],
        translations: { en: { name: 'Rice', variant_group_name: 'Size' } },
        variant_group_name: 'ขนาด',
        variants: [{ name: 'ใหญ่', sortOrder: 0, translations: { en: { name: 'Large' } } }],
        addonGroups: [
          {
            name: 'เพิ่ม',
            translations: { en: { name: 'Extras' } },
            options: [{ id: 'egg', translations: { en: { name: 'Egg' } } }],
          },
        ],
      },
    ],
  };
  await page.route('**/menu-presentation.json', (route) =>
    route.fulfill({ json: englishSnapshot }),
  );
  await page.route(`${origin}/api/v1/**`, async (route) => {
    switch (new URL(route.request().url()).pathname) {
      case '/api/v1/table-qr/session':
        return route.fulfill({ json: { table_token: TOKEN } });
      case '/api/v1/menu':
        return route.fulfill({
          json: {
            items: [
              {
                id: items[0].id,
                name: 'ข้าว – ใหญ่',
                category: presentation.categories[0].name,
                price_satang: 7000,
                addon_groups: [
                  {
                    name: 'เพิ่ม',
                    min: 0,
                    max: 1,
                    multiple: false,
                    options: [{ id: 'egg', name: 'ไข่', price_satang: 1000 }],
                  },
                ],
              },
            ],
            menu_revision: TABLE,
          },
        });
      case '/api/v1/table-session/orders':
        return route.fulfill({ json: { orders: [], bill: null } });
      default:
        return route.fulfill({ status: 404, body: '' });
    }
  });
  await page.goto(`${origin}/#table=${TABLE}`);
  const card = page.getByTestId('pos-product-card');
  await expect(card).toContainText('ข้าว');
  await page.getByTestId('server-app-language-button').click();
  await expect(card).toContainText('Rice');
  await card.click();
  await expect(page.getByRole('radio', { name: 'Large ฿70.00' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Extras', exact: true })).toBeVisible();
  await expect(page.getByText('Egg', { exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('cloud-english-options.png') });
});

test('the current ticket shows each dish photo, as the serve confirmation does', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const photo = `${'a'.repeat(64)}.webp`;
  const pixel = Buffer.from('UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==', 'base64');
  await page.route('**/menu-presentation.json', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(presentation),
    }),
  );
  await page.route(`${origin}/api/v1/**`, async (route) => {
    const json = (body: unknown) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === `/api/v1/menu-images/${photo}`)
      return route.fulfill({ status: 200, contentType: 'image/webp', body: pixel });
    switch (pathname) {
      case '/api/v1/table-qr/session':
        return json({ table_token: TOKEN });
      case '/api/v1/menu':
        return json({
          items: items.map((item) => (item.name === 'ข้าวผัด' ? { ...item, image: photo } : item)),
          menu_revision: '7c1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d',
          scroll_percent: 87,
        });
      case '/api/v1/table-session/orders':
        return json({
          orders: [
            {
              id: 'sent-order',
              status: 'created',
              pos_order_number: 'ORD-FIXTURE',
              items: [
                { name: 'ข้าวผัด', has_variant: false, quantity: 1, note: '', addons: [] },
                { name: 'โซดา', has_variant: false, quantity: 1, note: '', addons: [] },
              ],
            },
          ],
          bill: null,
        });
      default:
        return route.fulfill({ status: 404, body: '' });
    }
  });
  await page.goto(`${origin}/#table=${TABLE}`);

  const grid = page.getByTestId('pos-product-grid');
  await grid.getByTestId('pos-product-card').filter({ hasText: 'ข้าวผัด' }).first().click();
  await page.getByRole('button', { name: 'ใบสั่งปัจจุบัน', exact: true }).click();
  const ticket = page.getByRole('dialog');
  const thumbs = ticket.getByTestId('server-app-ordered-item-thumb');
  await expect(thumbs).toHaveCount(3);
  const photos = ticket.locator(`img[src$="/api/v1/menu-images/${photo}"]`);
  await expect(photos, 'the new ข้าวผัด and the sent ข้าวผัด both show the photo').toHaveCount(2);
  await expect(thumbs.nth(2)).toContainText('โซ');
  await expect(thumbs.nth(2).locator('img')).toHaveCount(0);
});

test('sending the ticket waits for its own POS ACK and shows kitchen stages per item', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.clock.install();
  const posted: unknown[] = [];
  const orderId = '5e6f7a8b-9c0d-4e1f-8a2b-3c4d5e6f7a8b';
  let acknowledged = false;
  await page.route('**/menu-presentation.json', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(presentation),
    }),
  );
  await page.route(`${origin}/api/v1/**`, async (route) => {
    const json = (body: unknown) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    const pathname = new URL(route.request().url()).pathname;
    switch (pathname) {
      case '/api/v1/table-qr/session':
        return json({ table_token: TOKEN });
      case '/api/v1/menu':
        return json({
          items,
          menu_revision: '7c1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d',
          scroll_percent: 87,
        });
      case '/api/v1/orders':
        posted.push(route.request().postDataJSON());
        return json({ order_id: orderId });
      case '/api/v1/table-session/orders':
        return json({
          orders: [
            { id: 'previous-order', status: 'ready', items: [] },
            ...(posted.length
              ? [
                  {
                    id: orderId,
                    status: acknowledged ? 'pos_accepted' : 'sent_to_pos',
                    pos_order_number: acknowledged ? 'ORD-7' : null,
                    items: [
                      { name: 'ข้าวผัด', quantity: 1, addons: [], status: 'preparing' },
                      { name: 'โซดา', quantity: 1, addons: [], status: 'pending' },
                    ],
                  },
                ]
              : []),
          ],
          bill: null,
        });
      default:
        return route.fulfill({ status: 404, body: '' });
    }
  });
  await page.goto(`${origin}/#table=${TABLE}`);

  const cards = page.getByTestId('pos-product-grid').getByTestId('pos-product-card');
  await cards.filter({ hasText: 'ข้าวผัด' }).first().click();
  await cards.filter({ hasText: 'โซดา' }).first().click();
  await page.getByRole('button', { name: 'ใบสั่งปัจจุบัน', exact: true }).click();
  const ticket = page.getByRole('dialog');
  const addToOrder = ticket.getByRole('button', { name: 'เพิ่มเข้าคำสั่งซื้อ', exact: true });
  await addToOrder.click();
  await expect(page.getByText('โปรดยืนยันออร์เดอร์')).toHaveCount(0);
  const sentButton = ticket.getByTestId('cloud-order-sent');
  await expect(sentButton).toHaveText('รอร้านรับออเดอร์');
  await expect(ticket.getByText('ส่งครัวแล้ว', { exact: true })).toHaveCount(0);
  await expect(ticket.getByRole('listitem').filter({ hasText: 'ข้าวผัด' })).toContainText(
    'รอร้านรับออเดอร์',
  );
  acknowledged = true;
  await page.clock.fastForward(15_000);
  await expect(sentButton).toHaveText('ร้านกำลังดำเนินการกับออเดอร์ของคุณ');
  await expect(ticket.getByRole('listitem').filter({ hasText: 'ข้าวผัด' })).toContainText('กำลังปรุง');
  await expect(ticket.getByRole('listitem').filter({ hasText: 'โซดา' })).toContainText(
    'ร้านรับออเดอร์แล้ว',
  );
  expect(posted).toHaveLength(1);

  await page.keyboard.press('Escape');
  await cards.filter({ hasText: 'โซดา' }).first().click();
  await page.getByRole('button', { name: 'ใบสั่งปัจจุบัน', exact: true }).click();
  await expect(ticket.getByTestId('cloud-order-sent')).toHaveCount(0);
  await expect(addToOrder).toBeEnabled();
});
