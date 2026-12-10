import type Database from 'better-sqlite3';
import { randomUUID } from 'crypto';
import { SOCIAL_POST_MAX, type SocialPostStatus } from '../../../shared/marketing';
import { MarketingError } from './errors';
import { marketingModuleEnabled, readCampaignSettings, writeMarketingAudit } from './flags';
import { mockFacebookProvider, type SocialProvider } from './providers/facebook';

export interface SocialPostRow {
  id: string;
  channel: 'facebook';
  message: string;
  link: string | null;
  status: SocialPostStatus;
  scheduled_at: string | null;
  send_mode: string | null;
  provider: string | null;
  external_id: string | null;
  error: string | null;
  attempts: number;
  created_at: string;
  updated_at: string;
  published_at: string | null;
}

const LINK_MAX = 500;
const SCHEDULE_MAX_DAYS = 90;
const STALE_PUBLISHING_MINUTES = 10;
const EDITABLE: SocialPostStatus[] = ['draft', 'failed'];

function toCanonical(date: Date): string {
  return date.toISOString().replace('T', ' ').replace(/\..*$/, '');
}

function fromCanonical(at: string): Date {
  return new Date(`${at.replace(' ', 'T')}Z`);
}

export function getPost(db: Database.Database, id: string): SocialPostRow {
  const row = db.prepare('SELECT * FROM marketing_social_posts WHERE id = ?').get(id) as
    | SocialPostRow
    | undefined;
  if (!row) throw new MarketingError('Post not found', 'post_not_found', 404);
  return row;
}

export function listPosts(db: Database.Database): SocialPostRow[] {
  return db
    .prepare('SELECT * FROM marketing_social_posts ORDER BY created_at DESC LIMIT 200')
    .all() as SocialPostRow[];
}

function validLink(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || value.length > LINK_MAX)
    throw new MarketingError('Enter a valid web link', 'link_invalid');
  try {
    const url = new URL(value.trim());
    if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('protocol');
    return url.href;
  } catch {
    throw new MarketingError('Enter a valid web link', 'link_invalid');
  }
}

