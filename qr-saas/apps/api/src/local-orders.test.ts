import { expect, test } from 'bun:test';
import type { Sql } from 'postgres';
import { localOrders } from './local-orders';

const identity = { tenantId: '11111111-1111-4111-8111-111111111111', branchId: '22222222-2222-4222-8222-222222222222', installationId: null };
const untouched = new Proxy({}, { get() { throw new Error('the database must not be reached'); } }) as unknown as Sql;
const app = localOrders({ sql: untouched, authorize: (request) => (request.headers.get('authorization') === 'Bearer ok' ? identity : null) });
const post = (body: unknown, authorization = 'Bearer ok') => app.handle(new Request('http://localhost/api/v1/connectors/local-orders', {
  method: 'POST', headers: { authorization, 'content-type': 'application/json' }, body: JSON.stringify(body),
})).then((response) => response.status);
const order = { client_key: 'page-key-0001', pos_table_id: 'tb-1', request_hash: 'a'.repeat(64), items: [{ menu_item_id: 'x', quantity: 1 }], total_satang: 100 };

test('only a paired connector reports local orders, in the stored key and hash shapes', async () => {
  expect(await post({ orders: [order] }, 'Bearer nope')).toBe(401);
  expect(await post({ orders: [{ ...order, client_key: 'short' }] })).toBe(422);
  expect(await post({ orders: [{ ...order, request_hash: 'not-a-hash' }] })).toBe(422);
  expect(await post({ orders: [] })).toBe(422);
  expect((await app.handle(new Request('http://localhost/api/v1/connectors/menu-ids'))).status).toBe(401);
});
