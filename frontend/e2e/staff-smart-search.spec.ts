import { test, expect, type Page } from '@playwright/test';
import { E2E_BASE_URL, E2E_SERVER_APP_BASE_URL } from './helpers/urls';
import { getE2eToken } from './helpers/test-auth';

const TOKEN_KEY = 'flocafe:server-app-token';
const SHOTS = process.env.SMART_SEARCH_SHOTS;

async function shot(page: Page, name: string) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: false });
}

test('staff smart search finds a dish with its option, keeps the cart across layouts, and turns off cleanly', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const headers = {
    Authorization: `Bearer ${getE2eToken('e2e-manager', 'manager@flo.local', 'manager')}`,
  };
  const created: { products: string[]; categories: string[] } = { products: [], categories: [] };
  const setFeatures = (data: Record<string, unknown>) =>
    page.request.put(`${E2E_BASE_URL}/api/staff-ordering/settings`, { headers, data });
  try {
    const category = async (name: string) => {
      const res = await page.request.post(`${E2E_BASE_URL}/api/categories`, {
        headers,
        data: { name },
      });
      expect(res.status()).toBe(201);
      const id = (await res.json()).category.id;
      created.categories.push(id);
      return id;
    };
    const product = async (data: Record<string, unknown>) => {
      const res = await page.request.post(`${E2E_BASE_URL}/api/products`, {
        headers,
        data: { tax_category_id: null, tax_behavior: 'exempt', ...data },
      });
      expect(res.status()).toBe(201);
      const body = (await res.json()).product;
      created.products.push(body.id);
      return body;
    };
    const rice = await category('ข้าว / จานเดียว');
    const fish = await category('ปลา');
    const friedRice = await product({
      name: 'ข้าวผัด',
      category_id: rice,
      price: 60,
      variants: [
        { name: 'หมู', price: 60 },
        { name: 'ไก่', price: 60 },
        { name: 'กุ้ง', price: 80 },
      ],
    });
    const pork = friedRice.variants.find((v: { name: string }) => v.name === 'หมู');
    await product({ name: 'ปลากะพงนึ่งมะนาว', category_id: fish, price: 320 });
    await product({ name: 'ปลากะพงทอดน้ำปลา', category_id: fish, price: 300 });
    expect(
      (
        await setFeatures({
          smartSearch: true,
          verticalLayout: true,
          verticalSmartToolbar: false,
        })
      ).status(),
    ).toBe(200);

    const tableName = `SS ${Math.random().toString(36).slice(2, 6)}`;
    const table = await page.request.post(`${E2E_BASE_URL}/api/tables`, {
      headers,
      data: { number: tableName, capacity: 2 },
    });
    const tableId = (await table.json()).table.id;

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${E2E_SERVER_APP_BASE_URL}/server-standalone`);
    await page.evaluate(
      ([key, token]) => {
        localStorage.setItem(key, token);
        const raw = localStorage.getItem('pos-settings');
        const parsed = raw ? JSON.parse(raw) : { state: {} };
        parsed.state = { ...parsed.state, language: 'th' };
        localStorage.setItem('pos-settings', JSON.stringify(parsed));
      },
      [TOKEN_KEY, getE2eToken('e2e-server', 'server@flo.local', 'server')],
    );
    await page.goto(`${E2E_SERVER_APP_BASE_URL}/server-standalone?table=${tableId}`);
    const grid = page.getByTestId('pos-product-grid');
    await expect(grid.getByTestId('pos-product-card').first()).toBeVisible();
    await shot(page, '01-standard-layout');

    // S01: the dish with the named option comes first; picking it opens the customizer with pork chosen.
    const search = grid.getByTestId('pos-product-search');
    await search.click();
    await search.fill('ข้าวผัดหมู');
    const first = grid.getByTestId('smart-search-result').first();
    await expect(first).toHaveAttribute('data-variant-id', String(pork.id));
    await expect(first).toContainText('ข้าวผัดหมู');
    await expect(grid.getByTestId('smart-search-summary')).toBeVisible();
    await shot(page, '02-search-khao-phat-mu');
    await first.click();
    await expect(page.getByRole('radio', { name: /หมู/ })).toBeChecked();
    await shot(page, '03-variant-preselected');
    await page.getByRole('button', { name: /เพิ่มลงตะกร้า|Add to Cart/ }).click();
    const ticket = page.getByTestId('server-app-ticket-panel');
    await expect(ticket).toContainText('ข้าวผัด');

    // S03: spaced words give the same first result.
    await search.fill('ข้าว ผัด หมู');
    await expect(grid.getByTestId('smart-search-result').first()).toHaveAttribute(
      'data-variant-id',
      String(pork.id),
    );
    // S12: no match shows the empty state.
    await search.fill('พิซซ่าฮาวาย');
    await expect(grid.getByTestId('smart-search-empty')).toBeVisible();
    await search.fill('');

    // Switching to the vertical layout in the profile keeps the draft and the table.
    await page.getByTestId('server-app-open-profile').click();
    await page
      .getByRole('button', { name: /ตั้งค่าการใช้งาน|Preferences/ })
      .first()
      .click();
    await page.getByTestId('ordering-layout-vertical').click();
    await shot(page, '04-layout-settings');
    await page.getByTestId('ordering-layout-save').click();
    await page
      .getByRole('button', { name: /ย้อนกลับ|Back/ })
      .first()
      .click();
    await page
      .getByRole('button', { name: /ย้อนกลับ|Back/ })
      .first()
      .click();
    const sidebar = page.getByTestId('pos-category-sidebar');
    await expect(sidebar).toBeVisible();
    await expect(sidebar).toContainText('ปลา');
    await expect(ticket).toContainText('ข้าวผัด');
    expect(new URL(page.url()).searchParams.get('table')).toBe(tableId);
    // The tables sit at the top of the category list, folded to the chosen table.
    const tableToggle = sidebar.getByTestId('sidebar-table-toggle');
    await expect(tableToggle).toContainText(tableName);
    await expect(page.getByTestId('server-app-table-picker')).toHaveCount(1);
    await tableToggle.click();
    await sidebar
      .getByRole('button', { name: new RegExp(tableName) })
      .last()
      .click();
    await expect(tableToggle).toHaveAttribute('aria-expanded', 'false');
    await expect(ticket).toContainText('ข้าวผัด');
    await shot(page, '05-vertical-layout');
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(1);

    // S04/S05 in the vertical layout: the same engine.
    await search.click();
    await search.fill('ปลากะพง');
    await expect(grid.getByTestId('smart-search-result')).toHaveCount(2);
    await shot(page, '06-search-pla-kaphong');
    await search.fill('กะพงมะนาว');
    await expect(grid.getByTestId('smart-search-result')).toHaveCount(1);
    await grid.getByTestId('smart-search-result').first().click();
    await expect(ticket).toContainText('ปลากะพงนึ่งมะนาว');
    await search.fill('');

    // The layout is remembered after a reload.
    await page.reload();
    await expect(page.getByTestId('pos-category-sidebar')).toBeVisible();

    for (const width of [320, 360, 375, 414, 430, 768, 1024]) {
      await page.setViewportSize({ width, height: 844 });
      const extra = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(extra, `no horizontal overflow at ${width}px`).toBeLessThanOrEqual(1);
      await shot(page, `07-vertical-${width}`);
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByTestId('server-app-theme-button').click();
    await expect(page.locator('html.dark, body.dark, .dark').first()).toBeAttached();
    await shot(page, '08-vertical-dark');
    await page.getByTestId('server-app-theme-button').click();

    // L16: with the switches off, the plain search comes back; the staff member's own layout stays.
    expect((await setFeatures({ smartSearch: false, verticalLayout: false })).status()).toBe(200);
    await page.reload();
    await expect(page.getByTestId('pos-category-sidebar')).toBeVisible();
    // Choosing Standard in Preferences brings the top category row back.
    await page.getByTestId('server-app-open-profile').click();
    await page
      .getByRole('button', { name: /ตั้งค่าการใช้งาน|Preferences/ })
      .first()
      .click();
    await page.getByTestId('ordering-layout-standard').click();
    await page.getByTestId('ordering-layout-save').click();
    await page
      .getByRole('button', { name: /ย้อนกลับ|Back/ })
      .first()
      .click();
    await page
      .getByRole('button', { name: /ย้อนกลับ|Back/ })
      .first()
      .click();
    await expect(page.getByTestId('pos-category-row')).toBeVisible();
    await expect(page.getByTestId('pos-category-sidebar')).toHaveCount(0);
    await page.getByTestId('pos-product-search').click();
    await page.getByTestId('pos-product-search').fill('ข้าวผัด');
    await expect(page.getByTestId('smart-search-results')).toHaveCount(0);
    await expect(page.getByTestId('pos-product-card').filter({ hasText: 'ข้าวผัด' })).toBeVisible();
  } finally {
    await setFeatures({
      smartSearch: false,
      verticalLayout: false,
      foodDictionary: false,
      verticalSmartToolbar: true,
    });
    for (const id of created.products) {
      await page.request.delete(`${E2E_BASE_URL}/api/products/${id}`, { headers });
    }
    for (const id of created.categories) {
      await page.request.delete(`${E2E_BASE_URL}/api/categories/${id}`, { headers });
    }
  }
});
