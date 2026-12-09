import { Router, type Request, type Response } from 'express';
import { requirePermission } from '../services/authorization';
import {
  createPairingCode,
  listTrustedDevices,
  revokeAllTrustedDevices,
  revokeTrustedDevice,
} from '../services/trusted-devices';

const router = Router();

router.get('/', requirePermission('settings.manage'), (_req: Request, res: Response) => {
  res.json({ devices: listTrustedDevices() });
});

/** A one-time code for pairing a staff device that has no password sign-in. */
router.post(
  '/pairing-code',
  requirePermission('settings.manage'),
  (req: Request, res: Response) => {
    const userId = (req as any).user?.userId;
    if (typeof userId !== 'string') {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    res.json(createPairingCode(userId));
  },
);

router.delete('/:id', requirePermission('settings.manage'), (req: Request, res: Response) => {
  if (!revokeTrustedDevice(String(req.params.id))) {
    res.status(404).json({ error: 'Device not found' });
    return;
  }
  res.json({ devices: listTrustedDevices() });
});

router.delete('/', requirePermission('settings.manage'), (_req: Request, res: Response) => {
  revokeAllTrustedDevices();
  res.json({ devices: listTrustedDevices() });
});

export { router as trustedDeviceRoutes };
