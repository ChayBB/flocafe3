import { test, expect, type Page } from '@playwright/test';
import { E2E_BASE_URL, E2E_SERVER_APP_BASE_URL } from './helpers/urls';
import { getE2eToken } from './helpers/test-auth';

const TOKEN_KEY = 'flocafe:server-app-token';
const SHOTS = process.env.SMART_SEARCH_SHOTS;

async function shot(page: Page, name: string) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: false });
}

test('vertical smart toolbar picks tables inline, searches, opens the quick menu and sends to the right table', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const headers = {
    Authorization: `Bearer ${getE2eToken('e2e-manager', 'manager@flo.local', 'manager')}`,
  };
  const run = Math.random().toString(36).slice(2, 6);
  const created: { products: string[]; categories: string[] } = { products: [], categories: [] };
  const setFeatures = (data: Record<string, unknown>) =>
    page.request.put(`${E2E_BASE_URL}/api/staff-ordering/settings`, { headers, data });
  const ordersFor = async (tableId: string) =>
    (
      await (
        await page.request.get(`${E2E_BASE_URL}/api/orders`, {
          headers,
          params: { table_id: tableId, type: 'dine_in', per_page: 5 },
        })
      ).json()
    ).orders as Array<{ items: Array<{ product_name?: string; name?: string }> }>;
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
    const table = async (number: string) => {
      const res = await page.request.post(`${E2E_BASE_URL}/api/tables`, {
        headers,
        data: { number, capacity: 2 },
      });
      return (await res.json()).table as { id: string; number: string };
    };
    const rice = await category(`ข้าว VT ${run}`);
    const fish = await category(`ปลา VT ${run}`);
    const friedRice = await product({
      name: `ข้าวผัด${run}`,
      category_id: rice,
      price: 60,
      variants: [
        { name: 'หมู', price: 60 },
        { name: 'กุ้ง', price: 80 },
      ],
    });
    const pork = friedRice.variants.find((v: { name: string }) => v.name === 'หมู');
    await product({ name: `ปลากะพงนึ่งมะนาว${run}`, category_id: fish, price: 320 });
    const tableA = await table(`VA ${run}`);
    const tableB = await table(`VB ${run} โต๊ะริมหน้าต่างชั้นสองฝั่งสวน`);
    // Enough tables that the picker files them into more than one group tab.
    for (let index = 0; index < 11; index += 1) await table(`VZ ${run} ${index}`);
    expect(
      (
        await setFeatures({
          smartSearch: true,
          verticalLayout: true,
          verticalSmartToolbar: true,
          defaultLayout: 'vertical',
        })
      ).status(),
    ).toBe(200);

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
    // Watch for a microphone request: voice search stays off.
    await page.addInitScript(() => {
      (window as unknown as { __micAsked: boolean }).__micAsked = false;
      const media = navigator.mediaDevices;
      if (media?.getUserMedia) {
        media.getUserMedia = () => {
          (window as unknown as { __micAsked: boolean }).__micAsked = true;
          return Promise.reject(new Error('blocked in test'));
        };
      }
    });
    await page.goto(`${E2E_SERVER_APP_BASE_URL}/server-standalone?table=${tableA.id}`);
    const grid = page.getByTestId('pos-product-grid');
    const toolbar = page.getByTestId('vertical-smart-toolbar');
    const ticket = page.getByTestId('server-app-ticket-panel');
    await expect(grid.getByTestId('pos-product-card').first()).toBeVisible();

    // VT01, VT02, VT12: the tools sit in the sidebar; the header is compact with no table button.
    await expect(toolbar.getByTestId('toolbar-table-button')).toBeVisible();
    await expect(toolbar.getByTestId('toolbar-search-button')).toBeVisible();
    await expect(toolbar.getByTestId('toolbar-quick-menu-button')).toBeVisible();
    await expect(page.getByTestId('server-app-table-button')).toHaveCount(0);
    await expect(page.getByTestId('server-app-table-picker')).toHaveCount(0);
    await expect(page.getByTestId('pos-product-search')).toHaveCount(0);
    const header = page.getByTestId('server-app-header');
    await expect(header).toHaveAttribute('data-compact', 'true');
    expect((await header.boundingBox())!.height).toBeLessThanOrEqual(86);
    // VT04: the real table name and status.
    await expect(toolbar.getByTestId('toolbar-table-name')).toHaveText(tableA.number);
    await expect(toolbar.getByTestId('toolbar-table-status')).toHaveAttribute(
      'data-table-tone',
      'available',
    );
    // VT13, VT14, VT15: history, QR and the floating cart stay reachable.
    await expect(page.getByTestId('server-app-history-button')).toBeVisible();
    await expect(page.getByTestId('server-app-table-qr-button')).toBeEnabled();
    await expect(page.getByTestId('server-app-cart-button')).toBeVisible();
    await shot(page, 'vt-01-vertical-menu');

    // VT06, VT07: search opens beside the sidebar, focused, through the shared engine.
    await toolbar.getByTestId('toolbar-search-button').click();
    const search = grid.getByTestId('pos-product-search');
    await expect(search).toBeFocused();
    await search.fill(`ข้าวผัด${run}หมู`);
    const first = grid.getByTestId('smart-search-result').first();
    await expect(first).toHaveAttribute('data-variant-id', String(pork.id));
    await expect(grid.getByTestId('smart-search-summary')).toBeVisible();
    await shot(page, 'vt-03-search-panel');
    await first.click();
    await expect(page.getByRole('radio', { name: /หมู/ })).toBeChecked();
    await page.getByRole('button', { name: /เพิ่มลงตะกร้า|Add to Cart/ }).click();
    await expect(ticket).toContainText(`ข้าวผัด${run}`);
    // VT08: closing search brings the menu back and keeps the words for next time.
    await grid.getByTestId('pos-search-close').click();
    await expect(page.getByTestId('pos-product-search')).toHaveCount(0);
    await expect(grid.getByTestId('pos-product-card').first()).toBeVisible();
    await toolbar.getByTestId('toolbar-search-button').click();
    await expect(grid.getByTestId('pos-product-search')).toHaveValue(`ข้าวผัด${run}หมู`);
    await toolbar.getByTestId('toolbar-search-button').click();

    // VT09: the quick menu fills the panel with its own tabs; a category gives the menu back.
    await toolbar.getByTestId('toolbar-quick-menu-button').click();
    await expect(page.getByTestId('quick-menu-panel')).toBeVisible();
    await expect(page.getByTestId('quick-menu-panel').getByRole('tab').first()).toBeVisible();
    await shot(page, 'vt-04-quick-menu');
    await page.getByTestId('pos-sidebar-categories').getByRole('button').first().click();
    await expect(page.getByTestId('quick-menu-panel')).toHaveCount(0);
    await expect(ticket).toContainText(`ข้าวผัด${run}`);

    // TS01-TS07, TS14: the table panel shows the real group tabs beside the sidebar.
    await toolbar.getByTestId('toolbar-table-button').click();
    const panel = page.getByTestId('server-app-table-picker');
    await expect(panel).toBeVisible();
    await expect(page.getByTestId('pos-category-sidebar')).toBeVisible();
    await expect(toolbar.getByTestId('toolbar-table-button')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    const tabs = panel.getByTestId('server-app-table-tabs').getByRole('tab');
    expect(await tabs.count()).toBeGreaterThan(1);
    await expect(panel.getByRole('button', { name: new RegExp(`VA ${run}`) })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await shot(page, 'vt-02-table-panel');
    const before = await panel.getByRole('button', { pressed: false }).allTextContents();
    await tabs.nth(1).click();
    const after = await panel.getByRole('button', { pressed: false }).allTextContents();
    expect(after.join('|')).not.toBe(before.join('|'));
    await shot(page, 'vt-02b-table-panel-second-group');
    // TS11: closing without picking keeps the table and returns to the menu.
    await panel.getByTestId('table-panel-close').click();
    await expect(page.getByTestId('server-app-table-picker')).toHaveCount(0);
    await expect(toolbar.getByTestId('toolbar-table-name')).toHaveText(tableA.number);

    // VT05: unsent items stop a silent table switch.
    const pickTableB = async () => {
      await toolbar.getByTestId('toolbar-table-button').click();
      const tableTabs = page.getByTestId('server-app-table-tabs').getByRole('tab');
      const count = await tableTabs.count();
      for (let index = 0; index < count; index += 1) {
        const card = page
          .getByTestId('server-app-table-picker')
          .getByRole('button', { name: new RegExp(`VB ${run}`) });
        if (await card.count()) {
          await card.click();
          return;
        }
        await tableTabs.nth((index + 1) % count).click();
      }
      throw new Error('table B not found in any group');
    };
    await pickTableB();
    const guard = page.getByTestId('table-switch-guard');
    await expect(guard).toBeVisible();
    await guard.getByTestId('table-switch-stay').click();
    await expect(toolbar.getByTestId('toolbar-table-name')).toHaveText(tableA.number);
    await expect(ticket).toContainText(`ข้าวผัด${run}`);
    await pickTableB();
    await page.getByTestId('table-switch-guard').getByTestId('table-switch-move').click();
    // TS09, TS10, TS15: back on the menu with the long table name in the sidebar.
    await expect(page.getByTestId('server-app-table-picker')).toHaveCount(0);
    await expect(toolbar.getByTestId('toolbar-table-name')).toHaveText(tableB.number);
    await expect(ticket).toContainText(`ข้าวผัด${run}`);
    await shot(page, 'vt-05-after-table-switch');

    // VT24, VT25: the order lands on the chosen table, once.
    await page.getByTestId('server-app-cart-button').click();
    await shot(page, 'vt-10-cart');
    await page
      .getByRole('button', { name: /ส่งเข้าครัว|Send to kitchen/ })
      .first()
      .click();
    await expect.poll(async () => (await ordersFor(tableB.id)).length).toBe(1);
    expect(await ordersFor(tableA.id)).toHaveLength(0);
    await page.keyboard.press('Escape');

    // VT10, VT11: categories scroll on their own and the tools stay put.
    const list = page.getByTestId('pos-sidebar-categories');
    expect(await list.evaluate((node) => getComputedStyle(node).overflowY)).toBe('auto');
    // Let any smooth menu scroll finish before measuring.
    const settledTop = async () => {
      let last = Number.NaN;
      for (;;) {
        const top = (await toolbar.boundingBox())!.y;
        if (Math.abs(top - last) <= 0.5) return top;
        last = top;
        await page.waitForTimeout(250);
      }
    };
    const toolTop = await settledTop();
    const navBox = (await page.getByTestId('pos-category-sidebar').boundingBox())!;
    await page.getByTestId('pos-catalog-scroll').evaluate((node) => {
      node.scrollTo({ top: node.scrollHeight });
      document.scrollingElement?.scrollTo({ top: document.scrollingElement.scrollHeight });
    });
    expect(Math.abs((await settledTop()) - toolTop)).toBeLessThanOrEqual(1);
    expect(
      Math.abs(
        (await page.getByTestId('pos-category-sidebar').boundingBox())!.height - navBox.height,
      ),
    ).toBeLessThanOrEqual(1);
    // The More button scrolls to hidden categories and leaves once the last one shows.
    await list.evaluate((node) => {
      node.scrollTop = 0;
      const filler = document.createElement('li');
      filler.dataset.testFiller = '1';
      filler.style.height = `${node.clientHeight * 2}px`;
      node.querySelector('ul')!.append(filler);
    });
    const more = page.getByTestId('pos-sidebar-more');
    await expect(more).toBeVisible();
    expect((await more.boundingBox())!.y + 44).toBeLessThanOrEqual(844);
    await more.click();
    await expect.poll(() => list.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
    await list.evaluate((node) => node.scrollTo({ top: node.scrollHeight }));
    await expect(more).toHaveCount(0);
    await list.evaluate((node) => node.querySelector('[data-test-filler]')!.remove());
    expect(Math.abs((await settledTop()) - toolTop)).toBeLessThanOrEqual(1);

    // VT17: the layout survives a reload.
    await page.reload();
    await expect(page.getByTestId('vertical-smart-toolbar')).toBeVisible();

    // VT21, overflow: every width keeps the page inside the screen.
    for (const width of [320, 360, 375, 414, 430, 768, 1024]) {
      await page.setViewportSize({ width, height: 844 });
      const extra = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(extra, `no horizontal overflow at ${width}px`).toBeLessThanOrEqual(1);
      await shot(page, `vt-07-width-${width}`);
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByTestId('server-app-theme-button').click();
    await expect(page.locator('.dark').first()).toBeAttached();
    await shot(page, 'vt-08-dark');
    await page.getByTestId('server-app-theme-button').click();

    // Profile settings show the toolbar switches.
    await page.getByTestId('server-app-open-profile').click();
    await page
      .getByRole('button', { name: /ตั้งค่าการใช้งาน|Preferences/ })
      .first()
      .click();
    await expect(page.getByTestId('ordering-toolbar-settings')).toBeVisible();
    await page.getByTestId('ordering-toolbar-settings').scrollIntoViewIfNeeded();
    await shot(page, 'vt-06-settings');

    // VT19: no microphone control and no microphone request.
    await expect(page.locator('[data-testid*="mic"], [aria-label*="ไมโครโฟน"]')).toHaveCount(0);
    expect(
      await page.evaluate(() => (window as unknown as { __micAsked: boolean }).__micAsked),
    ).toBe(false);

    // VT23: turning the toolbar off returns the plain vertical layout and the header table button.
    expect((await setFeatures({ verticalSmartToolbar: false })).status()).toBe(200);
    await page.reload();
    await expect(page.getByTestId('pos-category-sidebar')).toBeVisible();
    await expect(page.getByTestId('vertical-smart-toolbar')).toHaveCount(0);
    await expect(page.getByTestId('server-app-table-button')).toBeVisible();
    await expect(page.getByTestId('server-app-header')).not.toHaveAttribute('data-compact', 'true');
  } finally {
    await setFeatures({
      smartSearch: false,
      verticalLayout: false,
      verticalSmartToolbar: true,
      defaultLayout: 'standard',
    });
    for (const id of created.products) {
      await page.request.delete(`${E2E_BASE_URL}/api/products/${id}`, { headers });
    }
    for (const id of created.categories) {
      await page.request.delete(`${E2E_BASE_URL}/api/categories/${id}`, { headers });
    }
  }
});
