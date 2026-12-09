/**
 * Integration Test: /api/staff-ordering serves the Server App's smart search switches and the
 * store's food dictionary; managers edit the dictionary and every change is recorded.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/staff-ordering-api.test.ts
 */

const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-staff-ordering-'));
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron') {
    return { app: { isPackaged: true, getPath: () => testDir, getVersion: () => 'test' } };
  }
  return originalLoad.apply(this, arguments as any);
};

process.env.JWT_SECRET = 'test-secret-staff-ordering';

const jwt = require('jsonwebtoken');
const {
  initTestDb,
  createApp,
  startServer,
  seedOwnerUser,
  api,
  assertOrThrow,
  assertEqualOrThrow,
  closeDatabase,
} = require('./helpers/test-setup');
const { now } = require('../main/db');
const { staffOrderingRoutes } = require('../main/routes/staff-ordering');
const { getJWTSecret } = require('../main/routes/auth');
const {
  DEFAULT_STAFF_ORDERING_FEATURES,
  DEFAULT_STAFF_ORDERING_PREFS,
  effectiveMenuLayout,
} = require('../shared/staff-ordering');
const { GLOBAL_SEARCH_DICTIONARY } = require('../shared/smart-search-dictionary');

function seedStaff(db: any, id: string, role: string) {
  db.prepare(
    `INSERT INTO users (id, name, email, password, role, is_active, created_at, updated_at)
     VALUES (?, ?, ?, 'x', ?, 1, ?, ?)`,
  ).run(id, id, `${id}@test.local`, role, now(), now());
  const token = jwt.sign({ userId: id, email: `${id}@test.local`, role }, getJWTSecret(), {
    expiresIn: '1h',
  });
  return { Authorization: `Bearer ${token}` };
}

const json = (value: unknown) => JSON.stringify(value);

