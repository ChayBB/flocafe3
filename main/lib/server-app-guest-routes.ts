import type { NextFunction, Request, Response } from 'express';
import { getSettingValue, upsertSettings } from '../db';

const KEY = 'server_app_guest_routes_enabled';

/** Guest ordering on the Server App port; owners using the local QR gateway can turn it off. */
export function isServerAppGuestRoutesEnabled(): boolean {
  return getSettingValue(KEY) !== 'false';
}

export function setServerAppGuestRoutesEnabled(enabled: boolean): void {
  upsertSettings({ [KEY]: enabled ? 'true' : 'false' });
}

/** Hides the guest API and the guest table page while guest routes are off. */
export function serverAppGuestRoutesGate(req: Request, res: Response, next: NextFunction): void {
  if (isServerAppGuestRoutesEnabled()) return next();
  if (req.path === '/api/guest' || req.path.startsWith('/api/guest/')) {
    res.status(404).json({ error: 'Not found', code: 'guest_routes_disabled' });
    return;
  }
  if (req.method === 'GET' && req.query.table !== undefined && !req.path.startsWith('/api/')) {
    res
      .status(404)
      .type('text/plain')
      .send('Guest ordering is not available at this address. Scan the table QR code again.');
    return;
  }
  next();
}
