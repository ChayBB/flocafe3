import { expect, test } from '@playwright/test';
import { E2E_SERVER_APP_BASE_URL as SERVER } from './helpers/urls';

test('ordering fonts survive hydration and reload without nested document elements', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    localStorage.setItem('flocafe:server-app-token', 'font-fixture-only');
    localStorage.setItem('flocafe:server-app-language', 'th');
  });
  await page.route('**/api/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    const data: Record<string, unknown> = {
      '/api/auth/me': {
        user: {
          id: 'font-user',
          name: 'Font fixture',
          role: 'manager',
          email: 'font@example.invalid',
        },
      },
      '/api/server-app/info': {
        country: 'TH',
        currency: 'THB',
        currency_symbol: '฿',
        currency_position: 'prefix',
        currency_fraction_digits: 2,
      },
      '/api/categories': {
        categories: [{ id: 'font-category', name: 'อาหารจานเดียว', is_active: true }],
      },
      '/api/products': {
        products: [
          {
            id: 'font-product',
            name: 'ข้าวหน้าไก่',
            price: 70,
            category_id: 'font-category',
            is_active: true,
          },
        ],
      },
      '/api/tables': {
        tables: [{ id: 'font-table', number: '62', status: 'available', is_active: true }],
      },
      '/api/quick-order': {
        prefs: { panelState: 'open', lastTab: 'pinned', pins: ['font-product'] },
        frequent: [],
        recent: [],
      },
    };
    return route.fulfill({ status: 200, json: data[path] ?? {} });
  });

  const response = await page.goto(`${SERVER}/server-standalone/`);
  const html = await response!.text();
  expect(html.match(/<html(?:\s|>)/g)).toHaveLength(1);
  expect(html.match(/<body(?:\s|>)/g)).toHaveLength(1);

  const selectors = [
    '[data-testid="pos-product-card"] .menu-display-ink',
    '[data-testid="quick-order-card"] .menu-display-ink',
  ];
  for (let visit = 0; visit < 2; visit++) {
    if (visit) await page.reload();
    const profile = page.getByTestId('server-app-staff-profile');
    await expect(profile.or(page.getByTestId('quick-order-toolbar')).first()).toBeVisible();
    if (await profile.isVisible()) {
      await profile
        .locator('button')
        .filter({ has: page.locator('svg.lucide-arrow-left') })
        .click();
    }
    await expect(page.locator(selectors[0])).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const session = await page.context().newCDPSession(page);
    await session.send('DOM.enable');
    await session.send('CSS.enable');
    const { root } = await session.send('DOM.getDocument');
    for (const selector of selectors) {
      await expect(page.locator(selector)).toBeVisible();
      const { nodeId } = await session.send('DOM.querySelector', { nodeId: root.nodeId, selector });
      const { fonts } = await session.send('CSS.getPlatformFontsForNode', { nodeId });
      expect(
        fonts.some((font) => font.postScriptName === 'SukhumvitSet-Text' && font.isCustomFont),
      ).toBe(true);
    }
    await session.detach();
  }
  await page.goto(`${SERVER}/auth/login/`);
  await expect(page.locator('html')).not.toHaveClass(/theme-server-app/);
  expect(
    await page.locator('body').evaluate((body) => getComputedStyle(body).fontFamily),
  ).toContain('Tahoma');
});