export function savePost(
  db: Database.Database,
  params: { id?: string; message: unknown; link: unknown; actorUserId: string | null; at: string },
): SocialPostRow {
  const message = typeof params.message === 'string' ? params.message.trim() : '';
  if ([...message].length > SOCIAL_POST_MAX)
    throw new MarketingError('The post is too long', 'message_too_long');
  const link = validLink(params.link);
  let id = params.id;
  if (id) {
    const post = getPost(db, id);
    if (!EDITABLE.includes(post.status))
      throw new MarketingError('Only a draft or failed post can be edited', 'post_locked', 409);
    db.prepare(
      `UPDATE marketing_social_posts SET message = ?, link = ?, status = 'draft', error = NULL,
         updated_at = ? WHERE id = ?`,
    ).run(message, link, params.at, id);
  } else {
    id = randomUUID();
    db.prepare(
      `INSERT INTO marketing_social_posts (id, message, link, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(id, message, link, params.actorUserId, params.at, params.at);
  }
  writeMarketingAudit(db, {
    actorUserId: params.actorUserId,
    action: 'social.save',
    targetType: 'social_post',
    targetId: id,
    details: { length: [...message].length, link: link !== null },
    at: params.at,
  });
  return getPost(db, id);
}

export function deletePost(
  db: Database.Database,
  id: string,
  actorUserId: string | null,
  at: string,
): void {
  const post = getPost(db, id);
  if (post.status === 'published' || post.status === 'publishing')
    throw new MarketingError('A published post cannot be deleted here', 'post_locked', 409);
  db.prepare('DELETE FROM marketing_social_posts WHERE id = ?').run(id);
  writeMarketingAudit(db, {
    actorUserId,
    action: 'social.delete',
    targetType: 'social_post',
    targetId: id,
    details: { status: post.status },
    at,
  });
}

export function schedulePost(
  db: Database.Database,
  params: {
    id: string;
    scheduledAt: unknown;
    confirm: unknown;
    actorUserId: string | null;
    at: string;
  },
): SocialPostRow {
  if (params.confirm !== true)
    throw new MarketingError('Confirm the schedule first', 'confirmation_required');
  const post = getPost(db, params.id);
  if (!EDITABLE.includes(post.status))
    throw new MarketingError('Only a draft or failed post can be scheduled', 'post_locked', 409);
  if (!post.message) throw new MarketingError('Write the post first', 'message_required');
  const when = typeof params.scheduledAt === 'string' ? new Date(params.scheduledAt) : null;
  const now = fromCanonical(params.at);
  if (
    !when ||
    Number.isNaN(when.getTime()) ||
    when.getTime() <= now.getTime() ||
    when.getTime() > now.getTime() + SCHEDULE_MAX_DAYS * 86_400_000
  )
    throw new MarketingError('Pick a time in the next 90 days', 'schedule_invalid');
  const scheduledAt = toCanonical(when);
  db.prepare(
    `UPDATE marketing_social_posts SET status = 'scheduled', scheduled_at = ?, error = NULL,
       updated_at = ? WHERE id = ?`,
  ).run(scheduledAt, params.at, params.id);
  writeMarketingAudit(db, {
    actorUserId: params.actorUserId,
    action: 'social.schedule',
    targetType: 'social_post',
    targetId: params.id,
    details: { scheduledAt },
    at: params.at,
  });
  return getPost(db, params.id);
}

export function unschedulePost(
  db: Database.Database,
  id: string,
  actorUserId: string | null,
  at: string,
): SocialPostRow {
  const post = getPost(db, id);
  if (post.status !== 'scheduled')
    throw new MarketingError('The post is not scheduled', 'post_not_scheduled', 409);
  db.prepare(
    `UPDATE marketing_social_posts SET status = 'draft', scheduled_at = NULL, updated_at = ?
     WHERE id = ?`,
  ).run(at, id);
  writeMarketingAudit(db, {
    actorUserId,
    action: 'social.unschedule',
    targetType: 'social_post',
    targetId: id,
    details: {},
    at,
  });
  return getPost(db, id);
}

function finish(
  db: Database.Database,
  id: string,
  outcome: { ok: boolean; externalId?: string | null; error?: string | null },
  actorUserId: string | null,
  at: string,
): SocialPostRow {
  return db.transaction(() => {
    if (outcome.ok)
      db.prepare(
        `UPDATE marketing_social_posts SET status = 'published', external_id = ?, error = NULL,
           published_at = ?, updated_at = ? WHERE id = ?`,
      ).run(outcome.externalId ?? null, at, at, id);
    else
      db.prepare(
        `UPDATE marketing_social_posts SET status = 'failed', error = ?, updated_at = ?
         WHERE id = ?`,
      ).run((outcome.error ?? 'publish failed').slice(0, 200), at, id);
    writeMarketingAudit(db, {
      actorUserId,
      action: outcome.ok ? 'social.publish' : 'social.fail',
      targetType: 'social_post',
      targetId: id,
      details: outcome.ok ? { externalId: outcome.externalId ?? null } : { error: outcome.error },
      at,
    });
    return getPost(db, id);
  })();
}

/**
 * Publishes one post. `dry_run` records the post as published and calls nothing; `mock` hands it
 * to the in-process mock. `live` is refused: no Graph API publisher exists.
 */
async function publish(
  db: Database.Database,
  params: {
    id: string;
    from: SocialPostStatus[];
    actorUserId: string | null;
    at: string;
    provider?: SocialProvider;
  },
): Promise<SocialPostRow> {
  const mode = readCampaignSettings(db).sendMode;
  if (mode === 'live')
    throw new MarketingError('No live Facebook publisher is configured', 'live_unavailable', 409);
  const provider = mode === 'mock' ? (params.provider ?? mockFacebookProvider) : null;
  const post = db.transaction(() => {
    const current = getPost(db, params.id);
    if (!params.from.includes(current.status))
      throw new MarketingError('The post cannot be published now', 'post_locked', 409);
    if (!current.message) throw new MarketingError('Write the post first', 'message_required');
    db.prepare(
      `UPDATE marketing_social_posts SET status = 'publishing', send_mode = ?, provider = ?,
         published_by = ?, attempts = attempts + 1, updated_at = ? WHERE id = ?`,
    ).run(mode, provider?.id ?? null, params.actorUserId, params.at, params.id);
    return current;
  })();
  if (!provider) return finish(db, params.id, { ok: true }, params.actorUserId, params.at);
  let result;
  try {
    result = await provider.publish({ message: post.message, link: post.link });
  } catch (error) {
    result = { ok: false, error: error instanceof Error ? error.message : 'publish failed' };
  }
  return finish(db, params.id, result, params.actorUserId, params.at);
}

export async function publishPost(
  db: Database.Database,
  params: {
    id: string;
    confirm: unknown;
    actorUserId: string | null;
    at: string;
    provider?: SocialProvider;
  },
): Promise<SocialPostRow> {
  if (params.confirm !== true)
    throw new MarketingError('Confirm the post first', 'confirmation_required');
  return publish(db, { ...params, from: ['draft', 'scheduled', 'failed'] });
}

/**
 * Publishes scheduled posts that are due. A post left in `publishing` by a crash is marked failed
 * so it shows up for retry. In live mode due posts fail visibly instead of waiting silently.
 */
export async function publishDuePosts(
  db: Database.Database,
  at: string,
  provider?: SocialProvider,
): Promise<number> {
  const staleBefore = toCanonical(
    new Date(fromCanonical(at).getTime() - STALE_PUBLISHING_MINUTES * 60_000),
  );
  db.prepare(
    `UPDATE marketing_social_posts SET status = 'failed', error = 'interrupted', updated_at = ?
     WHERE status = 'publishing' AND updated_at < ?`,
  ).run(at, staleBefore);
  const due = db
    .prepare(
      `SELECT id FROM marketing_social_posts WHERE status = 'scheduled' AND scheduled_at <= ?
       ORDER BY scheduled_at LIMIT 20`,
    )
    .all(at) as { id: string }[];
  let published = 0;
  for (const { id } of due) {
    try {
      const post = await publish(db, { id, from: ['scheduled'], actorUserId: null, at, provider });
      if (post.status === 'published') published += 1;
    } catch (error) {
      if (error instanceof MarketingError && error.code === 'live_unavailable')
        finish(db, id, { ok: false, error: 'live_unavailable' }, null, at);
      else if (!(error instanceof MarketingError)) throw error;
    }
  }
  return published;
}

const SWEEP_INTERVAL_MS = 60_000;
let sweepHandle: ReturnType<typeof setInterval> | null = null;
let sweepRunning = false;

export function startSocialPublishSweep(
  getDb: () => Database.Database,
  nowFn: () => string,
  intervalMs = SWEEP_INTERVAL_MS,
): void {
  stopSocialPublishSweep();
  sweepHandle = setInterval(() => {
    if (sweepRunning) return;
    let db: Database.Database;
    try {
      db = getDb();
      if (!marketingModuleEnabled(db, 'facebook')) return;
    } catch {
      return;
    }
    sweepRunning = true;
    publishDuePosts(db, nowFn())
      .catch((error) => console.error('[Marketing] Scheduled post sweep failed:', error))
      .finally(() => {
        sweepRunning = false;
      });
  }, intervalMs);
  sweepHandle.unref?.();
}

export function stopSocialPublishSweep(): void {
  if (sweepHandle) {
    clearInterval(sweepHandle);
    sweepHandle = null;
  }
}
