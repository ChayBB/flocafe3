/**
 * Settings > Printers > Printer Calibration > Paper feed and cut: switch the feed before the cut
 * between default and an explicit 0 mm, set the feed after the cut, turn auto cut off, and save
 * per printer; the browser route leaves feed and cut to the driver. Never prints.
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

async function setPrintMethod(page: Page, method: 'escpos' | 'browser'): Promise<void> {
  await page.evaluate((value) => {
    const key = 'flo-printer-settings';
    const stored = JSON.parse(localStorage.getItem(key) || '{"state":{},"version":1}');
    stored.state = { ...stored.state, printMethod: value };
    localStorage.setItem(key, JSON.stringify(stored));
  }, method);
}

async function openCalibration(page: Page, ip: string): Promise<string> {
  const res = await page.request.post(`${BASE}/api/printers`, {
    headers: await authHeaders(page),
    data: {
      name: `Feed ${Date.now()}`,
      connection_type: 'network',
      ip_address: ip,
      port: 9100,
      paper_width: 'cols-42',
      profile_id: 'bixolon-srp-f310ii',
    },
  });
  expect(res.ok(), `creating the printer must succeed (got ${res.status()})`).toBeTruthy();
  const body = (await res.json()) as { id?: string; printer?: { id?: string } };
  const id = (body.id ?? body.printer?.id) as string;
  await page.goto(`${BASE}/settings?tab=receipts-printers`);
  await page
    .locator('div.rounded-xl.p-4')
    .filter({ hasText: ip })
    .first()
    .getByTitle('Edit')
    .click();
  await page.getByRole('button', { name: /Printer Calibration/ }).click();
  return id;
}

test.describe('@ci-tier2 Paper feed and cut', () => {
  test('feed and cut preview live and save per printer', async ({ page }) => {
    await login(page);
    await setLanguage(page, 'en');
    await setPrintMethod(page, 'escpos');
    const headers = await authHeaders(page);
    const id = await openCalibration(page, '192.0.2.81');
    try {
      const bad = await page.request.put(`${BASE}/api/printer-calibration/${id}`, {
        headers,
        data: { cutMode: 'half' },
      });
      expect(bad.status(), 'an unknown cut mode is rejected').toBe(400);

      const group = page.getByTestId('paper-feed-cut');
      await expect(group).toHaveAttribute('data-route', 'escpos', { timeout: 15_000 });
      const preview = group.getByTestId('paper-feed-cut-preview');
      const before = preview.getByTestId('paper-feed-cut-preview-before');
      await expect(before).toHaveAttribute('data-mode', 'default');
      await expect(group.getByText("Uses the printer's usual feed before the cut")).toBeVisible();
      await expect(
        group.getByTestId('paper-cut-mode').getByRole('radio', { name: 'Partial' }),
      ).toHaveAttribute('aria-checked', 'true');

      await group.getByTestId('paper-cut-feed-mode').getByRole('radio', { name: 'Custom' }).click();
      await expect(before).toHaveAttribute('data-mode', 'custom');
      await expect(page.locator('#paper-calibration-cutFeedMm')).toHaveValue('0.0');
      await expect(group.getByText('No feed before the cut')).toBeVisible();
      await expect(group.getByTestId('paper-feed-short')).toBeVisible();
      await expect(before).toHaveAttribute('data-mm', '0');

      const cutFeed = page.locator('#paper-calibration-cutFeedMm');
      await cutFeed.fill('12');
      await cutFeed.blur();
      await expect(before).toHaveAttribute('data-mm', '12');
      await expect(group.getByTestId('paper-feed-short')).toHaveCount(0);
      const height = (await before.boundingBox())!.height;
      expect(height, 'the preview draws 12 mm at 3 px per mm').toBeCloseTo(36, 0);

      await page.getByRole('button', { name: 'Feed after cut +' }).click();
      await expect(preview.getByTestId('paper-feed-cut-preview-after')).toHaveAttribute(
        'data-mm',
        '0.5',
      );
      await group.getByTestId('paper-cut-mode').getByRole('radio', { name: 'Full' }).click();
      await expect(preview.getByTestId('paper-feed-cut-preview-cut')).toHaveAttribute(
        'data-cut',
        'full',
      );

      await group.getByTestId('paper-auto-cut').uncheck();
      await expect(preview.getByTestId('paper-feed-cut-preview-cut')).toHaveAttribute(
        'data-cut',
        'off',
      );
      await expect(page.locator('#paper-calibration-feedAfterCutMm')).toBeDisabled();
      await expect(
        group.getByTestId('paper-cut-mode').getByRole('radio', { name: 'Full' }),
      ).toBeDisabled();

      await page.getByTestId('paper-calibration-save').click();
      await expect(page.getByText('Calibration saved for this printer')).toBeVisible();
      const saved = await page.request.get(`${BASE}/api/printer-calibration/${id}`, { headers });
      const calibration = ((await saved.json()) as { calibration: Record<string, unknown> })
        .calibration;
      expect(calibration).toMatchObject({
        cutFeedMode: 'custom',
        cutFeedMm: 12,
        feedAfterCutMm: 0.5,
        autoCut: false,
        cutMode: 'full',
      });
    } finally {
      await page.request.delete(`${BASE}/api/printer-calibration/${id}`, { headers });
      await page.request.delete(`${BASE}/api/printers/${id}`, { headers });
    }
  });

  test('the browser route leaves feed and cut to the printer driver', async ({ page }) => {
    await login(page);
    await setLanguage(page, 'en');
    await setPrintMethod(page, 'browser');
    const headers = await authHeaders(page);
    const id = await openCalibration(page, '192.0.2.82');
    try {
      const group = page.getByTestId('paper-feed-cut');
      await expect(group).toHaveAttribute('data-route', 'driver', { timeout: 15_000 });
      await expect(group.getByTestId('paper-feed-cut-controlled')).toContainText(
        'Windows printer driver',
      );
      await expect(group.getByTestId('paper-auto-cut')).toBeDisabled();
      await expect(
        group.getByTestId('paper-cut-feed-mode').getByRole('radio', { name: 'Custom' }),
      ).toBeDisabled();
      await expect(page.locator('#paper-calibration-bottomMarginMm')).toBeEnabled();
    } finally {
      await setPrintMethod(page, 'escpos');
      await page.request.delete(`${BASE}/api/printers/${id}`, { headers });
    }
  });
});
