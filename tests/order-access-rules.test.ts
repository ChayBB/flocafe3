/** The shared order-access rules, run against the same vectors the qr-saas copy runs. */
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  evaluateStoreAccess,
  validateOrderAccess,
  type OrderAccessState,
  type TableAccess,
} from '../shared/order-access-rules';

const root = path.resolve(__dirname, '..');
const vectors = JSON.parse(
  fs.readFileSync(path.join(root, 'tests/fixtures/order-access-vectors.json'), 'utf8'),
);

assert.equal(
  fs.readFileSync(path.join(root, 'qr-saas/apps/api/src/order-access-rules.ts'), 'utf8').replace(/\r\n/g, '\n'),
  fs.readFileSync(path.join(root, 'shared/order-access-rules.ts'), 'utf8').replace(/\r\n/g, '\n'),
  'qr-saas/apps/api/src/order-access-rules.ts must stay a byte-identical copy of shared/order-access-rules.ts',
);

for (const vector of vectors.store) {
  const config =
    vector.config === null ? null : vector.config === 'garbage' ? { v: 2 } : vectors.configs[vector.config];
  const verdict = evaluateStoreAccess({
    config,
    now: new Date(vector.now),
    businessDayClosed: vector.closed,
  });
  assert.deepEqual(verdict, { state: vector.state, code: vector.code }, vector.name);
}

const STORE_CODES: Record<string, string | null> = {
  OPEN: null,
  PAUSED: 'STORE_PAUSED',
  CLOSED: 'STORE_CLOSED',
};
const now = new Date('2026-12-07T05:00:00Z');
const ago = (seconds: number) => new Date(now.getTime() - seconds * 1000);
for (const vector of vectors.decisions) {
  const decision = validateOrderAccess({
    store: { state: vector.store as OrderAccessState, code: STORE_CODES[vector.store] as never },
    table: vector.table as TableAccess,
    ...(vector.pos
      ? {
          pos: {
            lastSeenAt: vector.pos.lastSeenAgoS === null ? null : ago(vector.pos.lastSeenAgoS),
            offlineAfterS: vector.pos.offlineAfterS,
            now,
          },
        }
      : {}),
    ...(vector.order
      ? { order: { createdAt: ago(vector.order.ageS), maxAgeS: vector.order.maxAgeS, now } }
      : {}),
  });
  assert.deepEqual(decision, vector.ok ? { ok: true } : { ok: false, code: vector.code }, vector.name);
}

console.log(`Order access rules passed (${vectors.store.length + vectors.decisions.length} vectors)`);
