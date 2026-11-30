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
const {
  attachMenuTranslations,
  attachKdsMenuNames,
  translateOrderMenuItems,
} = require('../main/services/menu-translations');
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
  const { authHeader, userId: ownerId } = seedOwnerUser(db);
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

  const { billRoutes } = require('../main/routes/bills');
  const app = createApp({
    '/api/menu-translations': menuTranslationRoutes,
    '/api/bills': billRoutes,
    '/api/orders': require('../main/routes/orders').orderRoutes,
    '/api/products': require('../main/routes/products').productRoutes,
    '/api/categories': require('../main/routes/categories').categoryRoutes,
  });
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

    db.prepare(
      "INSERT INTO product_variants (id, product_id, name, price) VALUES ('v-reuse', 'p-1', 'จานใหญ่', 120)",
    ).run();
    let reused = attachMenuTranslations(db, {
      categories: [],
      products: [{ id: 'p-1', name: 'ตีนไก่', variants: [{ id: 'v-reuse', name: 'จานใหญ่' }] }],
    });
    assertEqualOrThrow(
      reused.products[0].variants[0].translations.en.name,
      'Large',
      'existing option translation applies to matching names',
    );
    let reusedList = await call('?locale=en');
    assertEqualOrThrow(
      reusedList.data.entities.variant.find((r: any) => r.id === 'v-reuse').translation.name,
      'Large',
      'translation editor shows reused text',
    );
    await call('/variant/v-reuse/en', 'PUT', { name: 'Big plate', status: 'draft' });
    reused = attachMenuTranslations(db, {
      categories: [],
      products: [{ id: 'p-1', name: 'ตีนไก่', variants: [{ id: 'v-reuse', name: 'จานใหญ่' }] }],
    });
    assertOrThrow(
      !reused.products[0].variants[0].translations?.en,
      'explicit draft is never auto-published through reuse',
    );

    db.prepare(
      "INSERT INTO addons (id, addon_group_id, name, price) VALUES ('a-reuse', 'g-1', 'เผ็ดมาก', 0)",
    ).run();
    const reusedAddon = translateOrderMenuItems(
      db,
      [{ product_id: 'p-1', product_name: 'ตีนไก่', addons: [{ id: 'a-reuse', name: 'เผ็ดมาก' }] }],
      'en',
    );
    assertEqualOrThrow(
      reusedAddon.items[0].addons[0].name,
      'Extra hot',
      'receipt uses existing matching modifier translation',
    );
    await call('/variant/v-reuse/en', 'PUT', { name: 'Big plate', status: 'published' });
    db.prepare(
      "INSERT INTO product_variants (id, product_id, name, price) VALUES ('v-conflict', 'p-1', 'จานใหญ่', 120)",
    ).run();
    const conflict = attachMenuTranslations(db, {
      categories: [],
      products: [{ id: 'p-1', name: 'ตีนไก่', variants: [{ id: 'v-conflict', name: 'จานใหญ่' }] }],
    });
    assertOrThrow(
      !conflict.products[0].variants[0].translations?.en,
      'conflicting existing translations are not guessed',
    );

    seedProduct(db, 'p-csv', 'cat-1', '=SUM(1,2)\n"ข้าว"', 10);
    await call('/product/p-csv/en', 'PUT', { name: 'Rice, "special"', status: 'draft' });
    const exported = await fetch(`${baseUrl}/api/menu-translations/export?locale=en`, {
      headers: authHeader,
    });
    assertEqualOrThrow(exported.status, 200, 'translation CSV export succeeds');
    assertOrThrow(
      exported.headers.get('content-type')?.includes('text/csv'),
      'export content type is CSV',
    );
    assertOrThrow(
      exported.headers.get('content-disposition')?.includes('menu-translations-en-export.csv'),
      'export filename includes selected language',
    );
    const csvBytes = Buffer.from(await exported.arrayBuffer());
    assertEqualOrThrow(
      csvBytes.subarray(0, 3).toString('hex'),
      'efbbbf',
      'CSV has UTF-8 BOM for Thai in spreadsheets',
    );
    const csvText = csvBytes.toString('utf8');
    for (const entity of ['category', 'product', 'variant', 'modifier_group', 'modifier_option'])
      assertOrThrow(csvText.includes(`\n${entity},`), `CSV includes ${entity}`);
    assertOrThrow(csvText.includes('Braised chicken feet'), 'CSV includes saved translations');
    assertOrThrow(csvText.includes('"Rice, ""special"""'), 'CSV quotes commas and embedded quotes');
    assertOrThrow(csvText.includes("'="), 'CSV neutralizes spreadsheet formulas');
    assertOrThrow(csvText.includes('quote-v1'), 'CSV uses product export encoding marker');
    const invalidExport = await fetch(`${baseUrl}/api/menu-translations/export?locale=../bad`, {
      headers: authHeader,
    });
    assertEqualOrThrow(invalidExport.status, 400, 'invalid export language rejected');
    const anonymousExport = await fetch(`${baseUrl}/api/menu-translations/export?locale=en`);
    assertEqualOrThrow(anonymousExport.status, 401, 'translation export requires authentication');

    const staffCatalog = await api(baseUrl, '/api/products?active=true&menu_translations=true', {
      headers: authHeader,
    });
    assertEqualOrThrow(staffCatalog.status, 200, 'staff catalog can request translations');
    const staffDish = staffCatalog.data.products.find((p: any) => p.id === 'p-1');
    assertEqualOrThrow(
      staffDish.translations.en.name,
      'Braised chicken feet',
      'staff receives published menu names',
    );
    assertEqualOrThrow(
      staffDish.variants.find((v: any) => v.id === 'v-1').translations.en.name,
      'Large',
      'staff receives translated sizes',
    );
    const staffCategories = await api(baseUrl, '/api/categories?menu_translations=true', {
      headers: authHeader,
    });
    assertEqualOrThrow(
      staffCategories.data.categories.find((c: any) => c.id === 'cat-1').translations.en.name,
      'Fried',
      'staff receives translated categories',
    );

    const originalItem = {
      product_id: 'p-1',
      product_name: 'ตีนไก่ตุ๋น',
      quantity: 2,
      unit_price: 120,
      variant_selection: JSON.stringify({ id: 'v-1', name: 'จานใหญ่', price: 120 }),
      addons: [{ id: 'a-1', name: 'เผ็ดมาก', quantity: 1, price: 0 }],
      special_instructions: 'จานใหญ่ เผ็ดมาก | No onion',
      customer_menu_locale: 'en',
    };
    const snapshot = JSON.stringify(originalItem);
    const kitchen = attachKdsMenuNames(db, [
      originalItem,
      { ...originalItem, customer_menu_locale: 'th' },
      { ...originalItem, customer_menu_locale: null },
      { ...originalItem, customer_menu_locale: 'zh-Hant' },
    ]);
    assertOrThrow(
      kitchen[0].menu_display.thai.includes('ตีนไก่'),
      'KDS keeps Thai alongside customer text',
    );
    assertOrThrow(
      kitchen[0].menu_display.customer.includes('Braised chicken feet'),
      'KDS customer menu translated',
    );
    assertOrThrow(kitchen[0].menu_display.customer.includes('Large'), 'KDS variant translated');
    assertOrThrow(
      kitchen[0].menu_display.customer.includes('Extra hot'),
      'KDS modifier translated',
    );
    assertEqualOrThrow(
      kitchen[1].menu_display.customer,
      kitchen[1].menu_display.thai,
      'Thai customer needs one name',
    );
    assertEqualOrThrow(kitchen[2].menu_display.locale, 'th', 'old orders use base locale');
    assertEqualOrThrow(
      kitchen[3].menu_display.customer,
      kitchen[3].menu_display.thai,
      'draft translation falls back',
    );
    const english = translateOrderMenuItems(db, [originalItem], 'en');
    assertEqualOrThrow(
      english.items[0].product_name,
      'Braised chicken feet',
      'English print overrides customer language',
    );
    assertEqualOrThrow(english.items[0].variant_selection.name, 'Large', 'English print variant');
    assertEqualOrThrow(english.items[0].addons[0].name, 'Extra hot', 'English print modifier');
    assertEqualOrThrow(
      english.items[0].special_instructions,
      'No onion',
      'strip duplicated original choices, preserve free text',
    );
    assertEqualOrThrow(english.items[0].unit_price, 120, 'translation preserves prices');
    assertEqualOrThrow(english.missing, false, 'all translations available');
    assertEqualOrThrow(
      JSON.stringify(originalItem),
      snapshot,
      'presentation never mutates snapshots',
    );
    assertOrThrow(
      translateOrderMenuItems(db, [{ ...originalItem, product_id: 'unknown' }], 'en').missing,
      'unavailable translations are reported',
    );

    const orderId = Number(
      db
        .prepare(
          "INSERT INTO orders (order_number, user_id, type, total) VALUES ('LANG-TEST', ?, 'takeaway', 240)",
        )
        .run(ownerId).lastInsertRowid,
    );
    db.prepare(
      "INSERT INTO order_items (order_id, product_id, product_name, quantity, unit_price, subtotal, total, customer_menu_locale, variant_selection, special_instructions) VALUES (?, 'p-1', 'ตีนไก่ตุ๋น', 2, 120, 240, 240, 'zh-Hant', ?, 'Large | No onion')",
    ).run(orderId, originalItem.variant_selection);
    const billId = Number(
      db
        .prepare(
          "INSERT INTO bills (bill_number, order_id, subtotal, total) VALUES ('LANG-BILL', ?, 240, 240)",
        )
        .run(orderId).lastInsertRowid,
    );
    const cashier = await api(baseUrl, `/api/orders/${orderId}`, { headers: authHeader });
    assertEqualOrThrow(cashier.status, 200, 'cashier order loads');
    assertEqualOrThrow(
      cashier.data.order.items[0].special_instructions,
      'No onion',
      'cashier hides translated variant note',
    );
    const defaultBill = await api(baseUrl, `/api/bills/${billId}`, { headers: authHeader });
    assertEqualOrThrow(defaultBill.status, 200, 'default bill loads');
    assertEqualOrThrow(
      defaultBill.data.bill.order.items[0].special_instructions,
      'No onion',
      'default bill hides translated variant note',
    );
    const billResponse = await api(baseUrl, `/api/bills/${billId}?menu_language=en`, {
      headers: authHeader,
    });
    assertEqualOrThrow(billResponse.status, 200, 'cashier can fetch English receipt data');
    assertEqualOrThrow(
      billResponse.data.bill.order.items[0].product_name,
      'Braised chicken feet',
      'receipt ignores customer Chinese selection',
    );
    assertEqualOrThrow(billResponse.data.bill.total, 240, 'receipt total unchanged');
    assertEqualOrThrow(
      db.prepare('SELECT product_name FROM order_items WHERE order_id = ?').get(orderId)
        .product_name,
      'ตีนไก่ตุ๋น',
      'persisted receipt snapshot unchanged',
    );
    const { sanitizeGuestOrderItems } = require('../main/lib/guest-order');
    const sanitized = sanitizeGuestOrderItems(db, [
      { product_id: 'p-1', variant_id: 'v-1', quantity: 1, customer_menu_locale: 'ZH-hant' },
    ]);
    assertEqualOrThrow(
      sanitized.items?.[0]?.customer_menu_locale,
      'zh-Hant',
      'customer locale survives sanitizing',
    );
    assertOrThrow(
      db.pragma('table_info(order_items)').some((c: any) => c.name === 'customer_menu_locale'),
      'fresh database stores customer locale',
    );
    const { parseCSV } = require('../main/lib/menu-csv-parser');
    const templateResponse = await fetch(`${baseUrl}/api/menu-translations/template?locale=en`, {
      headers: authHeader,
    });
    assertEqualOrThrow(templateResponse.status, 200, 'blank translation template downloads');
    const templateRows = parseCSV(await templateResponse.text());
    const nameColumn = templateRows[0].indexOf('name');
    assertOrThrow(
      templateRows.slice(1).every((row: string[]) => !row[nameColumn]),
      'template leaves all translated names blank',
    );
    const { toQuoteV1CsvRow, FLO_CSV_ENCODING_COLUMN } = require('../main/lib/csv');
    const importCsv = [
      'entity,id,locale,name,status,' + FLO_CSV_ENCODING_COLUMN,
      toQuoteV1CsvRow(['product', 'p-csv', 'en', '=Rice, "imported"', 'published', 'quote-v1']),
      toQuoteV1CsvRow(['variant', 'v-1', 'en', '', 'draft', 'quote-v1']),
      toQuoteV1CsvRow(['product', 'missing', 'en', 'Ghost', 'published', 'quote-v1']),
      toQuoteV1CsvRow(['product', 'p-1', 'zh', 'Wrong language', 'published', 'quote-v1']),
    ].join('\n');
    let imported = await call('/import?locale=en', 'POST', { csv: importCsv });
    assertEqualOrThrow(imported.status, 200, 'translation CSV imports');
    assertEqualOrThrow(imported.data.created, 1, 'one translation saved');
    assertEqualOrThrow(imported.data.skipped, 3, 'blank and invalid rows skipped');
    assertEqualOrThrow(imported.data.errors.length, 2, 'invalid rows reported separately');
    const importedRow = db
      .prepare(
        "SELECT name, status FROM product_translations WHERE product_id = 'p-csv' AND locale = 'en'",
      )
      .get();
    assertEqualOrThrow(
      importedRow.name,
      '=Rice, "imported"',
      'CSV safely roundtrips formulas, commas and quotes',
    );
    assertEqualOrThrow(
      importedRow.status,
      'published',
      'import preserves chosen publication status',
    );
    assertEqualOrThrow(
      db
        .prepare(
          "SELECT name FROM product_variant_translations WHERE variant_id = 'v-1' AND locale = 'en'",
        )
        .get().name,
      'Large',
      'blank CSV does not delete existing translation',
    );
    seedProduct(db, 'p-other', 'cat-1', 'อาหารอีกจาน', 80);
    db.prepare("UPDATE product_variants SET name = 'จานพิเศษ' WHERE id = 'v-1'").run();
    db.prepare("UPDATE addons SET name = 'เผ็ดพิเศษ' WHERE id = 'a-1'").run();
    db.prepare(
      `INSERT INTO product_variants (id, product_id, name, price, created_at, updated_at)
       VALUES ('v-other', 'p-other', 'จานพิเศษ', 120, ?, ?)`,
    ).run(now(), now());
    const portableCsv = [
      'entity,id,parent_id,locale,source_name,name,status',
      'variant,foreign-variant,foreign-product,en,จานพิเศษ,Family size,published',
      'modifier_option,foreign-addon,foreign-group,en,เผ็ดพิเศษ,Very spicy,published',
      'product,foreign-product,foreign-category,en,ตีนไก่ตุ๋นยาจีน,Chicken feet,published',
      'modifier_group,foreign-group,,en,ความเผ็ด,,draft',
      'category,foreign-category,,en,ของทอด,,draft',
      'variant,unmatched,unknown-product,en,จานใหญ่,Wrong size,published',
      'variant,second-variant,foreign-product,en,จานพิเศษ,Duplicate size,published',
    ].join('\n');
    const portable = await call('/import?locale=en', 'POST', { csv: portableCsv });
    assertEqualOrThrow(portable.status, 200, 'cross-device CSV imports');
    assertEqualOrThrow(portable.data.created, 3, 'unique rows match without local IDs');
    assertEqualOrThrow(portable.data.skipped, 4, 'blank, unknown and duplicate rows are skipped');
    assertEqualOrThrow(
      db
        .prepare(
          "SELECT name FROM product_variant_translations WHERE variant_id = 'v-1' AND locale = 'en'",
        )
        .get().name,
      'Family size',
      'same-name variants are matched under their mapped parent',
    );
    assertEqualOrThrow(
      db
        .prepare(
          "SELECT name FROM product_variant_translations WHERE variant_id = 'v-other' AND locale = 'en'",
        )
        .get(),
      undefined,
      'same-name variant under another parent receives no translation',
    );
    assertEqualOrThrow(
      db
        .prepare(
          "SELECT name FROM modifier_option_translations WHERE addon_id = 'a-1' AND locale = 'en'",
        )
        .get().name,
      'Very spicy',
      'modifier option matches a group with a different ID and no translation',
    );
    imported = await call('/import?locale=en', 'POST', {
      csv: 'entity,id,locale,name\nproduct,p-1,en,"unterminated',
    });
    assertEqualOrThrow(imported.status, 400, 'malformed CSV rejected');
    imported = await call('/import?locale=en', 'POST', { csv: 'name\nUnidentified' });
    assertEqualOrThrow(imported.status, 400, 'missing identity columns rejected');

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

  closeDatabase();
  activeTestDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-menu-locale-upgrade-'));
  const v154 = buildIdealSchemaDb(154);
  v154.prepare("INSERT INTO categories (id, name) VALUES ('keep-cat', 'Keep')").run();
  v154
    .prepare(
      "INSERT INTO products (id, category_id, name, price) VALUES ('keep-p', 'keep-cat', 'Keep dish', 59)",
    )
    .run();
  v154.prepare("INSERT INTO orders (order_number) VALUES ('KEEP-155')").run();
  const oldOrder = v154.prepare("SELECT id FROM orders WHERE order_number = 'KEEP-155'").get();
  v154
    .prepare(
      "INSERT INTO order_items (order_id, product_id, product_name, quantity, unit_price, subtotal, total) VALUES (?, 'keep-p', 'Keep dish', 2, 59, 118, 118)",
    )
    .run(oldOrder.id);
  fs.writeFileSync(path.join(activeTestDir, 'flo.db'), v154.serialize());
  v154.close();
  initDatabase();
  const upgraded = getDatabase()
    .prepare("SELECT * FROM order_items WHERE product_name = 'Keep dish'")
    .get();
  assertEqualOrThrow(upgraded.customer_menu_locale, null, 'v154 orders get nullable locale');
  assertEqualOrThrow(upgraded.quantity, 2, 'v155 preserves existing quantity');
  assertEqualOrThrow(upgraded.unit_price, 59, 'v155 preserves existing price');
  checkUpgrade();
  console.log('  all menu translation checks passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
