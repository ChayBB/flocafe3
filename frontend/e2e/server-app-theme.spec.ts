import { test, expect } from '@playwright/test';
import { E2E_BASE_URL, E2E_SERVER_APP_BASE_URL } from './helpers/urls';
import { getE2eToken } from './helpers/test-auth';

const TOKEN_KEY = 'flocafe:server-app-token';

test('phone header background accepts wheel and touch scrolling and keeps its action row', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${E2E_SERVER_APP_BASE_URL}/server-standalone`);
  await page.evaluate(
    ([key, token]) => localStorage.setItem(key, token),
    [TOKEN_KEY, getE2eToken('e2e-manager', 'manager@flo.local', 'manager')],
  );
  await page.reload();
  const header = page.getByTestId('server-app-header');
  await expect(header).toBeVisible();
  const initial = (await header.boundingBox())!.y;
  await header.dispatchEvent('wheel', { deltaY: 70 });
  await expect.poll(async () => (await header.boundingBox())!.y).toBeLessThan(initial - 50);
  await header.dispatchEvent('wheel', { deltaY: -1000 });
  await expect.poll(async () => (await header.boundingBox())!.y).toBe(initial);
  await header.evaluate((element) => {
    const touch = (clientY: number) =>
      new Touch({ identifier: 1, target: element, clientX: 150, clientY });
    element.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, touches: [touch(180)] }));
    element.dispatchEvent(new TouchEvent('touchmove', { bubbles: true, touches: [touch(60)] }));
  });
  await expect.poll(async () => (await header.boundingBox())!.y).toBeLessThan(initial - 100);
  await header.dispatchEvent('wheel', { deltaY: 1000 });
  await expect(page.getByTestId('server-app-header-actions')).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: test.info().outputPath('header-background-scroll.png') });
});

const brandVariable = (page: import('@playwright/test').Page) =>
  page.evaluate(() =>
    getComputedStyle(document.documentElement)
      .getPropertyValue('--color-brand')
      .trim()
      .toLowerCase(),
  );

test('the Server App and the rest of the app share the orange brand colour', async ({ page }) => {
  const manager = {
    Authorization: `Bearer ${getE2eToken('e2e-manager', 'manager@flo.local', 'manager')}`,
  };
  const created = await page.request.post(`${E2E_BASE_URL}/api/tables`, {
    headers: manager,
    data: { number: `Theme ${Math.random().toString(36).slice(2, 7)}`, capacity: 2 },
  });
  expect(created.ok()).toBeTruthy();

  await page.goto(`${E2E_SERVER_APP_BASE_URL}/server-standalone`);
  await page.evaluate(
    ([key, token]) => {
      localStorage.setItem(key, token);
      localStorage.setItem('flocafe:server-app-language', 'en');
      const raw = localStorage.getItem('pos-settings');
      const parsed = raw ? JSON.parse(raw) : { state: {} };
      parsed.state = { ...parsed.state, language: 'en' };
      localStorage.setItem('pos-settings', JSON.stringify(parsed));
    },
    [TOKEN_KEY, getE2eToken('e2e-server', 'server@flo.local', 'server')],
  );
  await page.reload();

  const allChip = page
    .getByTestId('pos-category-row')
    .getByRole('button', { name: 'All', exact: true });
  await expect(allChip).toBeVisible();
  await expect(page.locator('html')).toHaveClass(/theme-server-app/);
  expect(await brandVariable(page)).toBe('#ea580c');
  // The selected category tab is underlined in the brand colour.
  await expect(allChip).toHaveCSS('border-bottom-color', 'rgb(234, 88, 12)');

  // The same page signed out (login form) is orange too.
  await page.evaluate((key) => localStorage.removeItem(key), TOKEN_KEY);
  await page.reload();
  await expect(page.locator('html')).toHaveClass(/theme-server-app/);

  // The main app carries no Server App theme class.
  await page.goto(`${E2E_BASE_URL}/auth/login`);
  await expect(page.locator('html')).not.toHaveClass(/theme-server-app/);
  expect(await brandVariable(page)).toBe('#ea580c');
});
