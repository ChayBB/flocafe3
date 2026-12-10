/**
 * Settings > Printers > kitchen ticket (KOT) layout: presets, the live preview, undo, saving per
 * printer, and going back to the built-in ticket. Never prints.
 */
import fs from 'node:fs';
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
        ).json()) as {
          layout: { preset: string; active: boolean; items: { merge: boolean } } | null;
        }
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
      const mode = panel.getByTestId('kot-mode');
      await expect(mode.getByRole('radio', { name: 'General' })).toHaveAttribute(
        'aria-checked',
        'true',
      );
      await expect(panel.getByTestId('kot-general')).toBeVisible();
      await expect(panel.getByTestId('printer-kot-layout')).toBeVisible();
      await expect(panel.getByTestId('kot-layout-preview')).toHaveCount(0);

      await mode.getByRole('radio', { name: 'Advanced' }).click();
      await expect(panel.getByRole('radio', { name: /^B - Standard/ })).toBeChecked();
      await expect(panel.getByText('Not saved', { exact: true })).toBeVisible();
      const paper = panel.getByTestId('kot-layout-paper');
      await expect(paper).toContainText('dots', { timeout: 15_000 });
      const standardText = await paper.textContent();

      await panel.getByRole('radio', { name: /^C - Large/ }).check();
      await expect(paper).not.toHaveText(standardText ?? '', { timeout: 15_000 });

      await panel.getByTestId('kot-section-typography').getByRole('button').first().click();
      const itemSize = panel.locator('#kot-item-size');
      const cSize = Number(await itemSize.inputValue());
      await panel.getByRole('button', { name: 'Item name −' }).click();
      await expect(itemSize).toHaveValue(String(cSize - 1));
      await expect(panel.getByRole('radio', { name: /^Custom/ })).toBeChecked();
      await panel.getByRole('button', { name: 'Reset to standard' }).click();
      await expect(panel.getByRole('radio', { name: /^B - Standard/ })).toBeChecked();

      await panel.getByRole('radio', { name: /^C - Large/ }).check();
      await panel.getByRole('button', { name: 'Save ticket' }).click();
      await expect.poll(async () => (await savedLayout())?.preset).toBe('C');
      await expect(panel.getByText('Not saved', { exact: true })).toHaveCount(0);

      await panel.getByTestId('kot-section-layout').getByRole('button').first().click();
      await panel.getByRole('checkbox', { name: 'Merge identical items into one line' }).check();
      await panel.getByRole('checkbox', { name: 'Sort by category' }).check();
      await expect(panel.getByRole('checkbox', { name: 'Show category headings' })).toBeEnabled();
      await panel.getByRole('button', { name: 'Save ticket' }).click();
      await expect.poll(async () => (await savedLayout())?.items.merge).toBe(true);

      await panel.getByTestId('kot-layout-sample').selectOption('multi');
      await panel.getByRole('button', { name: 'Compare paper' }).click();
      const comparison = panel.getByTestId('kot-layout-comparison');
      await expect(comparison.locator('li')).toHaveCount(4, { timeout: 15_000 });
      await expect(comparison).toContainText('General (built-in): about');
      await expect(comparison).toContainText('C - Large: about');

      const download = page.waitForEvent('download');
      await panel.getByRole('button', { name: 'Export file' }).click();
      const file = await (await download).path();
      const exported = JSON.parse(fs.readFileSync(file, 'utf8'));
      expect(exported.format).toBe('flocafe-kot-layout');
      expect(exported.layout.items.sortByCategory).toBe(true);

      await panel.getByTestId('kot-layout-import-file').setInputFiles({
        name: 'compact.json',
        mimeType: 'application/json',
        buffer: Buffer.from(
          JSON.stringify({
            ...exported,
            layout: {
              ...exported.layout,
              typography: { ...exported.layout.typography, item: { fontSize: 18, bold: true } },
              preset: 'A',
            },
          }),
        ),
      });
      await expect(panel.getByRole('radio', { name: /^Custom/ })).toBeChecked();
      await expect(panel.getByText('Not saved', { exact: true })).toBeVisible();
      await panel.getByTestId('kot-layout-import-file').setInputFiles({
        name: 'bad.json',
        mimeType: 'application/json',
        buffer: Buffer.from('{"hello":1}'),
      });
      await expect(page.getByText('This file is not a kitchen ticket layout')).toBeVisible();
      await panel.getByRole('button', { name: 'Undo changes' }).click();
      await expect(panel.getByRole('radio', { name: /^C - Large/ })).toBeChecked();

      await panel.getByTestId('kot-layout-sample').selectOption('cancel');
      await expect(paper).toContainText('dots');

      await mode.getByRole('radio', { name: 'General' }).click();
      await expect(panel.getByTestId('kot-general')).toBeVisible();
      await expect.poll(async () => (await savedLayout())?.active).toBe(false);
      expect((await savedLayout())?.preset, 'general mode keeps the advanced layout').toBe('C');

      await page.reload();
      await page
        .locator('div.rounded-xl.p-4')
        .filter({ hasText: '192.0.2.91' })
        .first()
        .getByTitle('Edit')
        .click();
      await expect(mode.getByRole('radio', { name: 'General' })).toHaveAttribute(
        'aria-checked',
        'true',
      );
      await mode.getByRole('radio', { name: 'Advanced' }).click();
      await expect(panel.getByRole('radio', { name: /^C - Large/ })).toBeChecked();
      await expect.poll(async () => (await savedLayout())?.active).toBe(true);
      await expect(panel.getByText('Not saved', { exact: true })).toHaveCount(0);
    } finally {
      await page.request.delete(`${BASE}/api/printer-kot-layout/${id}`, { headers });
      await page.request.delete(`${BASE}/api/printers/${id}`, { headers });
    }
  });
});
