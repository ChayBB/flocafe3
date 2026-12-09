import { expect, test } from 'bun:test';
import { Elysia, t } from 'elysia';
import { sha256 } from '../../../packages/shared/src/index';
import { branchQrHostDomain, branchQrHostGuard, type BranchRef } from './branch-qr-host';

const ours: BranchRef = { tenant_id: '11111111-1111-4111-8111-111111111111', branch_id: '22222222-2222-4222-8222-222222222222' };
const theirs: BranchRef = { tenant_id: ours.tenant_id, branch_id: '33333333-3333-4333-8333-333333333333' };
const OUR_KEY = '44444444-4444-4444-8444-444444444444';
const THEIR_KEY = '55555555-5555-4555-8555-555555555555';

function app(domain: string | null = 'aiwittaya.com') {
  return new Elysia()
    .use(branchQrHostGuard({
      domain,
      lookup: {
        branchForLabel: async (label) => (label === 'qr-siam' ? ours : label === 'qr-other' ? theirs : null),
        branchForSession: async (hash) => (hash === sha256('our-token') ? ours : hash === sha256('their-token') ? theirs : null),
        branchForTableKey: async (key) => (key === OUR_KEY ? ours : key === THEIR_KEY ? theirs : null),
      },
    }))
    .get('/api/v1/menu', () => ({ ok: true }))
    .post('/api/v1/orders', () => ({ ok: true }))
    .post('/api/v1/table-qr/session', () => ({ ok: true }), { body: t.Object({ table_key: t.String() }) })
    .get('/api/v1/connectors/catalog', () => ({ ok: true }))
    .put('/api/v1/admin/branch-qr-host', () => ({ ok: true }));
}

const call = (host: string, path: string, init: RequestInit = {}) =>
  app().handle(new Request(`https://${host}${path}`, init)).then((response) => response.status);
const join = (host: string, key: string) =>
  call(host, '/api/v1/table-qr/session', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ table_key: key }) });

test('the main ordering host and unconfigured deployments are unchanged', async () => {
  expect(await call('order.aiwittaya.com', '/api/v1/connectors/catalog')).toBe(200);
  expect(await join('order.aiwittaya.com', THEIR_KEY)).toBe(200);
  const off = app(null);
  expect((await off.handle(new Request('https://qr-siam.aiwittaya.com/api/v1/connectors/catalog'))).status).toBe(200);
  expect(branchQrHostDomain(' AIWITTAYA.com ')).toBe('aiwittaya.com');
  expect(branchQrHostDomain('not a domain')).toBeNull();
});

test('a branch host serves only customer routes of a known branch', async () => {
  expect(await call('qr-siam.aiwittaya.com', '/api/v1/connectors/catalog')).toBe(404);
  expect(await call('qr-siam.aiwittaya.com', '/api/v1/admin/branch-qr-host', { method: 'PUT' })).toBe(404);
  expect(await call('qr-unknown.aiwittaya.com', '/api/v1/menu', { headers: { 'x-flo-table-key': OUR_KEY } })).toBe(404);
  expect(await call('qr-a.b.aiwittaya.com', '/api/v1/connectors/catalog')).toBe(200);
});

test('a branch host refuses table keys and sessions from another branch', async () => {
  expect(await join('qr-siam.aiwittaya.com', OUR_KEY)).toBe(200);
  expect(await join('qr-siam.aiwittaya.com', THEIR_KEY)).toBe(409);
  expect(await call('qr-siam.aiwittaya.com', '/api/v1/menu', { headers: { 'x-flo-table-key': OUR_KEY } })).toBe(200);
  expect(await call('qr-siam.aiwittaya.com', '/api/v1/menu', { headers: { 'x-flo-table-key': THEIR_KEY } })).toBe(404);
  const order = (token: string) => call('qr-siam.aiwittaya.com', '/api/v1/orders', { method: 'POST', headers: { authorization: `Bearer ${token}` } });
  expect(await order('our-token')).toBe(200);
  expect(await order('their-token')).toBe(401);
});
