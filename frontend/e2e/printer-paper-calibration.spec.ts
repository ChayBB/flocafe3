/**
 * Settings > Printers > Printer Calibration > Margins & alignment: shift and save one printer,
 * open the print preview, and confirm a second printer keeps no calibration. Never prints.
 */
import { test, expect, type Page } from '@playwright/test';
import { E2E_BASE_URL as BASE } from './helpers/urls';
import { E2E_PASSWORD, setLanguage } from './helpers/test-auth';

async function login(page: Page): Promise<void> {
  await page.goto(`${BASE}/auth/login`);
  await page.getByLabel('Email').fill('owner@flo.local');
  await page.getByLabel('Password').fill(E2E_PASSWORD);
  await page.getByRole('button', { name: 'Sign In' }).click();
  await page.waitForURL((u) => !u.pathname.includes('/auth/login'), { timeout: 30_000 });
}

async function authHeaders(page: Page): Promise<Record<string, string>> {
  const token = await page.evaluate(() => localStorage.getItem('token'));
  return { Authorization: `Bearer ${token}` };
}

async function createPrinter(page: Page, name: string, ip: string): Promise<string> {
  const res = await page.request.post(`${BASE}/api/printers`, {
    headers: await authHeaders(page),
    data: {
      name,
      connection_type: 'network',
      ip_address: ip,
      port: 9100,
      paper_width: 'cols-42',
      profile_id: 'generic-escpos-80',
    },
  });
  expect(res.ok(), `creating ${name} must succeed (got ${res.status()})`).toBeTruthy();
  const body = (await res.json()) as { id?: string; printer?: { id?: string } };
  const id = body.id ?? body.printer?.id;
  expect(id, 'the created printer has an id').toBeTruthy();
  return id as string;
}

async function readCalibration(page: Page, id: string) {
  const res = await page.request.get(`${BASE}/api/printer-calibration/${id}`, {
    headers: await authHeaders(page),
  });
  expect(res.ok()).toBeTruthy();
  return (await res.json()) as { calibration: { offsetMm: number } | null };
}

test.describe('@ci-tier2 Printer paper calibration', () => {
  test('shifting one printer saves per printer and leaves the other untouched', async ({
    page,
  }) => {
    await login(page);
    await setLanguage(page, 'en');
    const suffix = Date.now();
    const nameA = `Calib A ${suffix}`;
    const idA = await createPrinter(page, nameA, '192.0.2.71');
    const idB = await createPrinter(page, `Calib B ${suffix}`, '192.0.2.72');
    try {
      await page.goto(`${BASE}/settings?tab=receipts-printers`);
      const row = page.locator('div.rounded-xl.p-4').filter({ hasText: nameA }).first();
      await row.getByTitle('Edit').click();
      await page.getByRole('button', { name: /Printer Calibration/ }).click();

      const section = page.getByTestId('paper-calibration');
      await expect(section.getByText('Not saved yet')).toBeVisible({ timeout: 15_000 });
      const content = section.getByTestId('paper-calibration-content');
      const before = await content.boundingBox();
      await section.getByRole('button', { name: 'Right 0.5 mm' }).click();
      await section.getByRole('button', { name: 'Right 0.5 mm' }).click();
      await expect(section.locator('#paper-calibration-offsetMm')).toHaveValue('1');
      await expect
        .poll(async () => (await content.boundingBox())!.x, {
          message: 'the preview content moves right',
        })
        .toBeGreaterThan(before!.x);

      await section.getByRole('button', { name: 'Print preview' }).click();
      await expect(page.getByTestId('calibration-test-preview')).toBeVisible();
      await expect(page.getByTestId('calibration-test-preview')).toContainText(
        'FLOCAFE CALIBRATION',
      );
      await page.keyboard.press('Escape');

      await section.getByTestId('paper-calibration-save').click();
      await expect(page.getByText('Calibration saved for this printer')).toBeVisible();

      expect((await readCalibration(page, idA)).calibration?.offsetMm).toBe(1);
      expect((await readCalibration(page, idB)).calibration).toBeNull();

      await page.reload();
      await page
        .locator('div.rounded-xl.p-4')
        .filter({ hasText: nameA })
        .first()
        .getByTitle('Edit')
        .click();
      await page.getByRole('button', { name: /Printer Calibration/ }).click();
      await expect(page.locator('#paper-calibration-offsetMm')).toHaveValue('1');
    } finally {
      const headers = await authHeaders(page);
      for (const id of [idA, idB]) {
        await page.request.delete(`${BASE}/api/printer-calibration/${id}`, { headers });
        await page.request.delete(`${BASE}/api/printers/${id}`, { headers });
      }
    }
  });
});
