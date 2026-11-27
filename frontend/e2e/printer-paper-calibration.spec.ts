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
      await expect(section.locator('#paper-calibration-offsetMm')).toHaveValue('0.0', {
        timeout: 15_000,
      });
      await expect(section.getByText('Not saved yet')).toHaveCount(0);
      const content = section.getByTestId('paper-calibration-content');
      const before = await content.boundingBox();
      await section.getByRole('button', { name: 'Right 0.5 mm' }).click();
      await section.getByRole('button', { name: 'Right 0.5 mm' }).click();
      await expect(section.locator('#paper-calibration-offsetMm')).toHaveValue('1.0');
      await expect(section.getByText('Not saved yet')).toBeVisible();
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
      await expect(section.getByText('Not saved yet')).toHaveCount(0);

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
      await expect(page.locator('#paper-calibration-offsetMm')).toHaveValue('1.0');
    } finally {
      const headers = await authHeaders(page);
      for (const id of [idA, idB]) {
        await page.request.delete(`${BASE}/api/printer-calibration/${id}`, { headers });
        await page.request.delete(`${BASE}/api/printers/${id}`, { headers });
      }
    }
  });

  test('the card shows when bills go through the browser and switches them to ESC/POS', async ({
    page,
  }) => {
    await login(page);
    await setLanguage(page, 'en');
    await page.evaluate(() => {
      const key = 'flo-printer-settings';
      const stored = JSON.parse(localStorage.getItem(key) || '{"state":{},"version":1}');
      stored.state = { ...stored.state, printMethod: 'browser' };
      localStorage.setItem(key, JSON.stringify(stored));
    });
    const name = `Route ${Date.now()}`;
    const id = await createPrinter(page, name, '192.0.2.73');
    try {
      await page.goto(`${BASE}/settings?tab=receipts-printers`);
      await page
        .locator('div.rounded-xl.p-4')
        .filter({ hasText: name })
        .first()
        .getByTitle('Edit')
        .click();
      await page.getByRole('button', { name: /Printer Calibration/ }).click();

      const route = page.getByTestId('printer-calibration-route');
      await expect(route).toHaveAttribute('data-route', 'browser', { timeout: 15_000 });
      await route.getByRole('button', { name: 'Print bills via ESC/POS' }).click();
      await expect(route).toHaveAttribute('data-route', 'escpos');
      await expect(route).toContainText('192.0.2.73:9100');
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              JSON.parse(localStorage.getItem('flo-printer-settings') || '{}').state?.printMethod,
          ),
        )
        .toBe('escpos');
    } finally {
      await page.request.delete(`${BASE}/api/printers/${id}`, { headers: await authHeaders(page) });
    }
  });

  test('calibration V2 shows driver facts, warns about an offset it cannot apply, and the wizard suggests values', async ({
    page,
  }) => {
    await login(page);
    await setLanguage(page, 'en');
    const name = `V2 ${Date.now()}`;
    const id = await createPrinter(page, name, '192.0.2.74');
    try {
      await page.goto(`${BASE}/settings?tab=receipts-printers`);
      await page
        .locator('div.rounded-xl.p-4')
        .filter({ hasText: name })
        .first()
        .getByTitle('Edit')
        .click();
      await page.getByRole('button', { name: /Printer Calibration/ }).click();

      await page
        .getByRole('radiogroup', { name: 'Paper size' })
        .getByRole('radio', { name: '80 mm' })
        .click();
      const v2 = page.getByTestId('printer-calibration-v2');
      await expect(v2).toBeVisible();
      await expect(v2.getByTestId('calibration-v2-layout')).toContainText('Physical paper80 mm');
      await expect(v2.getByTestId('calibration-v2-driver')).not.toContainText(
        'Reading the driver',
        {
          timeout: 20_000,
        },
      );
      await expect(v2.getByTestId('calibration-v2-profiles')).toContainText(
        'Profile B · 68 mm / -2 mm',
      );

      await v2.getByRole('button', { name: 'Use B' }).click();
      await expect(v2.getByTestId('calibration-v2-layout')).toContainText('Effective offset-2 mm');
      await expect(v2.getByTestId('calibration-v2-offset-clamped')).toHaveCount(0);

      await v2.getByRole('button', { name: 'Reset' }).click();
      await page.locator('#printer-calibration-offset').fill('-2');
      await expect(v2.getByTestId('calibration-v2-offset-clamped')).toContainText('-2 mm');

      await v2.getByRole('button', { name: 'Calibration wizard' }).click();
      const wizard = page.getByTestId('calibration-wizard');
      await wizard.getByRole('button', { name: 'Next' }).click();
      await wizard.getByRole('button', { name: 'Next' }).click();
      await wizard.locator('#wizard-line').fill('52');
      await expect(wizard.getByTestId('wizard-scale')).toContainText('96%');
      await wizard.getByRole('button', { name: 'Next' }).click();
      await wizard.getByRole('button', { name: '68 mm' }).click();
      await wizard.locator('#wizard-left').fill('7');
      await wizard.locator('#wizard-right').fill('3');
      await expect(wizard.getByTestId('wizard-offset')).toContainText('-4 mm');
      await wizard.getByRole('button', { name: 'Next' }).click();
      await wizard.getByRole('button', { name: 'Next' }).click();
      await expect(wizard.getByTestId('wizard-summary')).toContainText('68 mm');
      await wizard.getByRole('button', { name: 'Apply' }).click();
      await expect(wizard).toHaveCount(0);
      await expect(v2.getByTestId('calibration-v2-layout')).toContainText('Content width68 mm');
      await expect(page.locator('#printer-calibration-scale')).toHaveValue('96');
    } finally {
      await page.request.delete(`${BASE}/api/printers/${id}`, { headers: await authHeaders(page) });
    }
  });
  test('compact steppers validate input, collapse advanced settings and track unsaved changes', async ({
    page,
  }) => {
    await login(page);
    await setLanguage(page, 'en');
    const name = `Stepper ${Date.now()}`;
    const id = await createPrinter(page, name, '192.0.2.75');
    try {
      await page.goto(`${BASE}/settings?tab=receipts-printers`);
      await page
        .locator('div.rounded-xl.p-4')
        .filter({ hasText: name })
        .first()
        .getByTitle('Edit')
        .click();
      await page.getByRole('button', { name: /Printer Calibration/ }).click();
      const bar = page.getByTestId('calibration-action-bar');
      const dirty = bar.getByTestId('calibration-dirty');
      await expect(dirty).toHaveAttribute('data-dirty', 'false');
      await page
        .getByRole('radiogroup', { name: 'Paper size' })
        .getByRole('radio', { name: '80 mm' })
        .click();

      const width = page.locator('#printer-calibration-print-width');
      const start = Number(await width.inputValue());
      await width.focus();
      await page.keyboard.press('ArrowDown');
      await expect(width).toHaveValue(String(start - 1));
      await expect(dirty).toHaveAttribute('data-dirty', 'true');
      await page.getByRole('button', { name: 'Actual print area +' }).click();
      await expect(width).toHaveValue(String(start));

      await width.fill('999');
      await expect(page.getByRole('alert').filter({ hasText: 'Enter' })).toBeVisible();
      await width.blur();
      await expect(width).toHaveValue(String(start));
      await expect(page.getByRole('alert').filter({ hasText: 'Enter' })).toHaveCount(0);

      const offset = page.locator('#printer-calibration-offset');
      await offset.fill('1.5');
      await offset.blur();
      await expect(offset).toHaveValue('1.5');
      await expect(page.getByTestId('calibration-v2-offset-clamped')).toContainText('1.5 mm');
      await width.fill(String(start - 6));
      await width.blur();
      await expect(page.getByTestId('calibration-v2-layout')).toContainText(
        'Effective offset1.5 mm',
      );

      const advanced = page.getByTestId('calibration-group-advanced');
      await expect(page.locator('#printer-calibration-scale')).toBeHidden();
      await advanced.locator('summary').click();
      await expect(page.locator('#printer-calibration-scale')).toBeVisible();

      await bar.getByRole('button', { name: 'Restore' }).click();
      await expect(offset).toHaveValue('0.0');
      await expect(dirty).toHaveAttribute('data-dirty', 'false');
    } finally {
      await page.request.delete(`${BASE}/api/printers/${id}`, { headers: await authHeaders(page) });
    }
  });
});
