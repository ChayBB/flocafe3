import { Router, Request, Response } from 'express';
import { getDatabase, now } from '../db';
import { requirePermission } from '../services/authorization';
import { getPointsConfig, listTiers } from '../lib/loyalty-points';
import {
  readCampaignSettings,
  readMarketingFlags,
  requireMarketingModule,
  updateCampaignSettings,
  updateMarketingFlags,
} from '../services/marketing/flags';
import {
  campaignRecipients,
  deleteCampaign,
  getCampaign,
  listCampaigns,
  previewCampaign,
  saveCampaign,
  sendCampaign,
} from '../services/marketing/campaigns';
import { consentHistory, MarketingError, recordConsent } from '../services/marketing/consent';
import {
  adjustPoints,
  anonymizeMember,
  exportMember,
  memberSummary,
  memberTimeline,
  replaceTiers,
  setLoyaltyMode,
} from '../services/marketing/members';
import {
  deleteSegment,
  getSegment,
  listSegments,
  previewRules,
  saveSegment,
} from '../services/marketing/segments';
import { validateSegmentRules } from '../../shared/marketing';

const router = Router();

function actorId(req: Request): string | null {
  const userId = (req as any).user?.userId;
  return userId ? String(userId) : null;
}

/** Runs `work` in one transaction and maps marketing errors to their status and code. */
function handle(res: Response, work: () => unknown, failure: string) {
  try {
    const db = getDatabase();
    res.json(db.transaction(work)());
  } catch (error: unknown) {
    if (error instanceof MarketingError)
      return res.status(error.status).json({ error: error.message, code: error.code });
    res.locals.postHogError = error;
    console.error(`[API] ${failure}:`, error);
    res.status(500).json({ error: failure });
  }
}

router.get('/flags', requirePermission('marketing.view'), (_req, res) =>
  handle(
    res,
    () => {
      const db = getDatabase();
      return { ...readMarketingFlags(db), loyaltyMode: getPointsConfig(db).mode };
    },
    'Failed to load marketing flags',
  ),
);

router.put('/flags', requirePermission('marketing.settings.manage'), (req, res) =>
  handle(
    res,
    () => {
      const body = req.body ?? {};
      const patch: Record<string, boolean> = {};
      for (const key of ['center', 'membership', 'campaigns'])
        if (typeof body[key] === 'boolean') patch[key] = body[key];
      return updateMarketingFlags(getDatabase(), patch, actorId(req), now());
    },
    'Failed to save marketing flags',
  ),
);

const membership = requireMarketingModule('membership', getDatabase);

router.get('/members/:id', membership, requirePermission('marketing.view'), (req, res) =>
  handle(res, () => memberSummary(getDatabase(), String(req.params.id)), 'Failed to load member'),
);

router.get('/members/:id/timeline', membership, requirePermission('marketing.view'), (req, res) =>
  handle(
    res,
    () =>
      memberTimeline(getDatabase(), String(req.params.id), {
        before: typeof req.query.before === 'string' ? req.query.before : null,
        limit: Number(req.query.limit) || 50,
      }),
    'Failed to load timeline',
  ),
);

router.post(
  '/members/:id/points-adjust',
  membership,
  requirePermission('marketing.settings.manage'),
  (req: Request, res: Response) =>
    handle(
      res,
      () =>
        adjustPoints(getDatabase(), {
          customerId: String(req.params.id),
          points: req.body?.points,
          reason: req.body?.reason,
          actorUserId: actorId(req),
          at: now(),
        }),
      'Failed to adjust points',
    ),
);

router.get('/members/:id/consents', membership, requirePermission('marketing.view'), (req, res) =>
  handle(
    res,
    () => consentHistory(getDatabase(), String(req.params.id)),
    'Failed to load consents',
  ),
);

router.post(
  '/members/:id/consents',
  membership,
  requirePermission('marketing.consent.manage'),
  (req: Request, res: Response) =>
    handle(
      res,
      () =>
        recordConsent(getDatabase(), {
          customerId: String(req.params.id),
          purpose: req.body?.purpose,
          status: req.body?.status,
          source: req.body?.source ?? 'staff',
          noticeVersion: req.body?.notice_version,
          actorUserId: actorId(req),
          at: now(),
        }),
      'Failed to record consent',
    ),
);

router.get(
  '/members/:id/export',
  membership,
  requirePermission('marketing.member.export'),
  (req: Request, res: Response) =>
    handle(
      res,
      () => exportMember(getDatabase(), String(req.params.id), actorId(req), now()),
      'Failed to export member',
    ),
);

router.post(
  '/members/:id/anonymize',
  membership,
  requirePermission('marketing.member.export'),
  (req: Request, res: Response) =>
    handle(
      res,
      () => {
        if (req.body?.confirm !== true)
          throw new MarketingError('Confirm the change first', 'confirmation_required');
        anonymizeMember(getDatabase(), String(req.params.id), actorId(req), now());
        return { ok: true };
      },
      'Failed to anonymize member',
    ),
);

router.get('/tiers', membership, requirePermission('marketing.view'), (_req, res) =>
  handle(res, () => listTiers(getDatabase()), 'Failed to load tiers'),
);

router.put('/tiers', membership, requirePermission('marketing.manage'), (req, res) =>
  handle(
    res,
    () => replaceTiers(getDatabase(), req.body?.tiers, actorId(req), now()),
    'Failed to save tiers',
  ),
);

