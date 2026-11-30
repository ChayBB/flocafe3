import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { E2E_BASE_URL, E2E_SERVER_APP_BASE_URL } from './helpers/urls';
import { leaveStaffLanding } from './helpers/server-app';
import { getE2eToken } from './helpers/test-auth';

const TOKEN_KEY = 'flocafe:server-app-token';
const managerToken = () => getE2eToken('e2e-manager', 'manager@flo.local', 'manager');
const serverToken = () => getE2eToken('e2e-server', 'server@flo.local', 'server');

async function signIn(page: Page, token: string) {
  await page.goto(`${E2E_SERVER_APP_BASE_URL}/server-standalone`);
  await page.evaluate(
    ([key, value]) => {
      localStorage.setItem(key, value);
      const raw = localStorage.getItem('pos-settings');
      const parsed = raw ? JSON.parse(raw) : { state: {} };
      parsed.state = { ...parsed.state, language: 'en' };
      localStorage.setItem('pos-settings', JSON.stringify(parsed));
    },
    [TOKEN_KEY, token],
  );
  await page.reload();
  const landing = page.getByTestId('server-app-staff-profile');
  const toolbar = page.getByTestId('quick-order-toolbar');
  await expect(landing.or(toolbar).first()).toBeVisible();
  if (await landing.isVisible()) await leaveStaffLanding(page);
  // A phone opens on the table list; fold it away to reach the menu.
  const picker = page.getByTestId('server-app-table-picker');
  if (await picker.isVisible()) await page.getByTestId('server-app-table-button').click();
  await expect(toolbar).toBeVisible();
}

async function resetPrefs(page: Page, token: string) {
  const res = await page.request.put(`${E2E_BASE_URL}/api/quick-order/prefs`, {
    headers: { Authorization: `Bearer ${token}` },
    data: { panelState: 'closed', lastTab: 'pinned', pins: null },
  });
  expect(res.ok()).toBeTruthy();
}

test.describe.configure({ mode: 'serial' });

