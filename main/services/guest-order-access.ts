import { getDatabase, getSettingValue, upsertSettings } from '../db';
import { currentBusinessDate } from './attendance';
import { GUEST_USER_ID } from '../lib/guest-order';

const KEY = 'guest_order_access';
type State = 'OPEN' | 'PAUSED' | 'CLOSING' | 'CLOSED';

export function guestOrderAccess() {
  const stored = getSettingValue(KEY);
  if (stored === null) return null;
  const db = getDatabase();
  const businessDate = currentBusinessDate(db);
  const closed = db
    .prepare("SELECT 1 FROM cash_closures WHERE business_date = ? AND scope = 'day'")
    .get(businessDate);
  let state: State = 'CLOSED';
  if (!closed) {
    try {
      const value = JSON.parse(stored);
      if (
        value.business_date === businessDate &&
        ['OPEN', 'PAUSED', 'CLOSING', 'CLOSED'].includes(value.state)
      )
        state = value.state;
    } catch {
      // Invalid persisted state stays closed.
    }
  }
  return { state, business_date: businessDate };
}

export function setGuestOrderAccess(state: State, actor: string) {
  const businessDate = currentBusinessDate(getDatabase());
  upsertSettings({ [KEY]: JSON.stringify({ state, business_date: businessDate, actor }) });
  return guestOrderAccess();
}

export function beginGuestOrderDayClose(businessDate: string, actor: string) {
  const access = guestOrderAccess();
  if (
    access?.business_date === businessDate &&
    (access.state === 'OPEN' || access.state === 'PAUSED')
  ) {
    setGuestOrderAccess('CLOSING', actor);
  }
}

export function assertGuestOrderingOpen(userId: string) {
  if (userId !== GUEST_USER_ID) return;
  const access = guestOrderAccess();
  if (access && access.state !== 'OPEN') {
    throw Object.assign(new Error('Store is not accepting guest orders'), {
      statusCode: 409,
      code: 'STORE_ORDERING_CLOSED',
    });
  }
}
