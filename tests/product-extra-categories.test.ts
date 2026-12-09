/**
 * Extra menu categories: the products API saves, reloads and removes display-only placements,
 * validates their ids, drops duplicates and the main category, and never lists a product twice.
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-product-extra-categories-'));

Module._load = function (request: string) {
  if (request === 'electron')
    return { app: { isPackaged: true, getPath: () => testDir, getVersion: () => 'test' } };
  return originalLoad.apply(this, arguments as any);
};

process.env.JWT_SECRET = 'test-secret-product-extra-categories';

const {
  initTestDb,
  createApp,
  startServer,
  seedOwnerUser,
  seedCategory,
  seedProduct,
  api,
  closeDatabase,
  assertOrThrow,
  assertEqualOrThrow,
} = require('./helpers/test-setup');
const { productRoutes } = require('../main/routes/products');
const { buildSearchIndex, searchMenu } = require('../shared/smart-search');

const sameIds = (actual: unknown, expected: string[], message: string) =>
  assertEqualOrThrow(JSON.stringify(actual), JSON.stringify(expected), message);

async function main() {
  console.log('Integration Test: product extra categories');
  const db = initTestDb();
  const { authHeader } = seedOwnerUser(db);
  seedCategory(db, 'cat-main', 'Rice');
  seedCategory(db, 'cat-fried', 'Fried');
  seedCategory(db, 'cat-spicy', 'Spicy');
  seedCategory(db, 'cat-hidden', 'Hidden');
  db.prepare("UPDATE categories SET is_active = 0 WHERE id = 'cat-hidden'").run();
  seedCategory(db, 'cat-gone', 'Gone');
  db.prepare("UPDATE categories SET deleted_at = '2026-01-01' WHERE id = 'cat-gone'").run();
  seedProduct(db, 'prod-existing', 'cat-main', 'Plain rice', 20);

  const app = createApp({ '/api/products': productRoutes });
  const { baseUrl, server } = await startServer(app);
  const request = (urlPath: string, method = 'GET', body?: unknown) =>
    api(baseUrl, urlPath, { method, body, headers: authHeader });

  try {
    const existing = await request('/api/products/prod-existing');
    sameIds(existing.data.product.extra_category_ids, [], 'a product starts with no extras');

    const created = await request('/api/products', 'POST', {
      name: 'Fried rice',
      category_id: 'cat-main',
      price: 60,
      extra_category_ids: ['cat-fried', ' cat-fried ', 'cat-main', 'cat-spicy'],
    });
    assertEqualOrThrow(created.status, 201, 'create with extras succeeds');
    const id = created.data.product.id;
    sameIds(
      created.data.product.extra_category_ids,
      ['cat-fried', 'cat-spicy'],
      'duplicates and the main category are dropped, order kept',
    );
    assertEqualOrThrow(created.data.product.category_id, 'cat-main', 'main category unchanged');

    const reloaded = await request(`/api/products/${id}`);
    sameIds(reloaded.data.product.extra_category_ids, ['cat-fried', 'cat-spicy'], 'extras reload');

    for (const [bad, label] of [
      [['cat-missing'], 'unknown id'],
      [['cat-hidden'], 'inactive category'],
      [['cat-gone'], 'deleted category'],
      ['cat-fried', 'non-array'],
      [[{ id: 'cat-fried' }], 'non-id entry'],
    ] as const) {
      const rejected = await request(`/api/products/${id}`, 'PUT', { extra_category_ids: bad });
      assertEqualOrThrow(rejected.status, 400, `rejects ${label}`);
    }
    sameIds(
      (await request(`/api/products/${id}`)).data.product.extra_category_ids,
      ['cat-fried', 'cat-spicy'],
      'a rejected update leaves extras untouched',
    );

    const untouched = await request(`/api/products/${id}`, 'PUT', { name: 'Fried rice special' });
    assertEqualOrThrow(untouched.status, 200, 'update without the field succeeds');
    sameIds(
      untouched.data.product.extra_category_ids,
      ['cat-fried', 'cat-spicy'],
      'omitting extra_category_ids keeps them',
    );

    const list = await request('/api/products?active=true');
    const rows = list.data.products.filter((product: { id: string }) => product.id === id);
    assertEqualOrThrow(rows.length, 1, 'the product is listed once despite extra placements');
    sameIds(rows[0].extra_category_ids, ['cat-fried', 'cat-spicy'], 'list carries extras');
    const byCategory = await request('/api/products?category_id=cat-fried');
    assertEqualOrThrow(
      byCategory.data.products.length,
      0,
      'category_id filter stays on the main category',
    );

    const promoted = await request(`/api/products/${id}`, 'PUT', { category_id: 'cat-fried' });
    assertEqualOrThrow(promoted.status, 200, 'main category can move to an extra one');
    sameIds(
      promoted.data.product.extra_category_ids,
      ['cat-spicy'],
      'the new main category leaves the extras',
    );

    db.prepare("UPDATE categories SET is_active = 0 WHERE id = 'cat-spicy'").run();
    const retained = await request(`/api/products/${id}`, 'PUT', {
      extra_category_ids: ['cat-spicy', 'cat-main'],
    });
    assertEqualOrThrow(retained.status, 200, 'an existing placement may stay after hiding');
    sameIds(retained.data.product.extra_category_ids, ['cat-spicy', 'cat-main'], 'kept and added');

    const cleared = await request(`/api/products/${id}`, 'PUT', { extra_category_ids: [] });
    assertEqualOrThrow(cleared.status, 200, 'clearing succeeds');
    sameIds(cleared.data.product.extra_category_ids, [], 'extras removed');
    assertEqualOrThrow(
      db.prepare('SELECT count(*) AS n FROM product_categories WHERE product_id = ?').get(id).n,
      0,
      'no link rows remain',
    );

    await request(`/api/products/${id}`, 'PUT', { extra_category_ids: ['cat-main'] });
    db.prepare("UPDATE categories SET deleted_at = '2026-02-01' WHERE id = 'cat-main'").run();
    sameIds(
      (await request(`/api/products/${id}`)).data.product.extra_category_ids,
      [],
      'a deleted category drops out of the extras',
    );

    const index = buildSearchIndex(
      [
        {
          id: 'p1',
          name: 'Fried rice',
          category_id: 'cat-main',
          extra_category_ids: ['cat-fried'],
        },
        { id: 'p2', name: 'Rice soup', category_id: 'cat-main' },
      ],
      [
        { id: 'cat-main', name: 'Rice' },
        { id: 'cat-fried', name: 'Fried' },
      ],
    );
    const scoped = searchMenu(index, 'rice', { categoryIds: new Set(['cat-fried']) });
    sameIds(
      scoped.map((hit: { productId: string }) => hit.productId),
      ['p1'],
      'smart search scoped to an extra category finds the product',
    );
    assertOrThrow(
      searchMenu(index, 'rice').filter((hit: { productId: string }) => hit.productId === 'p1')
        .length === 1,
      'smart search lists the product once',
    );
    console.log('  all product extra category checks passed');
  } finally {
    server.close();
    closeDatabase();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