test.describe('Server App Quick Order', () => {
  const run = Math.random().toString(36).slice(2, 7);
  const headers = () => ({ Authorization: `Bearer ${managerToken()}` });
  let plainId = '';
  let optionId = '';
  let soldOutId = '';
  const plainName = `QO plain ${run}`;
  const optionName = `QO option ${run}`;
  const soldOutName = `QO gone ${run}`;
  const cleanup: (() => Promise<unknown>)[] = [];
  let request: APIRequestContext;

  test.beforeAll(async ({ playwright }) => {
    request = await playwright.request.newContext();
    const table = await request.post(`${E2E_BASE_URL}/api/tables`, {
      headers: headers(),
      data: { number: `QO ${run}`, capacity: 4 },
    });
    expect(table.status()).toBe(201);
    const tableId = (await table.json()).table.id;
    cleanup.push(() =>
      request.delete(`${E2E_BASE_URL}/api/tables/${tableId}`, { headers: headers() }),
    );
    const category = await request.post(`${E2E_BASE_URL}/api/categories`, {
      headers: headers(),
      data: { name: `QO cat ${run}` },
    });
    const categoryId = (await category.json()).category.id;
    const group = await request.post(`${E2E_BASE_URL}/api/addon-groups`, {
      headers: headers(),
      data: {
        name: `QO size ${run}`,
        is_required: true,
        min_selection: 1,
        max_selection: 1,
        allow_multiple_quantities: false,
        addons: [
          { name: 'Small', price: 0 },
          { name: 'Large', price: 10 },
        ],
      },
    });
    const groupId = (await group.json()).addon_group.id;
    const make = async (name: string, extra: Record<string, unknown> = {}) => {
      const res = await request.post(`${E2E_BASE_URL}/api/products`, {
        headers: headers(),
        data: {
          name,
          category_id: categoryId,
          price: 45,
          tax_category_id: null,
          tax_behavior: 'exempt',
          ...extra,
        },
      });
      expect(res.status()).toBe(201);
      return String((await res.json()).product.id);
    };
    plainId = await make(plainName);
    optionId = await make(optionName, { addon_group_ids: [groupId] });
    soldOutId = await make(soldOutName);
    const soldOut = await request.put(`${E2E_BASE_URL}/api/smart-menu/products/${soldOutId}`, {
      headers: headers(),
      data: { soldOut: true },
    });
    expect(soldOut.ok()).toBeTruthy();
    for (const id of [plainId, optionId, soldOutId]) {
      cleanup.push(() =>
        request.delete(`${E2E_BASE_URL}/api/products/${id}`, { headers: headers() }),
      );
    }
    cleanup.push(() =>
      request.delete(`${E2E_BASE_URL}/api/addon-groups/${groupId}`, { headers: headers() }),
    );
    cleanup.push(() =>
      request.delete(`${E2E_BASE_URL}/api/categories/${categoryId}`, { headers: headers() }),
    );
  });

  test.afterAll(async () => {
    await request.put(`${E2E_BASE_URL}/api/quick-order/prefs`, {
      headers: headers(),
      data: { panelState: 'closed', lastTab: 'pinned', pins: null },
    });
    for (const step of cleanup.reverse()) await step();
    await request.dispose();
  });

  test('opens, pins, scrolls, unpins and closes; the member button only shows while pinned', async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await resetPrefs(page, managerToken());
    const memberRequests: string[] = [];
    page.on('request', (request) => {
      if (/\/api\/(crm|customers|loyalty|points)/.test(request.url())) {
        memberRequests.push(request.url());
      }
    });
    await signIn(page, managerToken());
    const panel = page.getByTestId('quick-order-panel');
    const catalog = page.getByTestId('pos-catalog-scroll');
    const member = page.getByTestId('quick-order-member');
    await expect(panel).toHaveCount(0);
    await expect(member).toHaveCount(0);

    await page.getByTestId('quick-order-toggle').click();
    await expect(panel).toBeVisible();
    await expect(page.getByTestId('quick-order-toggle')).toHaveCSS(
      'border-top-color',
      'rgb(255, 255, 255)',
    );
    await expect(page.getByTestId('quick-order-toggle').locator('svg')).toHaveAttribute(
      'fill',
      'none',
    );
    await expect(catalog.getByTestId('quick-order-panel')).toHaveCount(1);
    await expect(member).toHaveCount(0);

    await page.getByTestId('quick-order-pin').click();
    await expect(catalog.getByTestId('quick-order-panel')).toHaveCount(0);
    await expect(panel).toBeVisible();
    await expect(member).toBeVisible();
    await expect(member).toBeDisabled();

    await page.waitForTimeout(300);
    const header = page.getByTestId('server-app-header');
    const before = (await header.boundingBox())!.y;
    await catalog.evaluate((node) => node.scrollTo({ top: node.scrollHeight }));
    await page.waitForTimeout(200);
    await expect.poll(async () => (await header.boundingBox())!.y).toBeLessThan(before);
    await expect(page.getByTestId('server-app-table-button')).toBeInViewport();
    await expect(page.getByTestId('server-app-history-button')).toBeInViewport();
    await expect(page.getByTestId('quick-order-toolbar')).toBeInViewport();
    await page.screenshot({ path: testInfo.outputPath('quick-menu-collapsed.png') });

    // Unpinned, the panel rides at the top of the menu and scrolls away with it.
    await page.getByTestId('quick-order-pin').click();
    await expect(member).toHaveCount(0);
    await catalog.evaluate((node) => node.scrollTo({ top: 0 }));
    await expect(catalog.getByTestId('quick-order-panel')).toHaveCount(1);

    await page.getByTestId('quick-order-toggle').click();
    await expect(panel).toHaveCount(0);

    // The chain icon from closed opens and pins at once; closing also unpins.
    await page.getByTestId('quick-order-toggle').click();
    await page.getByTestId('quick-order-pin').click();
    await page.getByTestId('quick-order-toggle').click();
    await expect(panel).toHaveCount(0);
    await expect(page.getByTestId('quick-order-pin')).toHaveAttribute('aria-pressed', 'false');
    expect(memberRequests).toEqual([]);
  });

  test('pins in the edit drawer, adds without a table, keeps repeat taps, blocks sold out and opens options', async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await resetPrefs(page, managerToken());
    const orderPosts: string[] = [];
    page.on('request', (request) => {
      if (request.method() === 'POST' && /\/api\/orders(\/|$)/.test(request.url())) {
        orderPosts.push(request.url());
      }
    });
    await signIn(page, managerToken());
    await expect(page.getByTestId('pos-product-card').first()).toBeVisible();
    await expect(page.locator('[data-testid="menu-card-pin"]')).toHaveCount(0);
    await page.getByTestId('quick-order-toggle').click();
    await page.getByTestId('quick-order-edit-pins').click();
    const pinsDrawer = page.getByTestId('quick-order-pins-drawer');
    for (const name of [plainName, optionName, soldOutName]) {
      await pinsDrawer.getByTestId('quick-order-pins-search').fill(name);
      await pinsDrawer.getByTestId('quick-order-pins-add').click();
    }
    await expect(pinsDrawer.getByTestId('quick-order-pins-list').locator('li')).toHaveCount(3);
    await page.keyboard.press('Escape');
    await expect(pinsDrawer).toBeHidden();
    await expect(page.locator('[data-testid="quick-order-card-pin"]')).toHaveCount(0);
    const pinned = page.getByTestId('quick-order-items').getByTestId('quick-order-card');
    await expect(pinned).toHaveCount(3);
    await expect(pinned.nth(0)).toHaveAttribute('data-product-id', plainId);

    const plainCard = page.locator(
      `[data-testid="quick-order-card"][data-product-id="${plainId}"]`,
    );
    for (let tap = 0; tap < 3; tap += 1) {
      await plainCard.getByTestId('quick-order-add').click();
      await page.waitForTimeout(200);
    }
    await expect(plainCard.getByTestId('quick-order-qty')).toHaveText('3');
    expect((await plainCard.boundingBox())!.width).toBeCloseTo(86.4, 1);
    await expect(plainCard.locator('svg.lucide-pin')).toHaveAttribute('width', '12');
    await expect(page.getByTestId('server-app-cart-button')).toContainText('3');

    const soldOutCard = page.locator(
      `[data-testid="quick-order-card"][data-product-id="${soldOutId}"]`,
    );
    await expect(soldOutCard.getByTestId('quick-order-add')).toBeDisabled();
    await expect(soldOutCard).toContainText('Sold out');

    await page
      .locator(`[data-testid="quick-order-card"][data-product-id="${optionId}"]`)
      .getByTestId('quick-order-add')
      .click();
    // A dish with a required choice opens its options first; nothing is added until it is chosen.
    const optionCard = page.locator(
      `[data-testid="quick-order-card"][data-product-id="${optionId}"]`,
    );
    const addToCart = page.getByRole('button', { name: /^Add to Cart/ });
    await expect(addToCart).toBeDisabled();
    await expect(optionCard.getByTestId('quick-order-qty')).toHaveCount(0);
    await page.locator('div.min-h-14').filter({ hasText: 'Large' }).getByRole('button').click();
    await addToCart.click();
    await expect(optionCard.getByTestId('quick-order-qty')).toHaveText('1');
    await expect(page.getByTestId('server-app-cart-button')).toContainText('4');
    expect(orderPosts).toEqual([]);
    await page.screenshot({ path: testInfo.outputPath('quick-menu-cards.png') });

    await page.getByTestId('server-app-table-button').click();
    await page
      .getByTestId('server-app-table-picker')
      .getByRole('button', { name: new RegExp(`QO ${run}`) })
      .click();
    await page.getByTestId('server-app-cart-button').click();
    await page.getByRole('button', { name: 'Send to kitchen', exact: true }).last().click();
    await expect(page.getByText('Order sent', { exact: true }).first()).toBeVisible();
    await expect(page.getByTestId('quick-order-qty')).toHaveCount(0);
    await page.getByTestId('server-app-table-button').click();
    await page
      .getByTestId('server-app-table-picker')
      .getByRole('button', { name: new RegExp(`QO ${run}`) })
      .click();
    await page.getByTestId('server-app-cart-button').click();
    await expect(
      page.getByTestId('server-app-sent-heading').filter({ visible: true }),
    ).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('quick-order-qty')).toHaveCount(0);

    // Pins and panel state come back after a reload.
    await page.waitForTimeout(600);
    await page.reload();
    const landing = page.getByTestId('server-app-staff-profile');
    if (await landing.isVisible().catch(() => false)) await leaveStaffLanding(page);
    await expect(page.getByTestId('quick-order-panel')).toBeVisible();
    await expect(pinned).toHaveCount(3);
  });

  test('pin menu resizes quick menu text and images together and remembers the size', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await signIn(page, managerToken());
    const image = page.getByTestId('quick-order-image').first();
    const measure = () =>
      image.evaluate((element) => ({
        width: element.getBoundingClientRect().width,
        font: parseFloat(
          getComputedStyle(element.parentElement!.querySelector('.text-xs')!).fontSize,
        ),
      }));
    const before = await measure();
    await page.getByTestId('quick-order-edit-pins').click();
    await page.getByTestId('quick-order-size-toggle').click();
    await page.getByTestId('quick-order-size-larger').click();
    await expect.poll(async () => (await measure()).width).toBeGreaterThan(before.width);
    expect((await measure()).font).toBeGreaterThan(before.font);
    await page.keyboard.press('Escape');
    await page.reload();
    const landing = page.getByTestId('server-app-staff-profile');
    if (await landing.isVisible().catch(() => false)) await leaveStaffLanding(page);
    await expect.poll(async () => (await measure()).width).toBeGreaterThan(before.width);
    await page.screenshot({ path: test.info().outputPath('quick-menu-scaled.png') });
    await page.getByTestId('quick-order-edit-pins').click();
    await page.getByTestId('quick-order-size-toggle').click();
    await page.getByTestId('quick-order-size-smaller').click();
    await expect.poll(async () => (await measure()).width).toBeCloseTo(before.width, 0);
  });

  test('reorders pins, and another staff member keeps their own prefs', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await signIn(page, managerToken());
    await expect(page.getByTestId('quick-order-panel')).toBeVisible();
    await page.getByTestId('quick-order-edit-pins').click();
    const drawer = page.getByTestId('quick-order-pins-drawer');
    await expect(drawer).toBeVisible();
    await drawer.getByRole('button', { name: `Move ${optionName} up`, exact: true }).click();
    await expect(drawer.getByTestId('quick-order-pins-list').locator('li').first()).toHaveAttribute(
      'data-product-id',
      optionId,
    );
    await page.keyboard.press('Escape');
    await expect(
      page.getByTestId('quick-order-items').getByTestId('quick-order-card').first(),
    ).toHaveAttribute('data-product-id', optionId);

    await page.waitForTimeout(600);
    await resetPrefs(page, serverToken());
    await signIn(page, serverToken());
    await expect(page.getByTestId('quick-order-panel')).toHaveCount(0);
    await page.getByTestId('quick-order-toggle').click();
    await expect(
      page.getByTestId('quick-order-panel').getByTestId(`quick-order-card`),
    ).not.toHaveCount(3);
    await expect(
      page.locator(`[data-testid="quick-order-card"][data-product-id="${optionId}"]`),
    ).toHaveCount(0);
  });

  for (const width of [320, 360, 390, 414, 430]) {
    test(`at ${width}px the pinned toolbar and panel never overflow sideways`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await resetPrefs(page, managerToken());
      await signIn(page, managerToken());
      await page.getByTestId('quick-order-toggle').click();
      await page.getByTestId('quick-order-pin').click();
      const fits = async () =>
        page.evaluate(() => {
          const main = document.querySelector('main')!;
          const row = document.querySelector('[data-testid="quick-order-toolbar"]')!.parentElement!;
          return {
            page: document.documentElement.scrollWidth <= window.innerWidth,
            main: main.scrollWidth <= main.clientWidth,
            row: row.scrollWidth <= row.clientWidth + 1,
          };
        });
      expect(await fits()).toEqual({ page: true, main: true, row: true });
      await page.getByTestId('pos-product-search').focus();
      await expect(page.getByTestId('quick-order-pin')).toHaveCount(0);
      expect(await fits()).toEqual({ page: true, main: true, row: true });
    });
  }
});
