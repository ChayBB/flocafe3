import { test, expect } from '@playwright/test';
import { E2E_SERVER_APP_BASE_URL } from './helpers/urls';
import { getE2eToken } from './helpers/test-auth';

const TOKEN_KEY = 'flocafe:server-app-token';

test('staff start in Thai daylight and keep only their explicit language and theme choices', async ({
  page,
}) => {
  await page.route('**/api/server-app/info', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    await route.fulfill({ response, json: { ...body, language: 'en', theme_mode: 'dark' } });
  });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${E2E_SERVER_APP_BASE_URL}/server-standalone`);
  await page.evaluate(
    ([key, token]) => {
      localStorage.setItem(key, token);
      localStorage.setItem('pos-settings', JSON.stringify({ state: { language: 'en' } }));
      localStorage.setItem('flo-theme-resolved', 'dark');
    },
    [TOKEN_KEY, getE2eToken('e2e-manager', 'manager@flo.local', 'manager')],
  );
  await page.reload();
  const tableButton = page.getByTestId('server-app-table-button');
  await expect(tableButton).toHaveAttribute('aria-label', 'เลือกโต๊ะ');
  await expect(page.locator('html')).not.toHaveClass(/\bdark\b/);

  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(tableButton).toHaveAttribute('aria-label', 'เลือกโต๊ะ');
  await page.getByTestId('server-app-language-button').click();
  await page.getByTestId('server-app-theme-button').click();
  await expect(tableButton).toHaveAttribute('aria-label', 'Select a table');
  await expect(page.locator('html')).toHaveClass(/\bdark\b/);
  await page.reload();
  await expect(tableButton).toHaveAttribute('aria-label', 'Select a table');
  await expect(page.locator('html')).toHaveClass(/\bdark\b/);
});
