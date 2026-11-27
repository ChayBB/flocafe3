/**
 * Settings > Printers > Printer Calibration > shop name and bill header layout: enable it,
 * resize parts with the steppers, watch the preview and fit warning, and save. Never prints.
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

const REQUIRED_PRINTING_KEYS = [
  'printer_trim_decimals',
  'bill_show_name',
  'bill_show_address',
  'bill_show_phone',
  'bill_show_tax_id',
  'bill_show_tax_breakdown',
  'bill_show_customer_name',
  'bill_show_customer_phone',
  'bill_show_table_number',
  'bill_delivery_show_customer_phone_always',
  'bill_language_policy',
  'kot_language_policy',
];

/** The printing PUT is a full batch: resend the current required keys with the change. */
async function putPrinting(
  page: Page,
  headers: Record<string, string>,
  patch: Record<string, unknown>,
) {
  const current = (await (
    await page.request.get(`${BASE}/api/settings/printing`, { headers })
  ).json()) as Record<string, unknown>;
  const data = Object.fromEntries(REQUIRED_PRINTING_KEYS.map((key) => [key, current[key]]));
  return page.request.put(`${BASE}/api/settings/printing`, {
    headers,
    data: { ...data, ...patch },
  });
}

test.describe('@ci-tier2 Receipt header layout', () => {
  test('header settings preview live, warn on overflow, and save as one layout', async ({
    page,
  }) => {
    await login(page);
    await setLanguage(page, 'en');
    const headers = await authHeaders(page);
    const bad = await putPrinting(page, headers, { bill_header_layout: { tableWidthMm: 99 } });
    expect(bad.status(), 'an out-of-range frame width is rejected').toBe(400);
    expect(await bad.text()).toContain('tableWidthMm');

    const res = await page.request.post(`${BASE}/api/printers`, {
      headers,
      data: {
        name: `Header ${Date.now()}`,
        connection_type: 'network',
        ip_address: '192.0.2.76',
        port: 9100,
        paper_width: 'cols-42',
        profile_id: 'bixolon-srp-f310ii',
      },
    });
    const body = (await res.json()) as { id?: string; printer?: { id?: string } };
    const id = body.id ?? body.printer?.id;
    try {
      await page.goto(`${BASE}/settings?tab=receipts-printers`);
      await page
        .locator('div.rounded-xl.p-4')
        .filter({ hasText: '192.0.2.76' })
        .first()
        .getByTitle('Edit')
        .click();
      await page.getByRole('button', { name: /Printer Calibration/ }).click();
      await page
        .getByRole('radiogroup', { name: 'Paper size' })
        .getByRole('radio', { name: '80 mm' })
        .click();

      const section = page.getByTestId('receipt-header-layout');
      await section.getByTestId('header-layout-enabled').check();
      await section.getByTestId('header-section-group').locator('summary').click();

      const preview = section.getByTestId('header-preview-group');
      await expect(preview).toContainText('ORD-20261125-0002');
      await expect(preview).toContainText('INV-20261127-0004');
      const box = preview.locator('.hdr-table');
      const before = (await box.boundingBox())!.width;
      await page.getByRole('button', { name: 'Frame width +' }).click();
      await page.getByRole('button', { name: 'Frame width +' }).click();
      await expect.poll(async () => (await box.boundingBox())!.width).toBeGreaterThan(before);

      const ord = page.locator('#header-ordPt');
      await ord.fill('12');
      await ord.blur();
      await expect(preview.locator('.hdr-ord')).toHaveCSS('font-size', '16px');

      await expect(section.getByTestId('header-overflow')).toHaveCount(0);
      await page.locator('#header-tableWidthMm').fill('40');
      await page.locator('#header-gapMm').fill('10');
      await page.locator('#header-ordPt').fill('18');
      await page.locator('#header-ordPt').blur();
      await expect(section.getByTestId('header-overflow')).toBeVisible();
      await page.locator('#header-tableWidthMm').fill('15');
      await page.locator('#header-gapMm').fill('2');
      await page.locator('#header-ordPt').fill('10');
      await page.locator('#header-ordPt').blur();
      await expect(section.getByTestId('header-overflow')).toHaveCount(0);

      await expect(page.getByTestId('calibration-dirty')).toHaveAttribute('data-dirty', 'true');
      await page
        .getByTestId('calibration-action-bar')
        .getByRole('button', { name: 'Save settings' })
        .click();
      await expect(page.getByTestId('calibration-dirty')).toHaveAttribute('data-dirty', 'false');

      const saved = await page.request.get(`${BASE}/api/settings/printing`, { headers });
      const layout = (
        (await saved.json()) as { bill_header_layout: Record<string, unknown> | null }
      ).bill_header_layout;
      expect(layout?.tableWidthMm).toBe(15);
      expect(layout?.ordPt).toBe(10);
      expect(layout?.tableNumberPt).toBe(22);
    } finally {
      const cleared = await putPrinting(page, headers, { bill_header_layout: null });
      expect(cleared.status(), await cleared.text()).toBe(200);
      const after = await page.request.get(`${BASE}/api/settings/printing`, { headers });
      expect(
        ((await after.json()) as { bill_header_layout: unknown }).bill_header_layout,
      ).toBeNull();
      if (id) await page.request.delete(`${BASE}/api/printers/${id}`, { headers });
    }
  });
});
