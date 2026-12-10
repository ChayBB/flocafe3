/**
 * Settings > Printers: receipt/KOT/Z-report language policy, receipt footer and
 * bill template.
 *
 * Same shape as the store-tab suite: change through the UI, save the way the UI
 * saves, reload, confirm it came back, restore.
 *
 * Two things this pins down that are easy to get wrong:
 *   - Receipt/KOT/Z-report language is stored server-side as a policy object
 *     ({primary, additional}), not as a bare language code, and the writer
 *     de-duplicates a second language equal to the primary. The assertions read
 *     the persisted policy back rather than the select's value.
 *   - Paper width and print method are NOT server settings (they live in the
 *     POS/printer stores). The suite asserts they are real, visible controls but
 *     does not claim they persist server-side.
 */
import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { E2E_BASE_URL as BASE } from './helpers/urls';
import { E2E_PASSWORD, setLanguage } from './helpers/test-auth';

type LanguagePolicy = {
  primary: { mode: string; language?: string };
  additional: Array<{ mode?: string; language?: string }>;
};

async function readSetting(page: Page, key: string): Promise<unknown> {
  const token = await page.evaluate(() => localStorage.getItem('token'));
  const res = await page.request.get(`${BASE}/api/settings`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(res.ok(), `GET /api/settings must succeed (got ${res.status()})`).toBeTruthy();
  const { settings } = (await res.json()) as { settings: Record<string, string> };
  const raw = settings[key];
  if (raw === undefined) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

async function login(page: Page): Promise<void> {
  await page.goto(`${BASE}/auth/login`);
  await page.getByLabel('Email').fill('owner@flo.local');
  await page.getByLabel('Password').fill(E2E_PASSWORD);
  await page.getByRole('button', { name: 'Sign In' }).click();
  await page.waitForURL((u) => !u.pathname.includes('/auth/login'), { timeout: 30_000 });
}

async function openKotSection(page: Page, id: string): Promise<void> {
  const section = page.getByTestId(`kot-section-${id}`);
  if ((await section.count()) === 0) return;
  const toggle = section.getByRole('button').first();
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
}

async function openPrintersTab(page: Page): Promise<void> {
  await page.goto(`${BASE}/settings?tab=receipts-printers`);
  await expect(page.locator('select').first()).toBeVisible({ timeout: 30_000 });
  await page.waitForLoadState('networkidle');
}

const saveChanges = (page: Page) => page.getByRole('button', { name: 'Save Changes' });

async function saveAndReloadPrintersTab(page: Page): Promise<void> {
  await saveChanges(page).click();
  await expect(page.getByText('Settings saved', { exact: true })).toBeVisible({ timeout: 30_000 });
  await openPrintersTab(page);
}

test.describe('@ci-tier2 Settings > Printers', () => {
  test.beforeEach(async ({ page }) => {
    await login(page);
    await setLanguage(page, 'en');
  });

  test('receipt footer message and bill template persist across a reload', async ({ page }) => {
    await openPrintersTab(page);

    const footer = page.getByLabel('Footer Message', { exact: true });
    const originalFooter = await footer.inputValue();
    const originalTemplate = (await readSetting(page, 'bill_template')) as
      | { id: string }
      | undefined;

    const stamp = `UAT footer ${Date.now()}`;
    try {
      await footer.fill(stamp);
      await expect(saveChanges(page)).toBeVisible();
      await saveAndReloadPrintersTab(page);

      await expect(page.getByLabel('Footer Message', { exact: true })).toHaveValue(stamp);
      expect(await readSetting(page, 'bill_footer_message')).toBe(stamp);

      // Switch the bill template away from whatever it is and back-check. The
      // stored value is a selection object ({id, source}), not a bare id.
      const compact = page.getByRole('button', { name: /^Compact/ });
      const classic = page.getByRole('button', { name: /^Classic/ });
      await expect(compact).toBeVisible();
      const target = originalTemplate?.id === 'compact' ? classic : compact;
      await target.click();
      await expect(saveChanges(page)).toBeVisible();
      await saveAndReloadPrintersTab(page);

      const expected = originalTemplate?.id === 'compact' ? 'classic' : 'compact';
      expect((await readSetting(page, 'bill_template')) as { id: string }).toMatchObject({
        id: expected,
      });
    } finally {
      await openPrintersTab(page);
      await page.getByLabel('Footer Message', { exact: true }).fill(originalFooter);
      const restore =
        originalTemplate?.id === 'compact'
          ? page.getByRole('button', { name: /^Compact/ })
          : page.getByRole('button', { name: /^Classic/ });
      await restore.click();
      if (
        await saveChanges(page)
          .isVisible()
          .catch(() => false)
      ) {
        await saveAndReloadPrintersTab(page);
      }
      expect(await readSetting(page, 'bill_footer_message')).toBe(originalFooter);
    }
  });

  test('a fixed receipt language persists as a policy object', async ({ page }) => {
    await openPrintersTab(page);

    const receiptPrimary = page.getByLabel('Receipt language', { exact: true });
    const original = (await readSetting(page, 'bill_language_policy')) as LanguagePolicy;
    const originalValue = await receiptPrimary.inputValue();
    const next = originalValue === 'th' ? 'en' : 'th';

    try {
      await receiptPrimary.selectOption(next);
      await expect(saveChanges(page)).toBeVisible();
      await saveAndReloadPrintersTab(page);

      await expect(page.getByLabel('Receipt language', { exact: true })).toHaveValue(next);
      // The persisted shape is a policy, not a bare code.
      expect(await readSetting(page, 'bill_language_policy')).toEqual({
        primary: { mode: 'fixed', language: next },
        additional: [],
      });
    } finally {
      await openPrintersTab(page);
      await page.getByLabel('Receipt language', { exact: true }).selectOption(originalValue);
      if (
        await saveChanges(page)
          .isVisible()
          .catch(() => false)
      ) {
        await saveAndReloadPrintersTab(page);
      }
      expect(await readSetting(page, 'bill_language_policy')).toEqual(original);
    }
  });

  test('a second receipt language equal to the primary is de-duplicated on save', async ({
    page,
  }) => {
    await openPrintersTab(page);

    const receiptPrimary = page.getByLabel('Receipt language', { exact: true });
    const receiptSecond = page.getByLabel('Second receipt language', { exact: true });
    const original = (await readSetting(page, 'bill_language_policy')) as LanguagePolicy;

    const primary = (await receiptPrimary.inputValue()) === 'th' ? 'en' : 'th';
    try {
      await receiptPrimary.selectOption(primary);
      await receiptSecond.selectOption(primary);
      await expect(saveChanges(page)).toBeVisible();
      await saveAndReloadPrintersTab(page);

      // The writer drops a duplicate second language rather than storing it
      // twice; the UI reload then has to show "None" for the second language.
      expect(await readSetting(page, 'bill_language_policy')).toEqual({
        primary: { mode: 'fixed', language: primary },
        additional: [],
      });
      await expect(page.getByLabel('Second receipt language', { exact: true })).toHaveValue('none');
    } finally {
      await openPrintersTab(page);
      await page.getByLabel('Second receipt language', { exact: true }).selectOption('none');
      await page
        .getByLabel('Receipt language', { exact: true })
        .selectOption(
          original?.primary?.mode === 'fixed' && original.primary.language
            ? original.primary.language
            : 'inherit',
        );
      if (
        await saveChanges(page)
          .isVisible()
          .catch(() => false)
      ) {
        await saveAndReloadPrintersTab(page);
      }
      expect(await readSetting(page, 'bill_language_policy')).toEqual(original);
    }
  });

  test('kitchen ticket and Z-report languages persist independently of the receipt', async ({
    page,
  }) => {
    await openPrintersTab(page);

    const kot = page.getByLabel('Kitchen ticket language', { exact: true });
    const zPrimary = page.getByLabel('Z-report language', { exact: true });
    const originalKot = await readSetting(page, 'kot_language_policy');
    const originalZ = await readSetting(page, 'z_report_language_policy');

    const nextKot = (await kot.inputValue()) === 'th' ? 'en' : 'th';
    const nextZ = (await zPrimary.inputValue()) === 'th' ? 'en' : 'th';

    try {
      await kot.selectOption(nextKot);
      await zPrimary.selectOption(nextZ);
      await expect(saveChanges(page)).toBeVisible();
      await saveAndReloadPrintersTab(page);

      expect(await readSetting(page, 'kot_language_policy')).toEqual({
        primary: { mode: 'fixed', language: nextKot },
        additional: [],
      });
      expect(await readSetting(page, 'z_report_language_policy')).toEqual({
        primary: { mode: 'fixed', language: nextZ },
        additional: [],
      });
    } finally {
      await openPrintersTab(page);
      await page
        .getByLabel('Kitchen ticket language', { exact: true })
        .selectOption((originalKot as LanguagePolicy)?.primary?.language ?? 'inherit');
      await page
        .getByLabel('Z-report language', { exact: true })
        .selectOption((originalZ as LanguagePolicy)?.primary?.language ?? 'inherit');
      if (
        await saveChanges(page)
          .isVisible()
          .catch(() => false)
      ) {
        await saveAndReloadPrintersTab(page);
      }
      expect(await readSetting(page, 'kot_language_policy')).toEqual(originalKot);
      expect(await readSetting(page, 'z_report_language_policy')).toEqual(originalZ);
    }
  });

  test('the printers tab surfaces print method, bill template and detected devices', async ({
    page,
  }) => {
    await openPrintersTab(page);

    await expect(page.getByRole('heading', { name: 'Printers', exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Printing', exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Bill Template', exact: true })).toBeVisible();
    await expect(page.getByLabel('Footer Message', { exact: true })).toBeVisible();

    // Print method is a real ESC/POS vs browser choice, and the explanatory
    // hint below the select follows the selection.
    const printMethod = page
      .getByText('Print Method', { exact: true })
      .first()
      .locator('xpath=following-sibling::select[1]');
    const selectedMethod = await printMethod.inputValue();
    await expect(printMethod).toHaveValue(/escpos|browser/);
    await expect(
      page.getByText(
        selectedMethod === 'browser'
          ? 'Opens the browser print dialog — works with any printer on this computer'
          : 'Direct thermal printing for USB, Network, and WebUSB printers — keep selected for receipt printers',
      ),
    ).toBeVisible();
    await printMethod.selectOption('escpos');
    await expect(
      page.getByText(
        'Direct thermal printing for USB, Network, and WebUSB printers — keep selected for receipt printers',
      ),
    ).toBeVisible();
    await printMethod.selectOption(selectedMethod);

    // Every receipt-surface language policy has its own control.
    for (const label of [
      'Receipt language',
      'Second receipt language',
      'Kitchen ticket language',
      'Z-report language',
      'Second Z-report language',
    ]) {
      await expect(page.getByLabel(label, { exact: true })).toBeVisible();
    }

    // The device list is real, not a placeholder: it reports what the OS
    // enumerates (here, one device).
    await expect(page.getByRole('button', { name: /Installed on this computer/ })).toBeVisible();
  });

  test('a USB printer takes any name and picks the computer printer it sends to', async ({
    page,
  }) => {
    await page.route('**/api/printers/detect', (route) =>
      route.fulfill({
        json: {
          printers: [
            {
              name: 'FUJIFILM Apeos C3070',
              make: 'FUJIFILM',
              model: 'Apeos C3070',
              connectionType: 'usb',
              deviceUri: 'usb://fuji',
              status: 'idle',
            },
          ],
        },
      }),
    );
    // The last printer cannot be deleted, so the save is answered here instead of stored.
    const saved = { name: 'Isan kitchen', device_name: 'FUJIFILM Apeos C3070' };
    let posted: unknown;
    let listed = false;
    await page.route('**/api/printers', async (route) => {
      if (route.request().method() === 'POST') {
        posted = route.request().postDataJSON();
        listed = true;
        await route.fulfill({ status: 201, json: { printer: { id: 'p-isan', ...saved } } });
        return;
      }
      if (!listed) return route.continue();
      await route.fulfill({
        json: {
          printers: [
            {
              id: 'p-isan',
              ...saved,
              connection_type: 'usb',
              is_default: 1,
              paper_width: 'cols-42',
            },
          ],
        },
      });
    });
    await openPrintersTab(page);
    await page.getByRole('button', { name: 'Add Manually', exact: true }).click();
    await page.getByPlaceholder('e.g. Kitchen Printer').fill('Isan kitchen');
    await page
      .locator('select')
      .filter({ has: page.locator('option[value="webusb"]') })
      .selectOption('usb');
    await expect(page.getByText(/doesn't match any detected printer/)).toHaveCount(0);
    await page.getByLabel('Printer on this computer *').selectOption('FUJIFILM Apeos C3070');
    await page.getByRole('button', { name: 'Add Printer', exact: true }).click();
    await expect(page.getByText('Printer added', { exact: true })).toBeVisible();
    expect(posted).toMatchObject({ ...saved, connection_type: 'usb' });
    await expect(page.getByText('USB · FUJIFILM Apeos C3070')).toBeVisible();
  });

  test('each printer saves its own kitchen ticket layout from the printer form', async ({
    page,
  }) => {
    await openPrintersTab(page);
    const token = await page.evaluate(() => localStorage.getItem('token'));
    const headers = { Authorization: `Bearer ${token}` };
    const created = await page.request.post(`${BASE}/api/printers`, {
      headers,
      data: {
        name: 'E2E Layout Printer',
        connection_type: 'network',
        ip_address: '127.0.0.1',
        port: 9,
      },
    });
    expect(created.status()).toBe(201);
    const printerId = (await created.json()).printer.id as string;
    const layout = async () =>
      (
        (await (await page.request.get(`${BASE}/api/printers`, { headers })).json())
          .printers as Array<{
          id: string;
          kot_print_layout: string;
        }>
      ).find((p) => p.id === printerId)?.kot_print_layout;
    try {
      expect(await layout()).toBe('combined');
      await openPrintersTab(page);
      const chooseLayout = async (name: RegExp | string) => {
        await page
          .locator('div')
          .filter({ has: page.getByText('E2E Layout Printer', { exact: true }) })
          .filter({ has: page.getByTitle('Edit', { exact: true }) })
          .last()
          .getByTitle('Edit', { exact: true })
          .click();
        await openKotSection(page, 'layout');
        const box = page.getByTestId('printer-kot-layout');
        const toggle = box.getByRole('button', { name: 'Print layout', exact: true });
        if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
        const choice =
          typeof name === 'string'
            ? box.getByRole('checkbox', { name, exact: true })
            : box.getByRole('checkbox', { name });
        await choice.check();
        await expect(box.getByRole('checkbox', { checked: true })).toHaveCount(1);
        await page.getByRole('button', { name: 'Update', exact: true }).click();
      };
      await chooseLayout(/Print each menu item separately/);
      await expect.poll(layout).toBe('separate');
      await chooseLayout('Both');
      await expect.poll(layout).toBe('both');
      await chooseLayout(/Print the round together/);
      await expect.poll(layout).toBe('combined');
    } finally {
      await page.request.delete(`${BASE}/api/printers/${printerId}`, { headers });
    }
  });

  test('each printer saves its own beep-before-print choice from the printer form', async ({
    page,
  }) => {
    await openPrintersTab(page);
    const token = await page.evaluate(() => localStorage.getItem('token'));
    const headers = { Authorization: `Bearer ${token}` };
    const created = await page.request.post(`${BASE}/api/printers`, {
      headers,
      data: {
        name: 'E2E Beep Printer',
        connection_type: 'network',
        ip_address: '127.0.0.1',
        port: 9,
      },
    });
    expect(created.status()).toBe(201);
    const printerId = (await created.json()).printer.id as string;
    const beep = async () =>
      (
        (await (await page.request.get(`${BASE}/api/printers`, { headers })).json())
          .printers as Array<{
          id: string;
          beep_before_print: string;
          beep_count: number;
          beep_pattern: string | null;
        }>
      ).find((p) => p.id === printerId);
    try {
      expect((await beep())?.beep_before_print).toBe('off');
      await openPrintersTab(page);
      const openForm = async () => {
        await page
          .locator('div')
          .filter({ has: page.getByText('E2E Beep Printer', { exact: true }) })
          .filter({ has: page.getByTitle('Edit', { exact: true }) })
          .last()
          .getByTitle('Edit', { exact: true })
          .click();
        await openKotSection(page, 'buzzer');
      };
      const choose = async (label: string, output?: string) => {
        await openForm();
        await page.getByLabel('Alert sound pattern').selectOption({ label });
        if (output) await page.getByLabel('Sound through').selectOption({ label: output });
        await page.getByRole('button', { name: 'Update', exact: true }).click();
      };
      const saved = async () => {
        const p = await beep();
        return `${p?.beep_before_print}:${p?.beep_count}:${p?.beep_pattern}`;
      };
      await openForm();
      const patternSelect = page.getByLabel('Alert sound pattern');
      await expect(patternSelect.locator('option')).toHaveText([
        'No sound',
        '1 beep (classic)',
        '2 beeps (classic)',
        'Pattern 6 — 2 short, 1 long, 2 short (2.75 s)',
        'Pattern 7 — Short–long alternating (3.15 s)',
        'Pattern 8 — 2 short × 3 sets (3.55 s)',
        'Pattern 9 — 3 short, 1 long × 2 sets (4.20 s) — recommended',
        'Pattern 10 — Speeding up (4.50 s)',
      ]);
      await patternSelect.selectOption('kot_pattern_09');
      await expect(page.getByTestId('printer-beep-total')).toHaveText('4.20 s in total');
      await expect(page.getByTestId('printer-beep-rhythm').locator('[data-tone="on"]')).toHaveCount(
        8,
      );
      await page.getByRole('button', { name: 'Preview sound' }).click();
      await expect(page.getByText('Playing the preview through the speaker')).toBeVisible();
      await page.getByRole('button', { name: 'Stop sound' }).click();
      await expect(page.getByRole('button', { name: 'Preview sound' })).toBeVisible();
      await page.getByRole('button', { name: 'Cancel', exact: true }).click();

      await choose(
        'Pattern 9 — 3 short, 1 long × 2 sets (4.20 s) — recommended',
        'Buzzer on drawer port (pin 5)',
      );
      await expect.poll(saved).toBe('drawer_pin5:1:kot_pattern_09');
      await choose('2 beeps (classic)');
      await expect.poll(saved).toBe('drawer_pin5:2:null');
      await choose('No sound');
      await expect.poll(async () => (await beep())?.beep_before_print).toBe('off');
    } finally {
      await page.request.delete(`${BASE}/api/printers/${printerId}`, { headers });
    }
  });

  test('XP-58 printer text_size, localized Print Method guidance, and live Browser Print scaling work end-to-end', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const evidenceDir = process.env.EVIDENCE_DIR;
    await openPrintersTab(page);

    const token = await page.evaluate(() => localStorage.getItem('token'));
    const headers = { Authorization: `Bearer ${token}` };

    const printMethod = page
      .getByText('Print Method', { exact: true })
      .first()
      .locator('xpath=following-sibling::select[1]');
    const originalMethod = await printMethod.inputValue();

    // 1. Verify English and Thai Print Method guidance copy in the live UI
    await printMethod.selectOption('escpos');
    await expect(printMethod.locator('option[value="escpos"]')).toHaveText(
      'ESCPOS (USB / Network Thermal Printer)',
    );
    await expect(
      page.getByText(
        'Direct thermal printing for USB, Network, and WebUSB printers — keep selected for receipt printers',
      ),
    ).toBeVisible();

    if (evidenceDir && fs.existsSync(evidenceDir)) {
      await page.screenshot({
        path: path.join(evidenceDir, '14_settings_print_method_escpos_hint.png'),
        fullPage: false,
      });
    }

    await setLanguage(page, 'th');
    await page.goto(`${BASE}/settings?tab=receipts-printers`);
    await expect(
      page.getByText(
        'พิมพ์ความร้อนโดยตรงสำหรับเครื่องพิมพ์ USB, เครือข่าย และ WebUSB - แนะนำให้เลือกไว้สำหรับเครื่องพิมพ์ใบเสร็จ',
      ),
    ).toBeVisible({ timeout: 30_000 });
    await setLanguage(page, 'en');
    await openPrintersTab(page);

    // 2. Configure an XP-58 SIR printer with Extra Large text size via the UI and verify API shape + adversarial guard
    type E2ePrinterSnapshot = {
      id: string;
      name: string;
      connection_type: string;
      ip_address?: string | null;
      port?: number | null;
      paper_width?: string;
      text_size?: string;
      is_default?: number;
      cash_drawer_pulse_enabled?: number;
    };
    let createdPrinterId: string | null = null;
    let didCreatePrinter = false;
    let preExistingXp58: E2ePrinterSnapshot | undefined;
    let originalDefaultPrinterId: string | null = null;
    try {
      const initialListRes = await page.request.get(`${BASE}/api/printers`, { headers });
      const initialPrinters = ((await initialListRes.json()) as { printers: E2ePrinterSnapshot[] })
        .printers;
      originalDefaultPrinterId = initialPrinters.find((p) => p.is_default === 1)?.id ?? null;
      preExistingXp58 = initialPrinters.find((p) => p.name === 'XP-58 SIR');
      if (!preExistingXp58) {
        await page.getByRole('button', { name: 'Add Manually', exact: true }).click();
        await page.getByPlaceholder('e.g. Kitchen Printer').fill('XP-58 SIR');
        const formSection = page.locator('h3', { hasText: 'Add Printer' }).locator('..');
        const selects = formSection.locator('select');
        await selects.nth(0).selectOption('usb');
        await selects.nth(2).selectOption('cols-32');
        await selects.nth(3).selectOption('extra_large');
        await formSection.getByRole('button', { name: 'Add Printer', exact: true }).click();
        didCreatePrinter = true;
      } else {
        await page.request.put(`${BASE}/api/printers/${preExistingXp58.id}`, {
          headers,
          data: {
            connection_type: 'usb',
            paper_width: 'cols-32',
            text_size: 'extra_large',
            is_default: true,
          },
        });
        await openPrintersTab(page);
      }

      await expect(page.getByText('XP-58 SIR', { exact: true }).first()).toBeVisible({
        timeout: 15_000,
      });

      const listRes = await page.request.get(`${BASE}/api/printers`, { headers });
      expect(listRes.ok()).toBeTruthy();
      const { printers } = (await listRes.json()) as {
        printers: Array<{
          id: string;
          name: string;
          text_size: string;
          is_default: number;
          capabilities: { textSize: string };
        }>;
      };
      const xp58 = printers.find((p) => p.name === 'XP-58 SIR');
      expect(xp58).toBeDefined();
      createdPrinterId = xp58!.id;
      expect(xp58!.text_size).toBe('extra_large');
      expect(xp58!.capabilities.textSize).toBe('extra_large');

      // Ensure XP-58 SIR is the default printer so active printer resolution selects it
      if (xp58!.is_default !== 1) {
        const defaultRes = await page.request.put(`${BASE}/api/printers/${createdPrinterId}`, {
          headers,
          data: { is_default: true },
        });
        expect(defaultRes.ok()).toBeTruthy();
      }

      if (evidenceDir && fs.existsSync(evidenceDir)) {
        await openPrintersTab(page);
        await page.screenshot({
          path: path.join(evidenceDir, '15_settings_xp58_extra_large_printer.png'),
          fullPage: false,
        });
      }

      // Adversarial check: backend rejects unrecognized text_size values on POST and PUT
      const badPost = await page.request.post(`${BASE}/api/printers`, {
        headers,
        data: {
          name: 'Bad Text Size Printer',
          connection_type: 'usb',
          paper_width: 'cols-32',
          text_size: 'gigantic',
        },
      });
      expect(badPost.status()).toBe(400);
      const badPostBody = (await badPost.json()) as { error: string };
      expect(badPostBody.error).toContain('text_size must be normal, large, or extra_large');

      const badPut = await page.request.put(`${BASE}/api/printers/${createdPrinterId}`, {
        headers,
        data: { text_size: 'gigantic' },
      });
      expect(badPut.status()).toBe(400);

      // 3. Switch Print Method to Browser Print and trigger a live receipt print from /orders
      await openPrintersTab(page);
      const pmSelect = page
        .getByText('Print Method', { exact: true })
        .first()
        .locator('xpath=following-sibling::select[1]');
      await pmSelect.selectOption('browser');
      if (
        await saveChanges(page)
          .isVisible()
          .catch(() => false)
      ) {
        await saveAndReloadPrintersTab(page);
      }

      // Create a disposable order and generate its bill via API so /orders has a bill ready to print
      const orderRes = await page.request.post(`${BASE}/api/orders`, {
        headers,
        data: {
          type: 'takeaway',
          items: [{ product_id: 'e2e-product', quantity: 2 }],
        },
      });
      expect(orderRes.ok()).toBeTruthy();
      const { order } = (await orderRes.json()) as { order: { id: number; order_number: string } };

      const billRes = await page.request.post(`${BASE}/api/bills/generate`, {
        headers,
        data: { order_id: order.id },
      });
      expect(billRes.ok()).toBeTruthy();

      // Trigger printBill through the live /orders UI in the running browser app and inspect the popup
      await page.goto(`${BASE}/orders`);
      await page.waitForLoadState('networkidle');
      const orderRow = page.getByText(order.order_number).first();
      await expect(orderRow).toBeVisible({ timeout: 15_000 });
      await orderRow.click();

      type PrintHookWindow = Window & {
        __capturedPrintPopupHtml?: string;
        __origOpen?: typeof window.open;
      };

      await page.evaluate(() => {
        const win = window as PrintHookWindow;
        win.__capturedPrintPopupHtml = '';
        const origOpen = window.open;
        win.__origOpen = origOpen;
        window.open = (() => {
          const docParts: string[] = [];
          const fakeWin = {
            closed: false,
            document: {
              readyState: 'complete',
              open() {},
              write(chunk: string) {
                docParts.push(chunk);
                win.__capturedPrintPopupHtml = docParts.join('');
              },
              close() {},
            },
            print() {},
            close() {
              this.closed = true;
            },
          };
          return fakeWin as unknown as Window;
        }) as typeof window.open;
      });

      const printIconBtn = page.locator('button[title="Print"], button[title="Reprint"]').first();
      await expect(printIconBtn).toBeVisible({ timeout: 15_000 });
      await printIconBtn.click();

      const confirmPrintBtn = page.getByRole('button', { name: /^Confirm (Print|Reprint)$/ });
      await expect(confirmPrintBtn).toBeVisible({ timeout: 10_000 });
      await confirmPrintBtn.click();

      await expect
        .poll(
          async () =>
            await page.evaluate(
              () => String((window as PrintHookWindow).__capturedPrintPopupHtml || '').length,
            ),
          { timeout: 15_000 },
        )
        .toBeGreaterThan(200);

      const capturedHtml = await page.evaluate(() => {
        const win = window as PrintHookWindow;
        if (win.__origOpen) {
          window.open = win.__origOpen;
        }
        return String(win.__capturedPrintPopupHtml || '');
      });

      expect(capturedHtml).toContain('@page { size: 58mm auto; margin: 0; }');
      expect(capturedHtml).toContain(
        '.items-table td { color: #000; border-bottom: none; font-size: 17px; font-weight: 700; }',
      );
      expect(capturedHtml).not.toMatch(/#(?:c00|ccc|eee|333|555|666|888)/i);

      if (evidenceDir && fs.existsSync(evidenceDir)) {
        const popupHtmlPath = path.join(evidenceDir, '16_live_orders_browser_print_xp58_xl.html');
        fs.writeFileSync(popupHtmlPath, capturedHtml, 'utf8');
        const previewPage = await page.context().newPage();
        await previewPage.setViewportSize({ width: 480, height: 900 });
        await previewPage.setContent(capturedHtml, { waitUntil: 'load' });
        const billContainer = previewPage.locator('.bill-container');
        await billContainer.screenshot({
          path: path.join(evidenceDir, '16_live_orders_browser_print_xp58_xl.png'),
        });
        await previewPage.close();
      }
    } finally {
      if (didCreatePrinter && createdPrinterId) {
        const cleanupListRes = await page.request
          .get(`${BASE}/api/printers`, { headers })
          .catch(() => null);
        const cleanupPrinters = cleanupListRes?.ok()
          ? (((await cleanupListRes.json()) as { printers: Array<{ id: string }> }).printers ?? [])
          : [];
        if (cleanupPrinters.length > 1) {
          await page.request
            .delete(`${BASE}/api/printers/${createdPrinterId}`, { headers })
            .catch(() => undefined);
        }
      } else if (preExistingXp58) {
        await page.request
          .put(`${BASE}/api/printers/${preExistingXp58.id}`, {
            headers,
            data: {
              name: preExistingXp58.name,
              connection_type: preExistingXp58.connection_type,
              ip_address: preExistingXp58.ip_address ?? undefined,
              port: preExistingXp58.port ?? undefined,
              paper_width: preExistingXp58.paper_width,
              text_size: preExistingXp58.text_size,
              is_default: preExistingXp58.is_default === 1,
              cash_drawer_pulse_enabled: preExistingXp58.cash_drawer_pulse_enabled === 1,
            },
          })
          .catch(() => undefined);
      }
      if (
        originalDefaultPrinterId &&
        (!didCreatePrinter || originalDefaultPrinterId !== createdPrinterId)
      ) {
        await page.request
          .put(`${BASE}/api/printers/${originalDefaultPrinterId}`, {
            headers,
            data: { is_default: true },
          })
          .catch(() => undefined);
      }
      await openPrintersTab(page);
      const pmSelect = page
        .getByText('Print Method', { exact: true })
        .first()
        .locator('xpath=following-sibling::select[1]');
      await pmSelect.selectOption(originalMethod);
      if (
        await saveChanges(page)
          .isVisible()
          .catch(() => false)
      ) {
        await saveAndReloadPrintersTab(page);
      }
    }
  });

  test('76mm impact printer profile selection and driver_only Browser Print onboarding work end-to-end', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const evidenceDir = process.env.EVIDENCE_DIR;

    await page.route('**/api/printers/detect', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          printers: [
            {
              name: 'EPSON TM-U220 Receipt',
              make: 'Epson',
              model: 'TM-U Series',
              connectionType: 'usb',
              deviceUri: 'usb://EPSON/TM-U220',
              status: 'idle',
              isDefault: false,
              paperWidth: 'cols-32',
              profileId: 'escpos-impact-76',
              compatibility: 'escpos_impact',
            },
            {
              name: 'Star TSP100 Cutter (TSP143)',
              make: 'Star Micronics',
              model: 'Star POS',
              connectionType: 'usb',
              deviceUri: 'usb://Star/TSP143',
              status: 'idle',
              isDefault: false,
              paperWidth: 'cols-48',
              compatibility: 'driver_only',
            },
            {
              name: 'EPSON EcoTank L3250',
              make: 'Epson',
              model: 'Epson Inkjet',
              connectionType: 'usb',
              deviceUri: 'usb://EPSON/L3250',
              status: 'idle',
              isDefault: false,
              paperWidth: 'cols-48',
              compatibility: 'driver_only',
            },
          ],
        }),
      });
    });

    await openPrintersTab(page);
    const token = await page.evaluate(() => localStorage.getItem('token'));
    const headers = { Authorization: `Bearer ${token}` };

    const printMethod = page
      .getByText('Print Method', { exact: true })
      .first()
      .locator('xpath=following-sibling::select[1]');
    const originalMethod = await printMethod.inputValue();

    let createdImpactId: string | null = null;
    try {
      await printMethod.selectOption('escpos');

      const installedToggle = page.getByRole('button', { name: /Installed on this computer/ });
      await expect(installedToggle).toBeVisible();
      await installedToggle.click();

      await expect(page.getByText('EPSON TM-U220 Receipt')).toBeVisible();
      await expect(page.getByText('76mm Impact', { exact: true })).toBeVisible();
      await expect(page.getByText('Star TSP100 Cutter (TSP143)')).toBeVisible();
      await expect(page.getByText('EPSON EcoTank L3250')).toBeVisible();
      await expect(page.getByText('Driver / Browser print only').first()).toBeVisible();
      await expect(
        page
          .getByText(
            'This printer does not use raw ESC/POS commands. Use Browser Print instead of adding it as a raw thermal printer.',
          )
          .first(),
      ).toBeVisible();

      if (evidenceDir && fs.existsSync(evidenceDir)) {
        await page.screenshot({
          path: path.join(evidenceDir, '01_detected_printers_impact_and_driver_only.png'),
          fullPage: false,
        });
      }

      const switchBtn = page.getByRole('button', { name: 'Use Browser Print' }).first();
      await expect(switchBtn).toBeVisible();
      await switchBtn.click();

      await expect(printMethod).toHaveValue('browser');
      await expect(page.getByText('Switched Print Method to Browser Print')).toBeVisible();
      const persistedMethod = await page.evaluate(() => {
        const raw = localStorage.getItem('flo-printer-settings');
        return raw ? JSON.parse(raw)?.state?.printMethod : null;
      });
      expect(persistedMethod).toBe('browser');

      if (evidenceDir && fs.existsSync(evidenceDir)) {
        await page.screenshot({
          path: path.join(evidenceDir, '02_switched_to_browser_print.png'),
          fullPage: false,
        });
      }

      // Navigating away and back without clicking Save preserves the 1-click Browser Print switch
      await page.goto(`${BASE}/settings`);
      await openPrintersTab(page);
      await expect(printMethod).toHaveValue('browser');

      await page.getByRole('button', { name: 'Add Manually', exact: true }).click();
      await page.getByPlaceholder('e.g. Kitchen Printer').fill('EPSON TM-U220D Kitchen');
      const formSection = page.locator('h3', { hasText: 'Add Printer' }).locator('..');
      const selects = formSection.locator('select');
      await selects.nth(0).selectOption('usb');
      // Default paper_width starts at cols-42 before selecting impact profile
      await expect(selects.nth(2)).toHaveValue('cols-42');
      await selects.nth(1).selectOption('escpos-impact-76');
      // Selecting escpos-impact-76 auto-defaults Printable Columns to cols-32 and reveals impact hint
      await expect(selects.nth(2)).toHaveValue('cols-32');
      await expect(
        page.getByText(
          'Impact ribbon printers use 32-column text mode and skip bitmap logos and QR graphics.',
        ),
      ).toBeVisible();

      if (evidenceDir && fs.existsSync(evidenceDir)) {
        await formSection.screenshot({
          path: path.join(evidenceDir, '03_add_printer_impact_profile_form.png'),
        });
      }

      await formSection.getByRole('button', { name: 'Add Printer', exact: true }).click();
      await expect(page.getByText('EPSON TM-U220D Kitchen', { exact: true }).first()).toBeVisible({
        timeout: 15_000,
      });
      await expect(page.getByText(/32 columns · Epson TM-U220 \/ 76mm Impact/)).toBeVisible();

      if (evidenceDir && fs.existsSync(evidenceDir)) {
        await page.screenshot({
          path: path.join(evidenceDir, '04_configured_impact_printer_card.png'),
          fullPage: false,
        });
      }

      const listRes = await page.request.get(`${BASE}/api/printers`, { headers });
      expect(listRes.ok()).toBeTruthy();
      const { printers } = (await listRes.json()) as {
        printers: Array<{
          id: string;
          name: string;
          paper_width: string;
          configured_profile_id: string | null;
          profile_id: string;
          profile_name: string;
          capabilities: { raster: { enabled: boolean } };
        }>;
      };
      const createdImpact = printers.find((p) => p.name === 'EPSON TM-U220D Kitchen');
      expect(createdImpact).toBeDefined();
      createdImpactId = createdImpact!.id;
      expect(createdImpact!.paper_width).toBe('cols-32');
      expect(createdImpact!.configured_profile_id).toBe('escpos-impact-76');
      expect(createdImpact!.profile_id).toBe('escpos-impact-76');
      expect(createdImpact!.profile_name).toBe('Epson TM-U220 / 76mm Impact');
      expect(createdImpact!.capabilities.raster.enabled).toBe(false);

      // Adversarial check: backend rejects unknown profile_id on POST and PUT
      const badPost = await page.request.post(`${BASE}/api/printers`, {
        headers,
        data: {
          name: 'Invalid Profile Printer',
          connection_type: 'usb',
          profile_id: 'unknown-profile',
        },
      });
      expect(badPost.status()).toBe(400);
      const badPostBody = (await badPost.json()) as { error: string };
      expect(badPostBody.error).toContain('profile_id must be a supported printer profile ID');

      const badPut = await page.request.put(`${BASE}/api/printers/${createdImpactId}`, {
        headers,
        data: { profile_id: 'unknown-profile' },
      });
      expect(badPut.status()).toBe(400);
    } finally {
      await page.unroute('**/api/printers/detect').catch(() => undefined);
      if (createdImpactId) {
        await page.request
          .delete(`${BASE}/api/printers/${createdImpactId}`, { headers })
          .catch(() => undefined);
      }
      await openPrintersTab(page);
      const pmSelect = page
        .getByText('Print Method', { exact: true })
        .first()
        .locator('xpath=following-sibling::select[1]');
      await pmSelect.selectOption(originalMethod);
      if (
        await saveChanges(page)
          .isVisible()
          .catch(() => false)
      ) {
        await saveAndReloadPrintersTab(page);
      }
    }
  });
});
