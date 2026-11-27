import { test, expect, type APIRequestContext } from '@playwright/test';
import { E2E_BASE_URL as BASE, E2E_SERVER_APP_BASE_URL } from './helpers/urls';
import { E2E_PASSWORD, getE2eToken } from './helpers/test-auth';

const owner = () => ({ Authorization: `Bearer ${getE2eToken()}` });

async function setMenuLocales(request: APIRequestContext, locales: string[]) {
  const res = await request.put(`${BASE}/api/menu-translations/settings`, {
    headers: owner(),
    data: { locales },
  });
  expect(res.ok()).toBeTruthy();
  return (await res.json()) as { base_locale: string; locales: string[] };
}

async function createProduct(request: APIRequestContext, name: string) {
  const res = await request.post(`${BASE}/api/products`, {
    headers: owner(),
    data: { name, price: 90 },
  });
  expect(res.status()).toBe(201);
  return (await res.json()).product.id as string;
}

test.describe.configure({ mode: 'serial' });

test.describe('Menu translations', () => {
  test.afterEach(async ({ request }) => {
    await setMenuLocales(request, []);
  });

  test('the Translations tab adds a menu language and publishes a translated name', async ({
    page,
  }) => {
    const run = Math.random().toString(36).slice(2, 7);
    const name = `Braised feet ${run}`;
    const productId = await createProduct(page.request, name);
    try {
      await page.goto(`${BASE}/auth/login`);
      await page.getByLabel('Email').fill('owner@flo.local');
      await page.getByLabel('Password').fill(E2E_PASSWORD);
      await page.getByRole('button', { name: 'Sign In' }).click();
      await page.waitForURL(/\/(pos|orders)/, { timeout: 20000 });
      await page.goto(`${BASE}/products`);

      await page.getByTestId('products-translations-tab').click();
      await expect(page).toHaveURL(/tab=translations/);
      await page.getByTestId('menu-locale-input').fill('ms');
      await page.getByRole('button', { name: 'Add', exact: true }).click();
      await expect(page.getByTestId('menu-locale-ms')).toBeVisible();

      await page.locator('#products-search').fill(name);
      const rowKey = `product:${productId}`;
      await expect(page.getByTestId(`translation-row-${rowKey}`)).toContainText('Not translated');
      await page.getByTestId(`translation-name-${rowKey}`).fill(`Kaki ayam ${run}`);
      await page.getByTestId(`translation-save-${rowKey}`).click();
      await expect(page.getByTestId(`translation-row-${rowKey}`)).toContainText('Shown to guests');

      const list = await page.request.get(`${BASE}/api/menu-translations?locale=ms`, {
        headers: owner(),
      });
      const row = (await list.json()).entities.product.find(
        (entry: { id: string }) => entry.id === productId,
      );
      expect(row.translation).toMatchObject({ name: `Kaki ayam ${run}`, status: 'published' });
    } finally {
      await page.request.delete(`${BASE}/api/products/${productId}`, { headers: owner() });
    }
  });

  test.describe('guest phone', () => {
    test.use({ locale: 'ms-MY' });

    test('a guest phone in Malay sees the Malay menu and can switch back', async ({ page }) => {
      const run = Math.random().toString(36).slice(2, 7);
      const name = `Chicken rice ${run}`;
      const productId = await createProduct(page.request, name);
      try {
        const settings = await setMenuLocales(page.request, ['ms']);
        const saved = await page.request.put(
          `${BASE}/api/menu-translations/product/${productId}/ms`,
          { headers: owner(), data: { name: `Nasi ayam ${run}`, status: 'published' } },
        );
        expect(saved.ok()).toBeTruthy();

        const table = await page.request.post(`${BASE}/api/tables`, {
          headers: owner(),
          data: { number: `MT ${run}`, capacity: 2 },
        });
        expect(table.ok()).toBeTruthy();
        const tableId = (await table.json()).table.id as string;
        const qr = await page.request.post(`${BASE}/api/tables/${tableId}/guest-session`, {
          headers: owner(),
        });
        const token = new URL((await qr.json()).url as string).searchParams.get('t') as string;

        await page.goto(
          `${E2E_SERVER_APP_BASE_URL}/server-standalone?table=${encodeURIComponent(tableId)}&t=${token}`,
        );
        const grid = page.getByTestId('pos-product-grid');
        await grid.getByPlaceholder('Search menu').fill(run);
        await expect(grid.getByText(`Nasi ayam ${run}`)).toBeVisible();
        await expect(grid.getByText(name)).toHaveCount(0);
        await expect(page.getByTestId('server-app-menu-locale')).toHaveText('MS');

        // The guest steps through the menu's languages until its own base text comes back.
        const button = page.getByTestId('server-app-language-button');
        for (let i = 0; i < 3 && (await grid.getByText(name).count()) === 0; i++) {
          await button.click();
        }
        await expect(grid.getByText(name)).toBeVisible();
        expect(settings.base_locale).not.toBe('ms');
      } finally {
        await page.request.delete(`${BASE}/api/products/${productId}`, { headers: owner() });
      }
    });
  });
});
