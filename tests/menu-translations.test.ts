/**
 * Menu translations: migration v151 adds the translation tables without touching menu rows, the
 * API saves translations against the base text, flags them for review when that text changes, and
 * the guest menu carries only published translations in the store's menu languages.
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
let activeTestDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-menu-translations-'));

Module._load = function (request: string) {
  if (request === 'electron')
    return { app: { isPackaged: true, getPath: () => activeTestDir, getVersion: () => 'test' } };
  return originalLoad.apply(this, arguments as any);
};

process.env.JWT_SECRET = 'test-secret-menu-translations';

const {
  initTestDb,
  createApp,
  startServer,
  seedOwnerUser,
  seedCategory,
  seedProduct,
  api,
  closeDatabase,
  now,
  assertOrThrow,
  assertEqualOrThrow,
} = require('./helpers/test-setup');
const {
  initDatabase,
  getDatabase,
  buildIdealSchemaDb,
  MENU_TRANSLATION_TABLES,
} = require('../main/db');
const { menuTranslationRoutes } = require('../main/routes/menu-translations');
const { attachMenuTranslations } = require('../main/services/menu-translations');
const {
  canonicalMenuLocale,
  localizedMenuText,
  pickMenuLocale,
} = require('../shared/menu-translations');

const tables = (db: any): string[] =>
  db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all()
    .map((row: any) => row.name);

function checkResolver() {
  assertEqualOrThrow(canonicalMenuLocale('zh-hant'), 'zh-Hant', 'locale tags are canonical');
  assertEqualOrThrow(canonicalMenuLocale('EN'), 'en', 'language codes are lower case');
  assertEqualOrThrow(canonicalMenuLocale('../x'), null, 'junk is not a locale');

  const row = {
    name: 'ตีนไก่',
    description: 'ตุ๋น',
    translations: { en: { name: 'Chicken feet' }, ms: { name: '  ' } },
  };
  assertEqualOrThrow(localizedMenuText(row, 'name', 'th', 'th'), 'ตีนไก่', 'base shows base text');
  assertEqualOrThrow(localizedMenuText(row, 'name', 'en', 'th'), 'Chicken feet', 'translated name');
  assertEqualOrThrow(
    localizedMenuText(row, 'description', 'en', 'th'),
    'ตุ๋น',
    'a missing field falls back to the base text',
  );
  assertEqualOrThrow(localizedMenuText(row, 'name', 'ms', 'th'), 'ตีนไก่', 'blank falls back');
  assertEqualOrThrow(localizedMenuText(row, 'name', 'zh', 'th'), 'ตีนไก่', 'missing falls back');

  const available = ['th', 'en', 'zh-Hant'];
  assertEqualOrThrow(pickMenuLocale(['en-US', 'th'], available, 'th'), 'en', 'same language');
  assertEqualOrThrow(pickMenuLocale(['zh-Hant-TW'], available, 'th'), 'zh-Hant', 'script match');
  assertEqualOrThrow(pickMenuLocale(['fr-FR', 'de'], available, 'th'), 'th', 'falls back');
}

function checkUpgrade() {
  closeDatabase();
  activeTestDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-menu-translations-upgrade-'));
  const legacy = buildIdealSchemaDb(150);
  assertOrThrow(!tables(legacy).includes('product_translations'), 'v150 has no translations');
  legacy.prepare(`INSERT INTO categories (id, name) VALUES ('cat-keep', 'ของทอด')`).run();
  legacy
    .prepare(
      `INSERT INTO products (id, category_id, name, price) VALUES ('p-keep', 'cat-keep', 'ปีกไก่', 59)`,
    )
    .run();
  legacy.prepare(`INSERT OR REPLACE INTO settings (key, value) VALUES ('language', 'th')`).run();
  fs.writeFileSync(path.join(activeTestDir, 'flo.db'), legacy.serialize());
  legacy.close();

  initDatabase();
  const db = getDatabase();
  for (const { table } of MENU_TRANSLATION_TABLES) {
    assertOrThrow(tables(db).includes(table), `upgrade creates ${table}`);
  }
  const kept = db.prepare("SELECT name, price FROM products WHERE id = 'p-keep'").get();
  assertEqualOrThrow(kept?.name, 'ปีกไก่', 'menu rows survive the upgrade');
  assertEqualOrThrow(kept?.price, 59, 'prices survive the upgrade');
  const setting = (key: string) =>
    db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value;
  assertEqualOrThrow(setting('menu_base_locale'), 'th', 'the base locale is the store language');
  assertEqualOrThrow(setting('menu_locales'), '[]', 'no menu languages yet');
  closeDatabase();
}

async function main() {
  console.log('Menu translations');
  checkResolver();

  const db = initTestDb();
  for (const { table } of MENU_TRANSLATION_TABLES) {
    assertOrThrow(tables(db).includes(table), `fresh install has ${table}`);
  }
  db.prepare(`INSERT OR REPLACE INTO settings (key, value) VALUES ('language', 'th')`).run();
  const { authHeader } = seedOwnerUser(db);
  seedCategory(db, 'cat-1', 'ของทอด');
  seedProduct(db, 'p-1', 'cat-1', 'ตีนไก่ตุ๋น', 80);
  db.prepare(
    `INSERT INTO product_variants (id, product_id, name, price, created_at, updated_at)
     VALUES ('v-1', 'p-1', 'จานใหญ่', 120, ?, ?)`,
  ).run(now(), now());
  db.prepare(
    `INSERT INTO addon_groups (id, name, created_at, updated_at) VALUES ('g-1', 'ความเผ็ด', ?, ?)`,
  ).run(now(), now());
  db.prepare(
    `INSERT INTO addons (id, addon_group_id, name, price, created_at, updated_at)
     VALUES ('a-1', 'g-1', 'เผ็ดมาก', 0, ?, ?)`,
  ).run(now(), now());

  const app = createApp({ '/api/menu-translations': menuTranslationRoutes });
  const { baseUrl, server } = await startServer(app);
  const call = (urlPath: string, method = 'GET', body?: unknown) =>
    api(baseUrl, `/api/menu-translations${urlPath}`, { method, body, headers: authHeader });

  try {
    let res = await call('/settings');
    assertEqualOrThrow(res.data.base_locale, 'th', 'base locale follows the store language');
    assertEqualOrThrow(res.data.locales.length, 0, 'no menu languages by default');

    res = await call('/product/p-1/en', 'PUT', { name: 'Chicken feet', status: 'published' });
    assertEqualOrThrow(res.status, 400, 'a language must be added before translating into it');

    res = await call('/settings', 'PUT', { locales: ['EN', 'th', 'zh-hant', 'en'] });
    assertEqualOrThrow(res.status, 200, 'menu languages save');
    assertEqualOrThrow(res.data.locales.join(','), 'en,zh-Hant', 'locales are canonical, no base');
    res = await call('/settings', 'PUT', { locales: ['not a locale'] });
    assertEqualOrThrow(res.status, 400, 'invalid locales are refused');

    res = await call('/product/p-1/en', 'PUT', { name: '  ', status: 'published' });
    assertEqualOrThrow(res.status, 400, 'a translated name is required');
    res = await call('/product/missing/en', 'PUT', { name: 'Ghost' });
    assertEqualOrThrow(res.status, 404, 'unknown menu rows are refused');
    res = await call('/widget/p-1/en', 'PUT', { name: 'X' });
    assertEqualOrThrow(res.status, 404, 'unknown entity types are refused');

    const saves = [
      [
        '/product/p-1/en',
        { name: 'Braised chicken feet', description: 'Slow cooked', status: 'published' },
      ],
      ['/product/p-1/zh-Hant', { name: '滷雞爪', status: 'draft' }],
      ['/variant/v-1/en', { name: 'Large', status: 'published' }],
      ['/category/cat-1/en', { name: 'Fried', status: 'published' }],
      ['/modifier_group/g-1/en', { name: 'Spice level', status: 'published' }],
      ['/modifier_option/a-1/en', { name: 'Extra hot', status: 'published' }],
    ] as const;
    for (const [urlPath, body] of saves) {
      res = await call(urlPath, 'PUT', body);
      assertEqualOrThrow(res.status, 200, `saves ${urlPath}`);
    }
    res = await call('/product/p-1/en', 'PUT', {
      name: 'Braised chicken feet',
      status: 'published',
    });
    assertEqualOrThrow(
      db
        .prepare(
          "SELECT COUNT(*) AS n FROM product_translations WHERE product_id = 'p-1' AND locale = 'en'",
        )
        .get().n,
      1,
      'saving again updates the one row per item and language',
    );

    res = await call('?locale=en');
    let product = res.data.entities.product.find((row: any) => row.id === 'p-1');
    assertEqualOrThrow(product.source.name, 'ตีนไก่ตุ๋น', 'the list shows the base text');
    assertEqualOrThrow(product.translation.name, 'Braised chicken feet', 'and the translation');
    assertEqualOrThrow(product.translation.stale, false, 'a fresh translation is not stale');

    db.prepare("UPDATE products SET price = 95 WHERE id = 'p-1'").run();
    res = await call('?locale=en');
    product = res.data.entities.product.find((row: any) => row.id === 'p-1');
    assertEqualOrThrow(product.translation.stale, false, 'a price change does not need review');

    db.prepare("UPDATE products SET name = 'ตีนไก่ตุ๋นยาจีน' WHERE id = 'p-1'").run();
    res = await call('?locale=en');
    product = res.data.entities.product.find((row: any) => row.id === 'p-1');
    assertEqualOrThrow(product.translation.stale, true, 'a base name change needs review');

    const menu = attachMenuTranslations(db, {
      categories: [{ id: 'cat-1', name: 'ของทอด', children: [] }],
      products: [
        {
          id: 'p-1',
          name: 'ตีนไก่ตุ๋นยาจีน',
          category: { id: 'cat-1', name: 'ของทอด' },
          variants: [{ id: 'v-1', name: 'จานใหญ่' }],
          addon_groups: [{ id: 'g-1', name: 'ความเผ็ด', addons: [{ id: 'a-1', name: 'เผ็ดมาก' }] }],
        },
      ],
    });
    const guestProduct = menu.products[0];
    assertEqualOrThrow(
      guestProduct.translations?.en?.name,
      'Braised chicken feet',
      'a stale but published translation still reaches guests',
    );
    assertOrThrow(!guestProduct.translations?.['zh-Hant'], 'drafts stay off the guest menu');
    assertEqualOrThrow(guestProduct.variants[0].translations?.en?.name, 'Large', 'variants');
    assertEqualOrThrow(guestProduct.category.translations?.en?.name, 'Fried', 'product category');
    assertEqualOrThrow(menu.categories[0].translations?.en?.name, 'Fried', 'menu categories');
    assertEqualOrThrow(
      guestProduct.addon_groups[0].addons[0].translations?.en?.name,
      'Extra hot',
      'add-ons',
    );

    res = await call('/product/p-1/en', 'DELETE');
    assertEqualOrThrow(res.status, 200, 'translations delete');
    db.prepare("DELETE FROM addons WHERE id = 'a-1'").run();
    assertEqualOrThrow(
      db
        .prepare("SELECT COUNT(*) AS n FROM modifier_option_translations WHERE addon_id = 'a-1'")
        .get().n,
      0,
      'deleting a menu row deletes its translations',
    );
  } finally {
    server.close();
  }

  checkUpgrade();
  console.log('  all menu translation checks passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
