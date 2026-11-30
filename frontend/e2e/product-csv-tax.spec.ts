import { test, expect } from '@playwright/test';
import { E2E_BASE_URL as BASE } from './helpers/urls';
import { E2E_PASSWORD } from './helpers/test-auth';
const UI = process.env.FLO_E2E_UI_ORIGIN || BASE;

test('product CSV defaults to destination tax and optionally exports tax assignments', async ({
  page,
}, testInfo) => {
  const origin = new URL(UI);
  if (!['127.0.0.1', 'localhost'].includes(origin.hostname)) throw new Error('Local preview only');
  if (UI !== BASE)
    await page.route(`${origin.origin}/api/**`, async (route) => {
      const url = new URL(route.request().url());
      const response = await route.fetch({ url: `${BASE}${url.pathname}${url.search}` });
      await route.fulfill({ response });
    });
  await page.goto(`${UI}/auth/login`);
  await page.locator('#email').fill('owner@flo.local');
  await page.locator('#password').fill(E2E_PASSWORD);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL(/\/(pos|orders)/);
  await page.goto(`${UI}/products`);
  await page.getByRole('button', { name: 'CSV', exact: true }).click();
  const dialog = page.getByRole('dialog');
  const tax = dialog.getByTestId('csv-include-tax');
  await expect(tax).not.toBeChecked();
  const downloadHeaders = async () => {
    const pending = page.waitForEvent('download');
    await dialog.getByRole('button', { name: 'Current data', exact: true }).click();
    const stream = await (await pending).createReadStream();
    const chunks: Buffer[] = [];
    for await (const chunk of stream!) chunks.push(Buffer.from(chunk));
    return Buffer.concat(chunks)
      .toString('utf8')
      .replace(/^\uFEFF/, '')
      .split('\n')[0]
      .split(',');
  };
  let headers = await downloadHeaders();
  expect(headers).not.toContain('tax_category');
  expect(headers).not.toContain('tax_behavior');
  await tax.check();
  headers = await downloadHeaders();
  expect(headers).toContain('tax_category');
  expect(headers).toContain('tax_behavior');
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('button', { name: 'CSV', exact: true }).click();
  await expect(tax).not.toBeChecked();
  await dialog.locator('input[type="file"]').setInputFiles({
    name: 'branch-products.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('name,price\nBranch CSV destination tax,25'),
  });
  await dialog.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(dialog.getByTestId('csv-created-without-tax')).toContainText(
    'New products without a tax category: 1',
  );
  await page.screenshot({ path: testInfo.outputPath('product-csv-tax.png') });
});
