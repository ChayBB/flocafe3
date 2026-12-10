/**
 * Settings > Printers > printer print settings: the paper spacing steppers, auto cut, the live
 * order ticket preview, reset to recommended, and saving per printer; the browser route leaves
 * feed and cut to the driver. Never prints.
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

async function createPrinter(page: Page, name: string, ip: string): Promise<string> {
  const res = await page.request.post(`${BASE}/api/printers`, {
    headers: await authHeaders(page),
    data: {
      name,
      connection_type: 'network',
      ip_address: ip,
      port: 9100,
      paper_width: 'cols-42',
      profile_id: 'bixolon-srp-f310ii',
    },
  });
  expect(res.ok(), `creating the printer must succeed (got ${res.status()})`).toBeTruthy();
  const body = (await res.json()) as { id?: string; printer?: { id?: string } };
  return (body.id ?? body.printer?.id) as string;
}

async function openPrinter(page: Page, ip: string): Promise<void> {
  await page.goto(`${BASE}/settings?tab=receipts-printers`);
  await page
    .locator('div.rounded-xl.p-4')
    .filter({ hasText: ip })
    .first()
    .getByTitle('Edit')
    .click();
  await expect(page.getByTestId('kot-mode')).toBeVisible();
  const section = page.getByTestId('kot-section-paper');
  if ((await section.count()) === 0) return;
  const toggle = section.getByRole('button').first();
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
}

test.describe('@ci-tier2 Paper feed and cut', () => {
  test('steppers drive the live ticket preview and save per printer', async ({ page }) => {
    await login(page);
    await setLanguage(page, 'en');
    await setPrintMethod(page, 'escpos');
    const headers = await authHeaders(page);
    const name = `Feed ${Date.now()}`;
    const id = await createPrinter(page, name, '192.0.2.81');
    try {
      const bad = await page.request.put(`${BASE}/api/printer-calibration/${id}`, {
        headers,
        data: { cutMode: 'half' },
      });
      expect(bad.status(), 'an unknown cut mode is rejected').toBe(400);

      await openPrinter(page, '192.0.2.81');
      const panel = page.getByTestId('paper-calibration');
      await expect(panel.getByRole('heading', { name: 'KOT settings', exact: true })).toBeVisible();
      const group = panel.getByTestId('paper-feed-cut');
      await expect(group).toHaveAttribute('data-route', 'escpos', { timeout: 15_000 });
      const save = panel.getByTestId('paper-calibration-save');
      await expect(save).toBeDisabled();

      const before = panel.getByTestId('paper-feed-cut-preview-before');
      await expect(before).toHaveAttribute('data-mode', 'default');
      await expect(panel.getByTestId('paper-feed-label')).toHaveText(
        'Feed before cut: printer default',
      );

      await panel.getByTestId('paper-reset-recommended').click();
      await expect(before).toHaveAttribute('data-mode', 'custom');
      await expect(before).toHaveAttribute('data-mm', '5');
      await expect(page.locator('#paper-calibration-cutFeedMm')).toHaveValue('5');
      await expect(panel.getByTestId('paper-feed-label')).toHaveText('Feed before cut: 5 mm');
      await expect(panel.getByTestId('paper-feed-short')).toHaveCount(0);
      await expect(save).toBeEnabled();
      expect(
        (await before.boundingBox())!.height,
        'the preview draws 5 mm at 3.6 px per mm',
      ).toBeCloseTo(18, 0);

      await page.getByRole('button', { name: 'Feed before cut +' }).click();
      await expect(before).toHaveAttribute('data-mm', '6');
      const cutFeed = page.locator('#paper-calibration-cutFeedMm');
      await cutFeed.fill('12');
      await cutFeed.blur();
      await expect(before).toHaveAttribute('data-mm', '12');
      await page.getByRole('button', { name: 'Feed after cut +' }).click();
      await expect(panel.getByTestId('paper-feed-cut-preview-after')).toHaveAttribute(
        'data-mm',
        '1',
      );
      await expect(page.getByRole('button', { name: 'Bottom margin −' })).toBeDisabled();

      const items = panel.getByTestId('paper-ticket-items').locator('> div');
      await expect(items).toHaveCount(1);
      await panel.getByTestId('paper-preview-count').selectOption('10');
      await expect(items).toHaveCount(10);

      const ticket = panel.getByTestId('paper-ticket');
      const width = panel.getByTestId('paper-width-select');
      const storeWidth = await width.inputValue();
      await width.selectOption('thermal80');
      await expect(ticket).toHaveAttribute('data-paper-mm', '80');
      await width.selectOption('thermal58');
      await expect(ticket).toHaveAttribute('data-paper-mm', '58');
      await width.selectOption(storeWidth);

      await panel.getByTestId('paper-auto-cut').click();
      await expect(panel.getByTestId('paper-auto-cut')).toHaveAttribute('aria-checked', 'false');
      await expect(panel.getByTestId('paper-feed-cut-preview-cut')).toHaveAttribute(
        'data-cut',
        'off',
      );
      await expect(cutFeed).toBeDisabled();
      await expect(page.locator('#paper-calibration-feedAfterCutMm')).toBeDisabled();
      await expect(page.locator('#paper-calibration-bottomMarginMm')).toBeEnabled();
      await panel.getByTestId('paper-auto-cut').click();

      await panel.getByTestId('paper-advanced').locator('summary').click();
      await group.getByTestId('paper-cut-mode').getByRole('radio', { name: 'Full' }).click();
      await expect(panel.getByTestId('paper-feed-cut-preview-cut')).toHaveAttribute(
        'data-cut',
        'full',
      );

      await save.click();
      await expect(page.getByText('Calibration saved for this printer')).toBeVisible();
      await expect(save).toBeDisabled();
      const saved = await page.request.get(`${BASE}/api/printer-calibration/${id}`, { headers });
      const calibration = ((await saved.json()) as { calibration: Record<string, unknown> })
        .calibration;
      expect(calibration).toMatchObject({
        bottomMarginMm: 0,
        cutFeedMode: 'custom',
        cutFeedMm: 12,
        feedAfterCutMm: 1,
        autoCut: true,
        cutMode: 'full',
      });

      await openPrinter(page, '192.0.2.81');
      await expect(page.locator('#paper-calibration-cutFeedMm')).toHaveValue('12', {
        timeout: 15_000,
      });
      await expect(page.locator('#paper-calibration-feedAfterCutMm')).toHaveValue('1');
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
    const id = await createPrinter(page, `Feed ${Date.now()}`, '192.0.2.82');
    try {
      await openPrinter(page, '192.0.2.82');
      const group = page.getByTestId('paper-feed-cut');
      await expect(group).toHaveAttribute('data-route', 'driver', { timeout: 15_000 });
      await expect(group.getByTestId('paper-feed-cut-controlled')).toContainText(
        'Windows printer driver',
      );
      await expect(group.getByTestId('paper-auto-cut')).toBeDisabled();
      await expect(page.locator('#paper-calibration-cutFeedMm')).toBeDisabled();
      await expect(page.locator('#paper-calibration-bottomMarginMm')).toBeEnabled();
    } finally {
      await setPrintMethod(page, 'escpos');
      await page.request.delete(`${BASE}/api/printers/${id}`, { headers });
    }
  });
});
