/** The KDS announces a new item only when it reaches the display within 10 seconds of the order. */
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  KDS_ANNOUNCE_MAX_AGE_MS,
  isKdsItemFreshToAnnounce,
  kdsItemOrderedAtMs,
  kdsServerClockOffsetMs,
} from '../frontend/src/lib/kds-announce-freshness';
import { assertEqualOrThrow, assertOrThrow } from './helpers/test-setup';

const orderedAt = Date.parse('2026-11-28T05:00:00.000Z');
const order = { created_at: '2026-11-28 04:00:00', released_at: null };
const item = { created_at: '2026-11-28 05:00:00' };

assertEqualOrThrow(KDS_ANNOUNCE_MAX_AGE_MS, 10_000, 'the announce window is 10 seconds');
assertEqualOrThrow(
  kdsItemOrderedAtMs(item, order),
  orderedAt,
  'an item added to an open order counts from its own UTC storage time, not the order',
);
assertOrThrow(
  isKdsItemFreshToAnnounce(item, order, orderedAt + 3_000),
  'an item arriving 3 seconds after ordering is announced',
);
assertOrThrow(
  isKdsItemFreshToAnnounce(item, order, orderedAt + 10_000),
  'an item arriving exactly 10 seconds after ordering is announced',
);
assertOrThrow(
  !isKdsItemFreshToAnnounce(item, order, orderedAt + 10_001),
  'an item arriving more than 10 seconds after ordering stays silent',
);
assertOrThrow(
  !isKdsItemFreshToAnnounce(item, order, orderedAt + 15 * 60_000),
  'an item from a display that was offline for 15 minutes stays silent',
);

const scheduled = { created_at: '2026-11-28 03:00:00', released_at: '2026-11-28T05:00:00.000Z' };
const scheduledItem = { created_at: '2026-11-28 03:00:00' };
assertOrThrow(
  isKdsItemFreshToAnnounce(scheduledItem, scheduled, orderedAt + 2_000),
  'a scheduled order counts from its release to the kitchen',
);
assertOrThrow(
  !isKdsItemFreshToAnnounce(scheduledItem, scheduled, orderedAt + 11_000),
  'a scheduled order released more than 10 seconds ago stays silent',
);
assertOrThrow(
  isKdsItemFreshToAnnounce({}, { created_at: '2026-11-28 05:00:00' }, orderedAt + 1_000),
  'an item without its own time falls back to the order time',
);
assertOrThrow(
  isKdsItemFreshToAnnounce({ created_at: 'garbage' }, { created_at: '' }, orderedAt),
  'an unreadable timestamp never silences the kitchen',
);

// A display whose clock runs 30 seconds fast still announces a fresh item, judged on server time.
const deviceNow = orderedAt + 2_000 + 30_000;
const offset = kdsServerClockOffsetMs('2026-11-28T05:00:02.000Z', deviceNow);
assertEqualOrThrow(offset, -30_000, 'the clock offset is server time minus device time');
assertOrThrow(
  isKdsItemFreshToAnnounce(item, order, deviceNow + (offset ?? 0)),
  'a fast device clock does not silence a fresh item',
);
assertEqualOrThrow(kdsServerClockOffsetMs(undefined, deviceNow), null, 'no server_time, no offset');

const read = (file: string) => fs.readFileSync(path.join(process.cwd(), file), 'utf8');
const workspace = read('frontend/src/components/kds/KdsWorkspace.tsx');
assertOrThrow(
  /isKdsItemFreshToAnnounce\(item, order, receivedAt\)/.test(workspace) &&
    /const fresh = toAnnounce\(order\);/.test(workspace) &&
    /const hasFresh = orders\.some\(\(order\) => toAnnounce\(order\)\.length > 0\);/.test(
      workspace,
    ),
  'the KDS read-out and new-order beep both pass through the freshness gate',
);
assertOrThrow(
  /type: 'initial_data',[\s\S]*?server_time: new Date\(\)\.toISOString\(\)/.test(
    read('main/services/kds.ts'),
  ),
  'WebSocket and station REST snapshots carry the server time',
);
assertOrThrow(
  /server_time: new Date\(\)\.toISOString\(\)/.test(read('main/routes/kds.ts')),
  'the main API KDS orders route carries the server time',
);
const hook = read('frontend/src/hooks/useKdsConnection.ts');
assertOrThrow(
  (hook.match(/noteServerTime\(serverClockOffsetRef, (data|msg)\.server_time\)/g) || []).length ===
    2,
  'both REST and WebSocket order updates refresh the server clock offset',
);
assertOrThrow(
  (read('main/db.ts').match(/function projectKdsOrder[\s\S]*?\];/)?.[0] || '').includes(
    "'released_at',",
  ),
  'station-scoped KDS payloads keep the scheduled release time',
);

console.log('kds-announce-freshness: all assertions passed');
