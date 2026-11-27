import { test, expect } from '@playwright/test';
import { E2E_BASE_URL as BASE } from './helpers/urls';
import { E2E_PASSWORD, getE2eToken, setLanguage } from './helpers/test-auth';

test('the staff plan in use is highlighted and stays highlighted after reload', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const headers = {
    Authorization: `Bearer ${getE2eToken('e2e-manager', 'manager@flo.local', 'manager')}`,
  };
  const original = await (
    await page.request.get(`${BASE}/api/tables/owner-assignment`, { headers })
  ).json();
  const planIds: string[] = [];

  try {
    for (const name of ['E2E plan one', 'E2E plan two']) {
      const created = await page.request.post(`${BASE}/api/tables/staff-plans`, {
        headers,
        data: { name, auto_assign: true, assignment_mode: 'manual' },
      });
      expect(created.ok()).toBeTruthy();
      planIds.push((await created.json()).plan_id);
    }

    await page.goto(`${BASE}/auth/login`);
    await page.locator('#email').fill('manager@flo.local');
    await page.locator('#password').fill(E2E_PASSWORD);
    await page.locator('button[type="submit"]').click();
    await page.waitForURL('**/pos/**', { timeout: 20_000 });
    await setLanguage(page, 'en');
    await page.goto(`${BASE}/tables`);
    await page.getByTestId('tables-view-staff').click();

    const rows = page.getByTestId('table-staff-plan');
    const first = rows.filter({ hasText: 'E2E plan one' });
    const second = rows.filter({ hasText: 'E2E plan two' });
    await expect(second).toBeVisible();
    await expect(page.locator('[data-testid="table-staff-plan"][data-in-use]')).toHaveCount(0);

    await second.getByTestId('table-staff-plan-apply').click();
    await page.getByTestId('table-staff-plan-apply-run').click();
    await page.getByTestId('table-staff-plan-result-close').click();

    const expectSecondInUse = async () => {
      await expect(second).toHaveAttribute('data-in-use', 'true');
      await expect(second.getByTestId('table-staff-plan-apply')).toHaveText('In use');
      await expect(second.getByTestId('table-staff-plan-apply')).toHaveCSS(
        'background-color',
        'rgb(234, 88, 12)',
      );
      await expect(first).not.toHaveAttribute('data-in-use', /.*/);
      await expect(first.getByTestId('table-staff-plan-apply')).toHaveText('Use plan');
      await expect(page.locator('[data-testid="table-staff-plan"][data-in-use]')).toHaveCount(1);
    };
    await expectSecondInUse();

    await page.reload();
    await page.getByTestId('tables-view-staff').click();
    await expectSecondInUse();
  } finally {
    for (const id of planIds) {
      await page.request.delete(`${BASE}/api/tables/staff-plans/${id}`, { headers });
    }
    await page.request.put(`${BASE}/api/tables/owner-assignment`, {
      headers,
      data: { mode: original.mode, shuffle_days: original.shuffle_days },
    });
  }
});
