import type { getDatabase } from '../db';
import { dayBoundsInTimezone, tenantBusinessDayStartTime } from '../db';
import { currentBusinessDate, storeTimezone } from './attendance';

type Db = ReturnType<typeof getDatabase>;

export interface NetSalesRow {
  product_id: string;
  product_name: string;
  category_id: string | null;
  category_name: string | null;
  net_quantity: number;
}

export interface BasketLine {
  order_id: string;
  product_id: string;
  category_id: string | null;
}

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * `lookbackDays` complete business days ending `offsetDays` before today, as dates and as
 * half-open UTC bounds. Offset 0 ends yesterday; offset 7 is the week before that.
 */
export function salesWindow(
  db: Db,
  lookbackDays: number,
  today: string = currentBusinessDate(db),
  offsetDays = 0,
) {
  const timezone = storeTimezone(db);
  const startTime = tenantBusinessDayStartTime(db);
  const startDate = addDays(today, -lookbackDays - offsetDays);
  const endDate = addDays(today, -1 - offsetDays);
  return {
    startDate,
    endDate,
    start: dayBoundsInTimezone(startDate, timezone, startTime)[0],
    end: dayBoundsInTimezone(endDate, timezone, startTime)[1],
  };
}

const PAID_BILLS = `paid AS MATERIALIZED (
  SELECT b.id, b.order_id, b.split_group_id FROM bills b
  JOIN orders o ON o.id = b.order_id
  WHERE b.payment_status IN ('paid', 'partially_refunded')
    AND b.paid_at >= ? AND b.paid_at < ?
    AND o.status != 'cancelled'
)`;

const ELIGIBLE_LINES = `FROM paid
  JOIN order_items oi ON oi.order_id = paid.order_id
  LEFT JOIN bill_items bi ON bi.bill_id = paid.id AND bi.order_item_id = oi.id
  JOIN products p ON p.id = oi.product_id AND p.is_active = 1 AND p.deleted_at IS NULL
  LEFT JOIN categories c ON c.id = p.category_id
  WHERE COALESCE(oi.status, 'pending') NOT IN ('cancelled', 'voided', 'void_adjustment', 'refunded')
    AND (paid.split_group_id IS NULL OR paid.split_group_id = '' OR bi.bill_id IS NOT NULL)
    AND (p.category_id IS NULL OR (c.is_active = 1 AND c.deleted_at IS NULL))`;

/**
 * Net quantity per menu item on bills paid in `[start, end)`. Voided and refunded lines are
 * already flipped to a terminal status and their mirror `void_adjustment` rows are skipped, so
 * nothing is subtracted twice. Split bills count each line through its `bill_items` share.
 */
export function aggregateNetSales(db: Db, start: string, end: string): NetSalesRow[] {
  return db
    .prepare(
      `WITH ${PAID_BILLS}
       SELECT oi.product_id, p.name AS product_name, p.category_id, c.name AS category_name,
         SUM(CASE WHEN paid.split_group_id IS NULL OR paid.split_group_id = ''
                  THEN oi.quantity ELSE bi.quantity END) AS net_quantity
       ${ELIGIBLE_LINES}
       GROUP BY oi.product_id
       HAVING net_quantity > 0
       ORDER BY net_quantity DESC, oi.product_id`,
    )
    .all(start, end) as NetSalesRow[];
}

/**
 * One row per (order, menu item) with paid, non-voided quantity in `[start, end)`. An order is
 * one basket however many bills split it, and each item counts once per basket.
 */
export function basketLines(db: Db, start: string, end: string): BasketLine[] {
  return db
    .prepare(
      `WITH ${PAID_BILLS}
       SELECT CAST(paid.order_id AS TEXT) AS order_id, oi.product_id, p.category_id
       ${ELIGIBLE_LINES}
       GROUP BY paid.order_id, oi.product_id
       HAVING SUM(CASE WHEN paid.split_group_id IS NULL OR paid.split_group_id = ''
                       THEN oi.quantity ELSE bi.quantity END) > 0
       ORDER BY paid.order_id, oi.product_id`,
    )
    .all(start, end) as BasketLine[];
}