async function main() {
  // A staff member's own layout wins; the store default applies only to staff who have not chosen.
  const storeOff = DEFAULT_STAFF_ORDERING_FEATURES;
  const storeVertical = { ...storeOff, verticalLayout: true, defaultLayout: 'vertical' };
  const chose = (menuLayout: string | null) => ({ ...DEFAULT_STAFF_ORDERING_PREFS, menuLayout });
  assertEqualOrThrow(
    effectiveMenuLayout(storeOff, chose(null)),
    'standard',
    'nothing chosen, store off',
  );
  assertEqualOrThrow(
    effectiveMenuLayout(storeOff, chose('vertical')),
    'vertical',
    'own choice with store off',
  );
  assertEqualOrThrow(
    effectiveMenuLayout(storeVertical, chose(null)),
    'vertical',
    'store default applies',
  );
  assertEqualOrThrow(
    effectiveMenuLayout(storeVertical, chose('standard')),
    'standard',
    'own choice wins',
  );

  const db = initTestDb();
  const { authHeader: owner } = seedOwnerUser(db);
  const server1 = seedStaff(db, 'srv-amy', 'server');
  const productCount = db.prepare('SELECT COUNT(*) AS n FROM products').get().n;

  const app = createApp({ '/api/staff-ordering': staffOrderingRoutes });
  const { baseUrl, server } = await startServer(app);
  try {
    const anonymous = await api(baseUrl, '/api/staff-ordering');
    assertEqualOrThrow(anonymous.status, 401, 'staff ordering config needs a signed-in user');

    const first = await api(baseUrl, '/api/staff-ordering', { headers: server1 });
    assertEqualOrThrow(first.status, 200, `staff ordering config responds (${json(first.data)})`);
    assertEqualOrThrow(
      json(first.data.features),
      json(DEFAULT_STAFF_ORDERING_FEATURES),
      'every feature is off and the layout is standard by default',
    );
    assertEqualOrThrow(
      first.data.dictionary.length,
      GLOBAL_SEARCH_DICTIONARY.length,
      'the built-in dictionary ships with no store words',
    );

    const serverCannotToggle = await api(baseUrl, '/api/staff-ordering/settings', {
      method: 'PUT',
      headers: server1,
      body: { smartSearch: true },
    });
    assertEqualOrThrow(serverCannotToggle.status, 403, 'a server cannot turn features on');
    const badFlag = await api(baseUrl, '/api/staff-ordering/settings', {
      method: 'PUT',
      headers: owner,
      body: { smartSearch: 'yes' },
    });
    assertEqualOrThrow(badFlag.status, 400, 'a non-boolean switch is rejected');
    const badLayout = await api(baseUrl, '/api/staff-ordering/settings', {
      method: 'PUT',
      headers: owner,
      body: { defaultLayout: 'grid' },
    });
    assertEqualOrThrow(badLayout.status, 400, 'an unknown default layout is rejected');
    const enabled = await api(baseUrl, '/api/staff-ordering/settings', {
      method: 'PUT',
      headers: owner,
      body: { smartSearch: true, foodDictionary: true },
    });
    assertEqualOrThrow(enabled.status, 200, 'the owner turns features on');
    assertOrThrow(
      enabled.data.features.smartSearch && !enabled.data.features.verticalLayout,
      'only the switches sent change',
    );
    assertEqualOrThrow(
      enabled.data.features.verticalSmartToolbar,
      false,
      'the vertical smart toolbar stays off until turned on',
    );
    const toolbarOn = await api(baseUrl, '/api/staff-ordering/settings', {
      method: 'PUT',
      headers: owner,
      body: { verticalSmartToolbar: true },
    });
    assertEqualOrThrow(
      toolbarOn.data.features.verticalSmartToolbar,
      true,
      'the owner turns the toolbar on',
    );
    const badToolbar = await api(baseUrl, '/api/staff-ordering/settings', {
      method: 'PUT',
      headers: owner,
      body: { verticalSmartToolbar: 1 },
    });
    assertEqualOrThrow(badToolbar.status, 400, 'a non-boolean toolbar switch is rejected');

    const serverCannotEdit = await api(baseUrl, '/api/staff-ordering/dictionary', {
      method: 'POST',
      headers: server1,
      body: { term: 'ข้าวผัดหมู', synonyms: ['ขม'], kind: 'abbreviation' },
    });
    assertEqualOrThrow(serverCannotEdit.status, 403, 'a server cannot edit the dictionary');
    const invalid = await api(baseUrl, '/api/staff-ordering/dictionary', {
      method: 'POST',
      headers: owner,
      body: { term: 'ข้าวผัดหมู', synonyms: [], kind: 'abbreviation' },
    });
    assertEqualOrThrow(invalid.status, 400, 'an entry without words is rejected');

    const created = await api(baseUrl, '/api/staff-ordering/dictionary', {
      method: 'POST',
      headers: owner,
      body: { term: 'ข้าวผัดหมู', synonyms: ['ขม', 'ขม '], kind: 'abbreviation' },
    });
    assertEqualOrThrow(created.status, 201, `owner adds a word (${json(created.data)})`);
    const id = created.data.entry.id;
    assertEqualOrThrow(json(created.data.entry.synonyms), json(['ขม']), 'repeated words collapse');
    assertOrThrow(created.data.duplicates.length > 0, 'a term the built-in list knows is flagged');

    const served = await api(baseUrl, '/api/staff-ordering', { headers: server1 });
    assertOrThrow(
      served.data.dictionary.some((entry: { id: string }) => entry.id === id),
      'staff search receives the store word',
    );

    const disabled = await api(
      baseUrl,
      `/api/staff-ordering/dictionary/${encodeURIComponent(id)}`,
      {
        method: 'PUT',
        headers: owner,
        body: { enabled: false },
      },
    );
    assertEqualOrThrow(disabled.status, 200, 'owner turns a word off');
    assertEqualOrThrow(disabled.data.entry.term, 'ข้าวผัดหมู', 'a partial update keeps the term');
    const afterDisable = await api(baseUrl, '/api/staff-ordering', { headers: server1 });
    assertOrThrow(
      !afterDisable.data.dictionary.some((entry: { id: string }) => entry.id === id),
      'a word turned off leaves staff search',
    );

    await api(baseUrl, '/api/staff-ordering/settings', {
      method: 'PUT',
      headers: owner,
      body: { foodDictionary: false },
    });
    await api(baseUrl, `/api/staff-ordering/dictionary/${encodeURIComponent(id)}`, {
      method: 'PUT',
      headers: owner,
      body: { enabled: true },
    });
    const flagOff = await api(baseUrl, '/api/staff-ordering', { headers: server1 });
    assertEqualOrThrow(
      flagOff.data.dictionary.length,
      GLOBAL_SEARCH_DICTIONARY.length,
      'with the dictionary switch off, store words are not served',
    );

    const missing = await api(baseUrl, '/api/staff-ordering/dictionary/store:nope', {
      method: 'DELETE',
      headers: owner,
    });
    assertEqualOrThrow(missing.status, 404, 'deleting an unknown word is a 404');
    const removed = await api(baseUrl, `/api/staff-ordering/dictionary/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: owner,
    });
    assertEqualOrThrow(removed.status, 200, 'owner deletes a word');

    const listed = await api(baseUrl, '/api/staff-ordering/dictionary', { headers: owner });
    assertEqualOrThrow(listed.data.store.length, 0, 'the store dictionary is empty again');
    assertEqualOrThrow(
      json(listed.data.history.map((row: { action: string }) => row.action)),
      json(['delete', 'update', 'update', 'create']),
      'every change is recorded, newest first',
    );
    assertOrThrow(
      listed.data.history.every((row: { actor_user_id: string }) => row.actor_user_id),
      'each change names who made it',
    );

    db.prepare("UPDATE settings SET value = '{broken' WHERE key = 'staff_search_dictionary'").run();
    const corrupt = await api(baseUrl, '/api/staff-ordering', { headers: server1 });
    assertEqualOrThrow(corrupt.status, 200, 'a corrupt stored dictionary does not break the menu');

    assertEqualOrThrow(
      db.prepare('SELECT COUNT(*) AS n FROM products').get().n,
      productCount,
      'no menu rows are created or removed',
    );
    console.log('All staff ordering checks passed');
  } finally {
    server.close();
    closeDatabase();
    fs.rmSync(testDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('Test failed:', err);
  process.exit(1);
});