router.put(
  '/loyalty-mode',
  membership,
  requirePermission('marketing.settings.manage'),
  (req: Request, res: Response) =>
    handle(
      res,
      () => ({
        mode: setLoyaltyMode(getDatabase(), {
          mode: req.body?.mode,
          confirm: req.body?.confirm,
          actorUserId: actorId(req),
          at: now(),
        }),
      }),
      'Failed to change loyalty mode',
    ),
);

router.get('/segments', membership, requirePermission('marketing.view'), (_req, res) =>
  handle(res, () => listSegments(getDatabase()), 'Failed to load segments'),
);

router.post('/segments/preview', membership, requirePermission('marketing.view'), (req, res) =>
  handle(
    res,
    () => {
      const { rules, errors } = validateSegmentRules(req.body?.rules);
      if (errors.length > 0) throw new MarketingError(errors.join(', '), 'rules_invalid');
      return previewRules(getDatabase(), rules, now());
    },
    'Failed to preview segment',
  ),
);

router.post('/segments', membership, requirePermission('marketing.manage'), (req, res) =>
  handle(
    res,
    () =>
      saveSegment(getDatabase(), {
        name: req.body?.name,
        rules: req.body?.rules,
        actorUserId: actorId(req),
        at: now(),
      }),
    'Failed to save segment',
  ),
);

router.put('/segments/:id', membership, requirePermission('marketing.manage'), (req, res) =>
  handle(
    res,
    () =>
      saveSegment(getDatabase(), {
        id: String(req.params.id),
        name: req.body?.name,
        rules: req.body?.rules,
        actorUserId: actorId(req),
        at: now(),
      }),
    'Failed to save segment',
  ),
);

router.delete('/segments/:id', membership, requirePermission('marketing.manage'), (req, res) =>
  handle(
    res,
    () => {
      deleteSegment(getDatabase(), String(req.params.id), actorId(req), now());
      return { ok: true };
    },
    'Failed to delete segment',
  ),
);

router.get('/segments/:id/preview', membership, requirePermission('marketing.view'), (req, res) =>
  handle(
    res,
    () => {
      const db = getDatabase();
      return previewRules(db, getSegment(db, String(req.params.id)).rules, now());
    },
    'Failed to preview segment',
  ),
);

const campaigns = requireMarketingModule('campaigns', getDatabase);

router.get('/campaign-settings', campaigns, requirePermission('marketing.view'), (_req, res) =>
  handle(res, () => readCampaignSettings(getDatabase()), 'Failed to load campaign settings'),
);

router.put(
  '/campaign-settings',
  campaigns,
  requirePermission('marketing.settings.manage'),
  (req: Request, res: Response) =>
    handle(
      res,
      () => updateCampaignSettings(getDatabase(), req.body ?? {}, actorId(req), now()),
      'Failed to save campaign settings',
    ),
);

router.get('/campaigns', campaigns, requirePermission('marketing.view'), (_req, res) =>
  handle(res, () => listCampaigns(getDatabase()), 'Failed to load campaigns'),
);

router.get('/campaigns/:id', campaigns, requirePermission('marketing.view'), (req, res) =>
  handle(res, () => getCampaign(getDatabase(), String(req.params.id)), 'Failed to load campaign'),
);

router.get(
  '/campaigns/:id/recipients',
  campaigns,
  requirePermission('marketing.view'),
  (req, res) =>
    handle(
      res,
      () => campaignRecipients(getDatabase(), String(req.params.id)),
      'Failed to load recipients',
    ),
);

router.post('/campaigns', campaigns, requirePermission('marketing.campaigns.manage'), (req, res) =>
  handle(
    res,
    () =>
      saveCampaign(getDatabase(), {
        name: req.body?.name,
        segmentId: req.body?.segment_id,
        message: req.body?.message,
        actorUserId: actorId(req),
        at: now(),
      }),
    'Failed to save campaign',
  ),
);

router.put(
  '/campaigns/:id',
  campaigns,
  requirePermission('marketing.campaigns.manage'),
  (req, res) =>
    handle(
      res,
      () =>
        saveCampaign(getDatabase(), {
          id: String(req.params.id),
          name: req.body?.name,
          segmentId: req.body?.segment_id,
          message: req.body?.message,
          actorUserId: actorId(req),
          at: now(),
        }),
      'Failed to save campaign',
    ),
);

router.delete(
  '/campaigns/:id',
  campaigns,
  requirePermission('marketing.campaigns.manage'),
  (req: Request, res: Response) =>
    handle(
      res,
      () => {
        deleteCampaign(getDatabase(), String(req.params.id), actorId(req), now());
        return { ok: true };
      },
      'Failed to delete campaign',
    ),
);

router.post(
  '/campaigns/:id/preview',
  campaigns,
  requirePermission('marketing.campaigns.manage'),
  (req: Request, res: Response) =>
    handle(
      res,
      () => previewCampaign(getDatabase(), String(req.params.id), now(), new Date()),
      'Failed to preview campaign',
    ),
);

router.post(
  '/campaigns/:id/send',
  campaigns,
  requirePermission('marketing.campaigns.send'),
  async (req: Request, res: Response) => {
    try {
      res.json(
        await sendCampaign(getDatabase(), {
          id: String(req.params.id),
          confirm: req.body?.confirm,
          actorUserId: actorId(req),
          at: now(),
          nowDate: new Date(),
        }),
      );
    } catch (error: unknown) {
      if (error instanceof MarketingError)
        return res.status(error.status).json({ error: error.message, code: error.code });
      res.locals.postHogError = error;
      console.error('[API] Failed to send campaign:', error);
      res.status(500).json({ error: 'Failed to send campaign' });
    }
  },
);

export { router as marketingRoutes };
