import { test, expect, type Page } from '@playwright/test';
import { E2E_BASE_URL as POS, E2E_SERVER_APP_BASE_URL as SERVER } from './helpers/urls';

test('POS sets the shared font on a separate staff browser', async ({ page, browser }) => {
  const tenant = {
    id: 1,
    name: 'Font fixture',
    role: 'owner',
    business_type: 'restaurant',
    language: 'th',
    country: 'TH',
    currency: 'THB',
  };
  const writes: string[] = [];
  let staffFont = 'sukhumvit';
  let staffFontScale = 100;
  let failFontRead = true;
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.addInitScript((value) => {
    localStorage.setItem('token', 'font-choice-fixture');
    localStorage.setItem('flocafe:server-app-token', 'font-choice-fixture');
    localStorage.setItem('tenant', JSON.stringify(value));
  }, tenant);
  const mockApi = async (target: Page) =>
    target.route('**/api/**', (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      if (request.method() !== 'GET') writes.push(path);
      let data: unknown = {
        categories: [],
        products: [],
        tables: [{ id: 'font-table', number: '62', status: 'available', is_active: true }],
        orders: [],
        bills: [],
        settings: {},
        needsSetup: false,
      };
      if (path === '/api/auth/me')
        data = {
          user: {
            id: 'font-user',
            name: 'Font fixture',
            email: 'font@example.invalid',
            role: 'owner',
          },
          tenants: [tenant],
        };
      else if (path === '/api/server-app/info')
        data = {
          staff_ordering_font: staffFont,
          staff_ordering_font_scale: staffFontScale,
          country: 'TH',
          currency: 'THB',
          currency_symbol: '฿',
          currency_position: 'prefix',
          currency_fraction_digits: 2,
        };
      else if (path === '/api/staff-profile')
        data = {
          business_date: '2026-11-30',
          timezone: 'Asia/Bangkok',
          attendance: [],
          summary: { sales: 0, bills: 0, new_customers: 0 },
        };
      else if (path === '/api/settings/staff_ordering_font') {
        if (request.method() === 'PUT') staffFont = request.postDataJSON().value;
        else if (failFontRead) {
          failFontRead = false;
          return route.fulfill({ status: 503, json: { error: 'Setting temporarily unavailable' } });
        }
        data = { setting: { value: staffFont } };
      } else if (path === '/api/settings/staff_ordering_font_scale') {
        if (request.method() === 'PUT') staffFontScale = request.postDataJSON().value;
        data = { setting: { value: String(staffFontScale) } };
      } else if (path.startsWith('/api/settings/'))
        data = { setting: { value: 'false' }, settings: {} };
      return route.fulfill({ status: 200, json: data });
    });
  await mockApi(page);
  await page.goto(`${POS}/pos/`);
  const theme = page.getByTestId('sidebar-theme-toggle');
  await expect(theme).toBeVisible();
  await theme.click();
  const dialog = page.getByTestId('theme-settings-dialog');
  await expect(dialog.locator('input[value="th-sarabun-new"]')).toBeEnabled();
  await expect(dialog.locator('input:checked')).toHaveCount(0);
  expect(writes).toEqual([]);

  const proveFont = async (target: Page, expected: string) => {
    await target.evaluate(() => {
      document.querySelector('#local-font-proof')?.remove();
      const sample = document.createElement('p');
      sample.id = 'local-font-proof';
      sample.textContent = 'ข้าวผัดทะเล 150';
      document.body.append(sample);
    });
    await target.locator('#local-font-proof').evaluate(async (el) => {
      const style = getComputedStyle(el);
      await document.fonts.load(`400 ${style.fontSize} ${style.fontFamily}`, el.textContent ?? '');
      await document.fonts.ready;
    });
    const session = await target.context().newCDPSession(target);
    await session.send('DOM.enable');
    await session.send('CSS.enable');
    const { root } = await session.send('DOM.getDocument');
    const { nodeId } = await session.send('DOM.querySelector', {
      nodeId: root.nodeId,
      selector: '#local-font-proof',
    });
    const { fonts } = await session.send('CSS.getPlatformFontsForNode', { nodeId });
    expect(fonts.some((font) => font.postScriptName === expected)).toBe(true);
    await session.detach();
  };

  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true });
  try {
    const staff = await phone.newPage();
    await staff.addInitScript(() => {
      localStorage.setItem('flocafe:server-app-token', 'font-choice-fixture');
      localStorage.setItem(
        'flo-local-ui-font',
        JSON.stringify({ state: { font: 'th-sarabun-new' } }),
      );
    });
    await mockApi(staff);
    await staff.goto(`${SERVER}/server-standalone/`);
    await expect(staff.locator('html')).toHaveAttribute('data-ui-font', 'sukhumvit');
    await proveFont(staff, 'SukhumvitSet-Text');
    const scale = dialog.getByTestId('staff-default-font-scale');
    const larger = dialog.getByTestId('staff-default-font-larger');
    await expect(scale).toHaveText('100%');
    await larger.click();
    await expect(scale).toHaveText('110%');
    await larger.click();
    await expect(scale).toHaveText('120%');
    await expect.poll(() => staffFontScale).toBe(120);
    await staff.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(staff.locator('html')).toHaveCSS('font-size', '19.2px');

    for (const [id, postscript] of [
      ['th-sarabun-new', 'THSarabunNew'],
      ['flo-sans-condensed', 'FloSansCondensed-Regular'],
      ['sukhumvit', 'SukhumvitSet-Text'],
    ]) {
      const option = dialog.locator(`input[value="${id}"]`);
      await option.click();
      await expect(option).toBeChecked();
      await staff.evaluate(() => window.dispatchEvent(new Event('focus')));
      await expect(staff.locator('html')).toHaveAttribute('data-ui-font', id);
      await proveFont(staff, postscript);
    }

    await staff.getByRole('button', { name: 'โปรไฟล์พนักงาน', exact: true }).click();
    const profile = staff.getByTestId('server-app-staff-profile');
    await profile
      .locator('button')
      .filter({ has: staff.locator('svg.lucide-settings') })
      .click();
    await expect(profile.getByTestId('staff-font-larger')).toBeVisible();
    await expect(profile.getByTestId('staff-font-picker')).toHaveCount(0);
    await expect(page.locator('html')).not.toHaveAttribute('data-ui-font');

    await dialog.locator('input[value="flo-sans-condensed"]').click();
    await expect(dialog.locator('input[value="flo-sans-condensed"]')).toBeChecked();
    await page.reload();
    await theme.click();
    await expect(scale).toHaveText('120%');
    await dialog.getByTestId('staff-default-font-smaller').click();
    await expect(scale).toHaveText('110%');
    await expect(dialog.locator('input[value="flo-sans-condensed"]')).toBeChecked();
    await staff.reload();
    await expect(staff.locator('html')).toHaveAttribute('data-ui-font', 'flo-sans-condensed');
    expect(writes.filter((path) => path === '/api/settings/staff_ordering_font')).toHaveLength(4);
  } finally {
    await phone.close();
  }
});
