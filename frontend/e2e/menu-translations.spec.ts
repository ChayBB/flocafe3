import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { E2E_BASE_URL as BASE, E2E_SERVER_APP_BASE_URL } from './helpers/urls';
import { E2E_PASSWORD, getE2eToken } from './helpers/test-auth';

const owner = () => ({ Authorization: `Bearer ${getE2eToken()}` });
const UI_BASE = process.env.FLO_E2E_UI_ORIGIN || BASE;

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

async function openTranslations(page: Page) {
  await page.goto(`${UI_BASE}/auth/login`);
  await page.getByLabel('Email').fill('owner@flo.local');
  await page.getByLabel('Password').fill(E2E_PASSWORD);
  await page.getByRole('button', { name: 'Sign In' }).click();
  await page.waitForURL(/\/(pos|orders)/, { timeout: 20000 });
  await page.goto(`${UI_BASE}/products?tab=translations`);
  await expect(page.getByTestId('menu-locale-ms')).toBeVisible();
}

async function translation(request: APIRequestContext, productId: string, locale = 'ms') {
  const response = await request.get(`${BASE}/api/menu-translations?locale=${locale}`, {
    headers: owner(),
  });
  expect(response.ok()).toBeTruthy();
  return (await response.json()).entities.product.find(
    (row: { id: string }) => row.id === productId,
  ).translation;
}

test.describe.configure({ mode: 'serial' });

