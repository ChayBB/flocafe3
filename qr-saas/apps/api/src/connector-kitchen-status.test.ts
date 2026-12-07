import { describe, expect, test } from 'bun:test';
import type { Sql } from 'postgres';
import { orderStatusOf, recordKitchenStatus } from './connector-kitchen-status';

describe('orderStatusOf', () => {
  test('follows the least advanced live line', () => {
    expect(orderStatusOf(['served', 'preparing', 'ready'])).toBe('preparing');
    expect(orderStatusOf(['ready', 'served'])).toBe('ready');
    expect(orderStatusOf(['served', 'served'])).toBe('served');
  });

  test('a line still waiting keeps the order accepted', () => {
    expect(orderStatusOf(['pending', 'served'])).toBe('pos_accepted');
  });

  test('cancelled lines do not hold the order back', () => {
    expect(orderStatusOf(['cancelled', 'served'])).toBe('served');
    expect(orderStatusOf(['cancelled', 'cancelled'])).toBe('cancelled');
  });
});

describe('recordKitchenStatus', () => {
  const scope = {
    tenantId: '17af0cea-0ab6-45db-8916-e8234a5fcb14',
    branchId: '2a19e099-7b87-4fcf-9aca-765762866213',
    installationId: null,
  };
  const orderId = '4c1507fa-071c-45cf-8ee1-151218f6ac5a';

  test('does not change the order or lines when a snapshot cannot identify every line', async () => {
    const writes: string[] = [];
    const tx = async (parts: TemplateStringsArray) => {
      const query = parts.join('?').trim();
      if (query.startsWith('SELECT o.id')) return [{ id: orderId, status: 'pos_accepted' }];
      if (query.startsWith('SELECT id FROM order_items')) return [{ id: 'one' }, { id: 'two' }];
      if (query.startsWith('UPDATE')) writes.push(query);
      return [];
    };
    const sql = { begin: (run: (query: typeof tx) => Promise<unknown>) => run(tx) } as unknown as Sql;

    expect(await recordKitchenStatus(sql, scope, { order_id: orderId, statuses: ['ready'] }))
      .toBe('unaligned');
    expect(writes).toEqual([]);
  });
});
