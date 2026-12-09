import { test, expect } from '@playwright/test';
import { E2E_BASE_URL as BASE, E2E_SERVER_APP_BASE_URL } from './helpers/urls';
import { E2E_PASSWORD, getE2eToken } from './helpers/test-auth';

const TOKEN_KEY = 'flocafe:server-app-token';

test('a product with an extra category shows under it on the POS and in the Server App', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const headers = { Authorization: `Bearer ${getE2eToken()}` };
  const run = Math.random().toString(36).slice(2, 7);
  const created: { products: string[]; categories: string[]; tables: string[] } = {
    products: [],
    categories: [],
    tables: [],
  };
  const setFeatures = (data: Record<string, unknown>) =>
    page.request.put(`${BASE}/api/staff-ordering/settings`, { headers, data });

  try {
    const category = async (name: string) => {
      const res = await page.request.post(`${BASE}/api/categories`, {
        headers,
        data: { name, sort_order: -100 },
      });
      expect(res.status()).toBe(201);
      const id = String((await res.json()).category.id);
      created.categories.push(id);
      return id;
    };
    const mainId = await category(`Rice ${run}`);
    const extraId = await category(`Fried ${run}`);
    const spareId = await category(`Spare ${run}`);
    const productName = `Fried rice ${run}`;
    const product = await page.request.post(`${BASE}/api/products`, {
      headers,
      data: {
        name: productName,
        category_id: mainId,
        price: 60,
        tax_category_id: null,
        tax_behavior: 'exempt',
      },
    });
    expect(product.status()).toBe(201);
    const productId = String((await product.json()).product.id);
    created.products.push(productId);

    await page.goto(`${BASE}/auth/login`);
    await page.getByLabel('Email').fill('owner@flo.local');
    await page.getByLabel('Password').fill(E2E_PASSWORD);
    await page.getByRole('button', { name: 'Sign In' }).click();
    await page.waitForURL(/\/(pos|orders)/, { timeout: 20000 });
    await page.goto(`${BASE}/products`);

    const row = page.getByRole('row').filter({ hasText: productName });
    await row.getByRole('button').first().click();
    await expect(page.getByTestId('product-category-select')).toHaveValue(mainId);
    await expect(page.getByTestId('product-extra-category-select')).toHaveCount(0);

    const add = page.getByTestId('product-extra-category-add');
    await add.click();
    await add.click();
    const extras = page.getByTestId('product-extra-category-select');
    await expect(extras).toHaveCount(2);
    await expect(extras.first().locator(`option[value="${mainId}"]`)).toHaveCount(0);
    await extras.first().selectOption(extraId);
    await expect(extras.nth(1).locator(`option[value="${extraId}"]`)).toHaveCount(0);
    await extras.nth(1).selectOption(spareId);
    await page.getByTestId('product-extra-category-remove').nth(1).click();
    await expect(extras).toHaveCount(1);
    await page.getByRole('button', { name: 'Update Product', exact: true }).click();
    await expect(page.getByTestId('product-category-select')).toBeHidden();

    const stored = await (
      await page.request.get(`${BASE}/api/products/${productId}`, { headers })
    ).json();
    expect(stored.product.category_id).toBe(mainId);
    expect(stored.product.extra_category_ids).toEqual([extraId]);

    await page.reload();
    await page
      .getByRole('row')
      .filter({ hasText: productName })
      .getByRole('button')
      .first()
      .click();
    await expect(page.getByTestId('product-extra-category-select')).toHaveCount(1);
    await expect(page.getByTestId('product-extra-category-select')).toHaveValue(extraId);
    await page.keyboard.press('Escape');

    await page.goto(`${BASE}/pos`);
    const grid = page.getByTestId('pos-product-grid');
    await grid.getByRole('button', { name: `Fried ${run}`, exact: true }).click();
    await expect(grid.getByTestId('pos-product-card').filter({ hasText: productName })).toHaveCount(
      1,
    );
    await grid.getByRole('button', { name: `Spare ${run}`, exact: true }).click();
    await expect(grid.getByTestId('pos-product-card').filter({ hasText: productName })).toHaveCount(
      0,
    );

    expect((await setFeatures({ smartSearch: true })).status()).toBe(200);
    const table = await page.request.post(`${BASE}/api/tables`, {
      headers,
      data: { number: `XC ${run}`, capacity: 2 },
    });
    expect(table.status()).toBe(201);
    const tableId = String((await table.json()).table.id);
    created.tables.push(tableId);
    await page.goto(`${E2E_SERVER_APP_BASE_URL}/server-standalone`);
    await page.evaluate(
      ([key, token]) => localStorage.setItem(key, token),
      [TOKEN_KEY, getE2eToken('e2e-server', 'server@flo.local', 'server')],
    );
    await page.goto(`${E2E_SERVER_APP_BASE_URL}/server-standalone?table=${tableId}`);
    const staffGrid = page.getByTestId('pos-product-grid');
    await expect(staffGrid.getByTestId('pos-product-card').first()).toBeVisible();
    for (const id of [mainId, extraId]) {
      await expect(
        staffGrid
          .locator(`[data-category-section="${id}"]`)
          .getByTestId('pos-product-card')
          .filter({ hasText: productName }),
      ).toHaveCount(1);
    }
    await expect(staffGrid.locator(`[data-category-section="${spareId}"]`)).toHaveCount(0);

    await staffGrid
      .getByRole('button', { name: `Fried ${run}`, exact: true })
      .first()
      .click();
    const search = staffGrid.getByTestId('pos-product-search');
    await search.click();
    await search.fill(productName);
    await staffGrid.getByTestId('smart-search-scope').click();
    await expect(staffGrid.getByTestId('smart-search-scope')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(
      staffGrid.getByTestId('smart-search-result').filter({ hasText: productName }),
    ).toHaveCount(1);
  } finally {
    await setFeatures({ smartSearch: false });
    for (const id of created.products) {
      await page.request.delete(`${BASE}/api/products/${id}`, { headers });
    }
    for (const id of created.categories) {
      await page.request.delete(`${BASE}/api/categories/${id}`, { headers });
    }
    for (const id of created.tables) {
      await page.request.delete(`${BASE}/api/tables/${id}`, { headers });
    }
  }
});