test.describe('Menu translations', () => {
  test.beforeEach(async ({ page }) => {
    const preview = process.env.FLO_E2E_UI_ORIGIN;
    if (!preview) return;
    const origin = new URL(preview);
    if (!['127.0.0.1', 'localhost'].includes(origin.hostname) || origin.protocol !== 'http:') {
      throw new Error('Translation UI preview must be a local development server');
    }
    await page.route(`${origin.origin}/api/**`, async (route) => {
      const url = new URL(route.request().url());
      const response = await route.fetch({ url: `${BASE}${url.pathname}${url.search}` });
      await route.fulfill({ response });
    });
  });
  test.afterEach(async ({ request }) => {
    await setMenuLocales(request, []);
  });

  test('exports the selected language using the product CSV download flow', async ({
    page,
  }, testInfo) => {
    await setMenuLocales(page.request, ['ms']);
    const productId = await createProduct(page.request, 'Export Thai เมนู');
    const saved = await page.request.put(`${BASE}/api/menu-translations/product/${productId}/ms`, {
      headers: owner(),
      data: { name: 'Menu export, "Malay"', status: 'published' },
    });
    expect(saved.ok()).toBeTruthy();
    await openTranslations(page);
    await page.goto(`${UI_BASE}/products`);
    await expect(page.getByRole('button', { name: 'Sales Boost Menu', exact: true })).toBeVisible();
    await page.getByTestId('products-translations-tab').click();
    await expect(page.getByTestId('menu-translations-export')).toBeEnabled();
    await page.getByTestId('menu-translations-export').click();
    const csvDialog = page.getByRole('dialog');
    await expect(csvDialog).toContainText('CSV Import / Export');
    const templateEvent = page.waitForEvent('download');
    await csvDialog.getByRole('button', { name: 'Blank template' }).click();
    expect((await templateEvent).suggestedFilename()).toBe('menu-translations-ms-template.csv');
    const downloadEvent = page.waitForEvent('download');
    await csvDialog.getByRole('button', { name: 'Current data' }).click();
    const download = await downloadEvent;
    expect(download.suggestedFilename()).toBe('menu-translations-ms-export.csv');
    const stream = await download.createReadStream();
    const chunks: Buffer[] = [];
    for await (const chunk of stream!) chunks.push(Buffer.from(chunk));
    const bytes = Buffer.concat(chunks);
    expect(bytes.subarray(0, 3).toString('hex')).toBe('efbbbf');
    expect(bytes.toString('utf8')).toContain('"Menu export, ""Malay"""');
    await csvDialog.locator('input[type="file"]').setInputFiles({
      name: 'translations.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(
        `entity,id,locale,name,status\nproduct,${productId},ms,Imported Malay,published`,
      ),
    });
    await csvDialog.getByRole('button', { name: 'Import', exact: true }).click();
    await expect(csvDialog).toContainText('Translations saved');
    await expect
      .poll(async () => (await translation(page.request, productId))?.name)
      .toBe('Imported Malay');

    await page.screenshot({ path: testInfo.outputPath('translation-export.png') });
  });

  test('the Translations tab adds a menu language and publishes a translated name', async ({
    page,
  }) => {
    const run = Math.random().toString(36).slice(2, 7);
    const name = `Braised feet ${run}`;
    const productId = await createProduct(page.request, name);
    try {
      await page.goto(`${UI_BASE}/auth/login`);
      await page.getByLabel('Email').fill('owner@flo.local');
      await page.getByLabel('Password').fill(E2E_PASSWORD);
      await page.getByRole('button', { name: 'Sign In' }).click();
      await page.waitForURL(/\/(pos|orders)/, { timeout: 20000 });
      await page.goto(`${UI_BASE}/products`);

      await page.getByTestId('products-translations-tab').click();
      await expect(page).toHaveURL(/tab=translations/);
      await page.getByTestId('menu-locale-input').fill('ms');
      await page.getByRole('button', { name: 'Add', exact: true }).click();
      await expect(page.getByTestId('menu-locale-ms')).toBeVisible();

      await page.locator('#products-search').fill(name);
      const rowKey = `product:${productId}`;
      await expect(page.getByTestId(`translation-row-${rowKey}`)).toContainText('Not translated');
      await page.getByTestId(`translation-name-${rowKey}`).fill(`Kaki ayam ${run}`);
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

  test('autosave serializes edits, preserves another row, and saves visibility and deletion', async ({
    page,
  }) => {
    const run = Math.random().toString(36).slice(2, 7);
    const first = await createProduct(page.request, `Autosave A ${run}`);
    const second = await createProduct(page.request, `Autosave B ${run}`);
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started!: () => void;
    const firstStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    let requests = 0;
    let active = 0;
    let maximum = 0;
    try {
      await setMenuLocales(page.request, ['ms']);
      await openTranslations(page);
      await page.locator('#products-search').fill(run);
      await page.route(`**/api/menu-translations/product/${first}/ms`, async (route) => {
        if (route.request().method() !== 'PUT') return route.fallback();
        requests++;
        active++;
        maximum = Math.max(maximum, active);
        const response = await route.fetch({
          url: `${BASE}/api/menu-translations/product/${first}/ms`,
        });
        if (requests === 1) {
          started();
          await held;
        }
        await route.fulfill({ response });
        active--;
      });
      const a = page.getByTestId(`translation-name-product:${first}`);
      const b = page.getByTestId(`translation-name-product:${second}`);
      await a.fill('First text');
      await firstStarted;
      await a.fill('Latest text');
      await b.fill('Another row');
      await expect
        .poll(async () => (await translation(page.request, second))?.name)
        .toBe('Another row');
      release();
      await expect
        .poll(async () => (await translation(page.request, first))?.name)
        .toBe('Latest text');
      await expect(b).toHaveValue('Another row');
      expect(maximum).toBe(1);
      expect(requests).toBe(2);
      await page.getByTestId(`translation-row-product:${first}`).getByRole('checkbox').uncheck();
      await expect.poll(async () => (await translation(page.request, first))?.status).toBe('draft');
      await a.fill('');
      await a.blur();
      await expect.poll(() => translation(page.request, first)).toBeNull();
      await page.screenshot({ path: test.info().outputPath('translations-autosave.png') });
    } finally {
      release();
      await page.request.delete(`${BASE}/api/products/${first}`, { headers: owner() });
      await page.request.delete(`${BASE}/api/products/${second}`, { headers: owner() });
    }
  });

  test('waits for composition, retries failed saves and flushes before switching language', async ({
    page,
  }) => {
    const run = Math.random().toString(36).slice(2, 7);
    const id = await createProduct(page.request, `Compose ${run}`);
    try {
      await setMenuLocales(page.request, ['ms', 'ja']);
      await openTranslations(page);
      await page.locator('#products-search').fill(run);
      const field = page.getByTestId(`translation-name-product:${id}`);
      let requests = 0;
      await page.route(`**/api/menu-translations/product/${id}/ms`, async (route) => {
        if (route.request().method() !== 'PUT') return route.fallback();
        requests++;
        if (requests === 1)
          return route.fulfill({ status: 503, json: { error: 'Synthetic unavailable' } });
        return route.fallback();
      });
      await page.clock.install();
      await field.dispatchEvent('compositionstart');
      await field.fill('Teks lengkap');
      await page.clock.fastForward(800);
      expect(requests).toBe(0);
      await field.dispatchEvent('compositionend');
      await page.clock.fastForward(450);
      await expect(page.getByText('Could not save the translation', { exact: true })).toBeVisible();
      await expect(field).toHaveValue('Teks lengkap');
      await page.getByTestId(`translation-save-product:${id}`).click();
      await expect
        .poll(async () => (await translation(page.request, id))?.name)
        .toBe('Teks lengkap');
      await field.fill('Saved on language switch');
      await page.getByTestId('menu-locale-ja').click();
      await expect
        .poll(async () => (await translation(page.request, id))?.name)
        .toBe('Saved on language switch');
      await expect(field).toHaveValue('');
      expect(await translation(page.request, id, 'ja')).toBeNull();
    } finally {
      await page.request.delete(`${BASE}/api/products/${id}`, { headers: owner() });
    }
  });

  test('groups translated options under their product and shows them in the guest selector', async ({
    page,
    browser,
  }) => {
    const run = Math.random().toString(36).slice(2, 7);
    const created = await page.request.post(`${BASE}/api/products`, {
      headers: owner(),
      data: {
        name: `ข้าวผัด ${run}`,
        price: 60,
        variant_group_name: 'เลือกวัตถุดิบ',
        variants: [
          { name: 'หมู', price: 60 },
          { name: 'กุ้ง', price: 60 },
          { name: 'ไก่', price: 60 },
          { name: 'หมึก', price: 90 },
        ],
      },
    });
    expect(created.status()).toBe(201);
    const product = (await created.json()).product;
    const translated = ['Daging babi', 'Udang', 'Ayam', 'Sotong'];
    const guest = await browser.newContext({
      locale: 'ms-MY',
      viewport: { width: 390, height: 844 },
    });
    try {
      await setMenuLocales(page.request, ['ms']);
      await page.setViewportSize({ width: 1280, height: 1000 });
      await openTranslations(page);
      await page.locator('#products-search').fill(run);
      const group = page.getByTestId(`translation-product-options-${product.id}`);
      await expect(
        group.getByTestId(`translation-variant_group_name-product:${product.id}`),
      ).toBeVisible();
      await group.getByTestId(`translation-name-product:${product.id}`).fill(`Nasi goreng ${run}`);
      await group
        .getByTestId(`translation-variant_group_name-product:${product.id}`)
        .fill('Pilih bahan');
      for (let index = 0; index < product.variants.length; index++) {
        const field = group.getByTestId(`translation-name-variant:${product.variants[index].id}`);
        await field.fill(translated[index]);
        await field.blur();
      }
      await expect
        .poll(async () => (await translation(page.request, product.id))?.variant_group_name)
        .toBe('Pilih bahan');
      await expect
        .poll(async () => {
          const response = await page.request.get(`${BASE}/api/menu-translations?locale=ms`, {
            headers: owner(),
          });
          return (await response.json()).entities.variant
            .filter((row: { parent_id: string }) => row.parent_id === product.id)
            .map((row: { translation: { name: string } | null }) => row.translation?.name);
        })
        .toEqual(translated);
      await page.screenshot({ path: test.info().outputPath('translated-options-desktop.png') });
      await page.setViewportSize({ width: 390, height: 844 });
      await expect
        .poll(() =>
          page.evaluate(
            () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
          ),
        )
        .toBeLessThanOrEqual(1);
      await group
        .getByTestId(`translation-name-variant:${product.variants[0].id}`)
        .scrollIntoViewIfNeeded();
      await page.screenshot({ path: test.info().outputPath('translated-options-mobile.png') });
      const table = await page.request.post(`${BASE}/api/tables`, {
        headers: owner(),
        data: { number: `Options ${run}`, capacity: 2 },
      });
      expect(table.ok()).toBeTruthy();
      const tableId = (await table.json()).table.id;
      const qr = await page.request.post(`${BASE}/api/tables/${tableId}/guest-session`, {
        headers: owner(),
      });
      expect(qr.ok()).toBeTruthy();
      const token = new URL((await qr.json()).url).searchParams.get('t');
      const phone = await guest.newPage();
      await phone.goto(
        `${E2E_SERVER_APP_BASE_URL}/server-standalone?table=${encodeURIComponent(tableId)}&t=${token}`,
      );
      const grid = phone.getByTestId('pos-product-grid');
      await grid.getByPlaceholder('Search menu').fill(run);
      await grid
        .getByTestId('pos-product-card')
        .filter({ hasText: `Nasi goreng ${run}` })
        .click();
      const choices = phone.getByRole('radiogroup', { name: `Nasi goreng ${run}` });
      await expect(choices).toContainText('Pilih bahan');
      for (const name of translated)
        await expect(choices.getByRole('radio', { name: new RegExp(name) })).toBeVisible();
      await expect(choices.getByRole('radio', { name: /Sotong/ })).toContainText('90.00');
      await phone.screenshot({ path: test.info().outputPath('translated-options-guest.png') });
      const unchanged = await page.request.get(`${BASE}/api/products/${product.id}`, {
        headers: owner(),
      });
      expect(unchanged.ok()).toBeTruthy();
      expect(
        (await unchanged.json()).product.variants.map(
          (variant: { price: number }) => variant.price,
        ),
      ).toEqual([60, 60, 60, 90]);
    } finally {
      await guest.close();
      await page.request.delete(`${BASE}/api/products/${product.id}`, { headers: owner() });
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
