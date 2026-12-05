import { Router, Request, Response, NextFunction } from 'express';
import { getDatabase, now } from '../db';
import { requirePermission } from '../services/authorization';
import { getPointsConfig, listTiers } from '../lib/loyalty-points';
import {
  marketingModuleEnabled,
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
import {
  calendarRange,
  defaultRange,
  deleteEvent,
  listEvents,
  saveEvent,
  setLunarDate,
  storeToday,
} from '../services/marketing/calendar';
import {
  deleteRule,
  listRules,
  listRuns,
  previewRule,
  runAutomations,
  saveRule,
  setRuleEnabled,
} from '../services/marketing/automation';
import { attribution, memberAnalytics } from '../services/marketing/analytics';
import { consentHistory, MarketingError, recordConsent } from '../services/marketing/consent';
import {
  deletePost,
  getPost,
  listPosts,
  publishPost,
  savePost,
  schedulePost,
  unschedulePost,
} from '../services/marketing/social';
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
import { MARKETING_FLAG_SETTINGS, validateSegmentRules } from '../../shared/marketing';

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
      for (const key of Object.keys(MARKETING_FLAG_SETTINGS))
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

/** Send mode and quiet hours are shared by SMS campaigns and Facebook posts. */
function sendingModule(_req: Request, res: Response, next: NextFunction) {
  const db = getDatabase();
  if (marketingModuleEnabled(db, 'campaigns') || marketingModuleEnabled(db, 'facebook'))
    return next();
  res.status(404).json({ error: 'Not found', code: 'marketing_disabled' });
}

router.get('/campaign-settings', sendingModule, requirePermission('marketing.view'), (_req, res) =>
  handle(res, () => readCampaignSettings(getDatabase()), 'Failed to load campaign settings'),
);

router.put(
  '/campaign-settings',
  sendingModule,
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

const facebook = requireMarketingModule('facebook', getDatabase);

router.get('/social-posts', facebook, requirePermission('marketing.view'), (_req, res) =>
  handle(res, () => listPosts(getDatabase()), 'Failed to load posts'),
);

router.get('/social-posts/:id', facebook, requirePermission('marketing.view'), (req, res) =>
  handle(res, () => getPost(getDatabase(), String(req.params.id)), 'Failed to load post'),
);

router.post('/social-posts', facebook, requirePermission('marketing.social.manage'), (req, res) =>
  handle(
    res,
    () =>
      savePost(getDatabase(), {
        message: req.body?.message,
        link: req.body?.link,
        actorUserId: actorId(req),
        at: now(),
      }),
    'Failed to save post',
  ),
);

router.put(
  '/social-posts/:id',
  facebook,
  requirePermission('marketing.social.manage'),
  (req: Request, res: Response) =>
    handle(
      res,
      () =>
        savePost(getDatabase(), {
          id: String(req.params.id),
          message: req.body?.message,
          link: req.body?.link,
          actorUserId: actorId(req),
          at: now(),
        }),
      'Failed to save post',
    ),
);

router.delete(
  '/social-posts/:id',
  facebook,
  requirePermission('marketing.social.manage'),
  (req: Request, res: Response) =>
    handle(
      res,
      () => {
        deletePost(getDatabase(), String(req.params.id), actorId(req), now());
        return { ok: true };
      },
      'Failed to delete post',
    ),
);

router.post(
  '/social-posts/:id/schedule',
  facebook,
  requirePermission('marketing.social.publish'),
  (req: Request, res: Response) =>
    handle(
      res,
      () =>
        schedulePost(getDatabase(), {
          id: String(req.params.id),
          scheduledAt: req.body?.scheduled_at,
          confirm: req.body?.confirm,
          actorUserId: actorId(req),
          at: now(),
        }),
      'Failed to schedule post',
    ),
);

router.post(
  '/social-posts/:id/unschedule',
  facebook,
  requirePermission('marketing.social.publish'),
  (req: Request, res: Response) =>
    handle(
      res,
      () => unschedulePost(getDatabase(), String(req.params.id), actorId(req), now()),
      'Failed to unschedule post',
    ),
);

router.post(
  '/social-posts/:id/publish',
  facebook,
  requirePermission('marketing.social.publish'),
  async (req: Request, res: Response) => {
    try {
      res.json(
        await publishPost(getDatabase(), {
          id: String(req.params.id),
          confirm: req.body?.confirm,
          actorUserId: actorId(req),
          at: now(),
        }),
      );
    } catch (error: unknown) {
      if (error instanceof MarketingError)
        return res.status(error.status).json({ error: error.message, code: error.code });
      res.locals.postHogError = error;
      console.error('[API] Failed to publish post:', error);
      res.status(500).json({ error: 'Failed to publish post' });
    }
  },
);

const calendar = requireMarketingModule('calendar', getDatabase);

router.get('/calendar', calendar, requirePermission('marketing.view'), (req, res) =>
  handle(
    res,
    () => {
      const db = getDatabase();
      const fallback = defaultRange(db);
      const from = typeof req.query.from === 'string' ? req.query.from : fallback.from;
      const to = typeof req.query.to === 'string' ? req.query.to : fallback.to;
      return { today: storeToday(db), from, to, ...calendarRange(db, from, to) };
    },
    'Failed to load the calendar',
  ),
);

router.get('/calendar/events', calendar, requirePermission('marketing.view'), (_req, res) =>
  handle(res, () => listEvents(getDatabase()), 'Failed to load calendar events'),
);

router.post('/calendar/events', calendar, requirePermission('marketing.manage'), (req, res) =>
  handle(
    res,
    () => saveEvent(getDatabase(), { body: req.body ?? {}, actorUserId: actorId(req), at: now() }),
    'Failed to save calendar event',
  ),
);

router.put(
  '/calendar/events/:id',
  calendar,
  requirePermission('marketing.manage'),
  (req: Request, res: Response) =>
    handle(
      res,
      () =>
        saveEvent(getDatabase(), {
          id: String(req.params.id),
          body: req.body ?? {},
          actorUserId: actorId(req),
          at: now(),
        }),
      'Failed to save calendar event',
    ),
);

router.delete(
  '/calendar/events/:id',
  calendar,
  requirePermission('marketing.manage'),
  (req: Request, res: Response) =>
    handle(
      res,
      () => {
        deleteEvent(getDatabase(), String(req.params.id), actorId(req), now());
        return { ok: true };
      },
      'Failed to delete calendar event',
    ),
);

router.put(
  '/calendar/lunar-dates',
  calendar,
  requirePermission('marketing.manage'),
  (req: Request, res: Response) =>
    handle(
      res,
      () =>
        setLunarDate(getDatabase(), {
          festivalKey: req.body?.festival_key,
          year: req.body?.year,
          date: req.body?.date ?? null,
          actorUserId: actorId(req),
          at: now(),
        }),
      'Failed to save the festival date',
    ),
);

const automation = requireMarketingModule('automation', getDatabase);

router.get('/automation-rules', automation, requirePermission('marketing.view'), (_req, res) =>
  handle(res, () => listRules(getDatabase()), 'Failed to load automations'),
);

router.post(
  '/automation-rules',
  automation,
  requirePermission('marketing.campaigns.manage'),
  (req: Request, res: Response) =>
    handle(
      res,
      () => saveRule(getDatabase(), { body: req.body ?? {}, actorUserId: actorId(req), at: now() }),
      'Failed to save automation',
    ),
);

router.put(
  '/automation-rules/:id',
  automation,
  requirePermission('marketing.campaigns.manage'),
  (req: Request, res: Response) =>
    handle(
      res,
      () =>
        saveRule(getDatabase(), {
          id: String(req.params.id),
          body: req.body ?? {},
          actorUserId: actorId(req),
          at: now(),
        }),
      'Failed to save automation',
    ),
);

router.delete(
  '/automation-rules/:id',
  automation,
  requirePermission('marketing.campaigns.manage'),
  (req: Request, res: Response) =>
    handle(
      res,
      () => {
        deleteRule(getDatabase(), String(req.params.id), actorId(req), now());
        return { ok: true };
      },
      'Failed to delete automation',
    ),
);

router.post(
  '/automation-rules/:id/enable',
  automation,
  requirePermission('marketing.campaigns.send'),
  (req: Request, res: Response) =>
    handle(
      res,
      () =>
        setRuleEnabled(getDatabase(), {
          id: String(req.params.id),
          enabled: req.body?.enabled,
          actorUserId: actorId(req),
          at: now(),
        }),
      'Failed to switch automation',
    ),
);

router.get(
  '/automation-rules/:id/preview',
  automation,
  requirePermission('marketing.campaigns.manage'),
  (req: Request, res: Response) =>
    handle(
      res,
      () => previewRule(getDatabase(), String(req.params.id), now(), new Date()),
      'Failed to preview automation',
    ),
);

router.get(
  '/automation-rules/:id/runs',
  automation,
  requirePermission('marketing.view'),
  (req: Request, res: Response) =>
    handle(res, () => listRuns(getDatabase(), String(req.params.id)), 'Failed to load runs'),
);

router.post(
  '/automation/run',
  automation,
  requirePermission('marketing.campaigns.send'),
  async (req: Request, res: Response) => {
    if (req.body?.confirm !== true)
      return res
        .status(400)
        .json({ error: 'Confirm the run first', code: 'confirmation_required' });
    try {
      res.json(
        await runAutomations(getDatabase(), {
          at: now(),
          nowDate: new Date(),
          actorUserId: actorId(req),
        }),
      );
    } catch (error: unknown) {
      if (error instanceof MarketingError)
        return res.status(error.status).json({ error: error.message, code: error.code });
      res.locals.postHogError = error;
      console.error('[API] Failed to run automations:', error);
      res.status(500).json({ error: 'Failed to run automations' });
    }
  },
);

const analytics = requireMarketingModule('analytics', getDatabase);

router.get('/analytics/members', analytics, requirePermission('marketing.view'), (req, res) =>
  handle(
    res,
    () => memberAnalytics(getDatabase(), req.query.from, req.query.to),
    'Failed to load member analytics',
  ),
);

router.get('/analytics/attribution', analytics, requirePermission('marketing.view'), (req, res) =>
  handle(
    res,
    () =>
      attribution(
        getDatabase(),
        req.query.from,
        req.query.to,
        req.query.window === undefined ? undefined : req.query.window,
      ),
    'Failed to load campaign results',
  ),
);

export { router as marketingRoutes };
