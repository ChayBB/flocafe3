/**
 * Settings > Printers > kitchen ticket (KOT) layout: presets, the live preview, undo, saving per
 * printer, and going back to the built-in ticket. Never prints.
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

test.describe('@ci-tier2 KOT layout', () => {
  test('presets drive the preview, save per printer, and reset to the built-in ticket', async ({
    page,
  }) => {
    await login(page);
    await setLanguage(page, 'en');
    const headers = await authHeaders(page);
    const created = await page.request.post(`${BASE}/api/printers`, {
      headers,
      data: {
        name: `KOT Layout ${Date.now()}`,
        connection_type: 'network',
        ip_address: '192.0.2.91',
        port: 9100,
        paper_width: 'cols-42',
        profile_id: 'bixolon-srp-f310ii',
      },
    });
    expect(created.ok()).toBeTruthy();
    const createdBody = (await created.json()) as { id?: string; printer?: { id?: string } };
    const id = (createdBody.id ?? createdBody.printer?.id) as string;
    const savedLayout = async () =>
      (
        (await (
          await page.request.get(`${BASE}/api/printer-kot-layout/${id}`, { headers })
        ).json()) as { layout: { preset: string } | null }
      ).layout;
    try {
      const invalid = await page.request.put(`${BASE}/api/printer-kot-layout/${id}`, {
        headers,
        data: { schemaVersion: 99 },
      });
      expect(invalid.status(), 'a malformed layout is rejected').toBe(400);
      expect(await savedLayout()).toBeNull();

      await page.goto(`${BASE}/settings?tab=receipts-printers`);
      await page
        .locator('div.rounded-xl.p-4')
        .filter({ hasText: '192.0.2.91' })
        .first()
        .getByTitle('Edit')
        .click();
      const panel = page.getByTestId('kot-ticket-settings');
      await expect(panel.getByRole('heading', { name: 'Kitchen ticket (KOT)' })).toBeVisible();
      await expect(panel.getByRole('radio', { name: /^Built-in ticket/ })).toBeChecked();
      const paper = panel.getByTestId('kot-layout-paper');
      await expect(paper).toContainText('dots', { timeout: 15_000 });
      const builtInText = await paper.textContent();

      await panel.getByRole('radio', { name: /^C - Large/ }).check();
      await expect(panel.getByText('Not saved', { exact: true })).toBeVisible();
      await expect(paper).not.toHaveText(builtInText ?? '', { timeout: 15_000 });

      await panel.getByTestId('kot-section-typography').getByRole('button').first().click();
      const itemSize = panel.locator('#kot-item-size');
      const cSize = Number(await itemSize.inputValue());
      await panel.getByRole('button', { name: 'Item name −' }).click();
      await expect(itemSize).toHaveValue(String(cSize - 1));
      await expect(panel.getByRole('radio', { name: /^Custom/ })).toBeChecked();
      await panel.getByRole('button', { name: 'Undo changes' }).click();
      await expect(panel.getByRole('radio', { name: /^Built-in ticket/ })).toBeChecked();

      await panel.getByRole('radio', { name: /^C - Large/ }).check();
      await panel.getByRole('button', { name: 'Save ticket' }).click();
      await expect.poll(async () => (await savedLayout())?.preset).toBe('C');
      await expect(panel.getByText('Not saved', { exact: true })).toHaveCount(0);

      await panel.getByTestId('kot-layout-sample').selectOption('cancel');
      await expect(paper).toContainText('dots');

      await panel.getByRole('button', { name: 'Reset to built-in' }).click();
      await expect(panel.getByRole('radio', { name: /^Built-in ticket/ })).toBeChecked();
      await panel.getByRole('button', { name: 'Save ticket' }).click();
      await expect.poll(savedLayout).toBeNull();
    } finally {
      await page.request.delete(`${BASE}/api/printer-kot-layout/${id}`, { headers });
      await page.request.delete(`${BASE}/api/printers/${id}`, { headers });
    }
  });
});
