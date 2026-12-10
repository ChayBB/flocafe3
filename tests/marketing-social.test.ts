/**
 * Marketing Facebook posts: drafts, schedule, publish, and retry. Dry run calls no publisher, mock
 * mode uses only the in-process mock, live mode is refused, the scheduled sweep publishes due posts
 * once, and the Facebook module makes no network call.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/marketing-social.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-marketing-social-'));
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron')
    return { app: { isPackaged: true, getPath: () => testDir, getVersion: () => 'test' } };
  return originalLoad.apply(this, arguments as any);
};

const {
  initTestDb,
  createApp,
  startServer,
  seedOwnerUser,
  seedManagerUser,
  api,
  assertOrThrow,
  assertEqualOrThrow,
  closeDatabase,
  now,
} = require('./helpers/test-setup');
const { marketingRoutes } = require('../main/routes/marketing');
const {
  mockFacebookOutbox,
  clearMockFacebookOutbox,
  failNextMockFacebookPublish,
} = require('../main/services/marketing/providers/facebook');
const { publishDuePosts } = require('../main/services/marketing/social');

function shift(at: string, minutes: number): string {
  return new Date(new Date(`${at.replace(' ', 'T')}Z`).getTime() + minutes * 60_000)
    .toISOString()
    .replace('T', ' ')
    .replace(/\..*$/, '');
}

async function main() {
  console.log('Marketing Facebook posts');
  console.log('='.repeat(60));

  for (const file of ['providers/facebook.ts', 'social.ts']) {
    const source = fs.readFileSync(
      path.join(__dirname, '..', 'main', 'services', 'marketing', file),
      'utf8',
    );
    assertOrThrow(
      !/\bfetch\(|require\(['"]https?['"]\)|from ['"](node:)?https?['"]|graph\.facebook\.com|axios/.test(
        source,
      ),
      `${file} makes no network call`,
    );
  }

  const db = initTestDb();
  const { authHeader: owner } = seedOwnerUser(db);
  const { authHeader: manager } = seedManagerUser(db);
  const app = createApp({ '/api/marketing': marketingRoutes });
  const { baseUrl, server } = await startServer(app);
  const call = (urlPath: string, headers: Record<string, string>, method = 'GET', body?: unknown) =>
    api(baseUrl, `/api/marketing${urlPath}`, { method, headers, body });
  try {
    let res = await call('/social-posts', owner);
    assertEqualOrThrow(res.status, 404, 'posts are absent while flags are off');
    await call('/flags', owner, 'PUT', { center: true, facebook: true });
    res = await call('/social-posts', owner);
    assertEqualOrThrow(
      res.status,
      200,
      'posts open with center and facebook on, without membership',
    );
    res = await call('/campaign-settings', owner);
    assertEqualOrThrow(res.data.sendMode, 'dry_run', 'send mode is readable for Facebook');
    res = await call('/campaigns', owner);
    assertEqualOrThrow(res.status, 404, 'campaigns stay closed');

    res = await call('/social-posts', manager, 'POST', { message: 'x'.repeat(2001) });
    assertEqualOrThrow(res.data.code, 'message_too_long', 'post length is capped');
    res = await call('/social-posts', manager, 'POST', {
      message: 'Hi',
      link: 'javascript:alert(1)',
    });
    assertEqualOrThrow(res.data.code, 'link_invalid', 'only web links are accepted');
    res = await call('/social-posts', manager, 'POST', {
      message: 'ฝนตก ลด 10% วันนี้',
      link: 'https://example.com/menu',
    });
    assertEqualOrThrow(res.status, 200, 'manager saves a draft');
    const draftId = res.data.id;
    assertEqualOrThrow(res.data.status, 'draft', 'new post is a draft');

    res = await call(`/social-posts/${draftId}/publish`, manager, 'POST', { confirm: true });
    assertEqualOrThrow(res.status, 403, 'a manager cannot publish by default');
    res = await call(`/social-posts/${draftId}/schedule`, manager, 'POST', {
      scheduled_at: new Date(Date.now() + 3_600_000).toISOString(),
      confirm: true,
    });
    assertEqualOrThrow(res.status, 403, 'a manager cannot schedule by default');
    res = await call(`/social-posts/${draftId}/publish`, owner, 'POST', {});
    assertEqualOrThrow(res.data.code, 'confirmation_required', 'publish needs confirmation');

    clearMockFacebookOutbox();
    res = await call(`/social-posts/${draftId}/publish`, owner, 'POST', { confirm: true });
    assertEqualOrThrow(res.data.status, 'published', 'dry run marks the post published');
    assertEqualOrThrow(res.data.send_mode, 'dry_run', 'send mode is recorded');
    assertEqualOrThrow(res.data.provider, null, 'dry run has no provider');
    assertEqualOrThrow(mockFacebookOutbox().length, 0, 'dry run hands nothing to a publisher');
    res = await call(`/social-posts/${draftId}/publish`, owner, 'POST', { confirm: true });
    assertEqualOrThrow(res.data.code, 'post_locked', 'a post publishes once');
    res = await call(`/social-posts/${draftId}`, manager, 'PUT', { message: 'edit' });
    assertEqualOrThrow(res.data.code, 'post_locked', 'a published post cannot be edited');
    res = await call(`/social-posts/${draftId}`, manager, 'DELETE');
    assertEqualOrThrow(res.data.code, 'post_locked', 'a published post cannot be deleted');

    // Mock mode: a failure is visible and can be retried.
    await call('/campaign-settings', owner, 'PUT', { sendMode: 'mock' });
    res = await call('/social-posts', manager, 'POST', { message: 'Mock post' });
    const mockId = res.data.id;
    failNextMockFacebookPublish('token expired');
    res = await call(`/social-posts/${mockId}/publish`, owner, 'POST', { confirm: true });
    assertEqualOrThrow(res.data.status, 'failed', 'a failed publish is shown as failed');
    assertEqualOrThrow(res.data.error, 'token expired', 'the failure reason is kept');
    res = await call(`/social-posts/${mockId}/publish`, owner, 'POST', { confirm: true });
    assertEqualOrThrow(res.data.status, 'published', 'retry publishes');
    assertEqualOrThrow(res.data.attempts, 2, 'attempts are counted');
    assertEqualOrThrow(res.data.provider, 'mock', 'mock provider is recorded');
    assertOrThrow(
      mockFacebookOutbox().some((p: any) => p.message === 'Mock post'),
      'mock outbox holds the post',
    );

    // Scheduling and the sweep.
    res = await call('/social-posts', manager, 'POST', { message: 'Later' });
    const laterId = res.data.id;
    res = await call(`/social-posts/${laterId}/schedule`, owner, 'POST', {
      scheduled_at: new Date(Date.now() - 60_000).toISOString(),
      confirm: true,
    });
    assertEqualOrThrow(res.data.code, 'schedule_invalid', 'a past time is refused');
    res = await call(`/social-posts/${laterId}/schedule`, owner, 'POST', {
      scheduled_at: new Date(Date.now() + 120 * 86_400_000).toISOString(),
      confirm: true,
    });
    assertEqualOrThrow(res.data.code, 'schedule_invalid', 'more than 90 days ahead is refused');
    res = await call(`/social-posts/${laterId}/schedule`, owner, 'POST', {
      scheduled_at: new Date(Date.now() + 30 * 60_000).toISOString(),
      confirm: true,
    });
    assertEqualOrThrow(res.data.status, 'scheduled', 'the post is scheduled');
    const scheduledAt = res.data.scheduled_at;
    assertOrThrow(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(scheduledAt), 'stored as UTC text');

    clearMockFacebookOutbox();
    assertEqualOrThrow(await publishDuePosts(db, now()), 0, 'nothing is due yet');
    assertEqualOrThrow(
      await publishDuePosts(db, shift(scheduledAt, 1)),
      1,
      'the due post is published',
    );
    assertEqualOrThrow(await publishDuePosts(db, shift(scheduledAt, 2)), 0, 'and only once');
    assertEqualOrThrow(mockFacebookOutbox().length, 1, 'the mock got one post');

    res = await call('/social-posts', manager, 'POST', { message: 'Unschedule me' });
    const unId = res.data.id;
    await call(`/social-posts/${unId}/schedule`, owner, 'POST', {
      scheduled_at: new Date(Date.now() + 3_600_000).toISOString(),
      confirm: true,
    });
    res = await call(`/social-posts/${unId}/unschedule`, owner, 'POST');
    assertEqualOrThrow(res.data.status, 'draft', 'unschedule returns to draft');
    res = await call(`/social-posts/${unId}`, manager, 'DELETE');
    assertEqualOrThrow(res.data.ok, true, 'a draft can be deleted');

    // A post stuck in publishing after a crash is surfaced as failed.
    db.prepare(
      `INSERT INTO marketing_social_posts (id, message, status, created_at, updated_at)
       VALUES ('stuck', 'Stuck', 'publishing', ?, ?)`,
    ).run(shift(now(), -30), shift(now(), -30));
    await publishDuePosts(db, now());
    assertEqualOrThrow(
      db.prepare("SELECT status, error FROM marketing_social_posts WHERE id = 'stuck'").get().error,
      'interrupted',
      'an interrupted publish is marked failed',
    );

    // Live mode, even if stored directly, never publishes.
    res = await call('/campaign-settings', owner, 'PUT', { sendMode: 'live' });
    assertEqualOrThrow(res.data.code, 'live_unavailable', 'live mode cannot be chosen');
    db.prepare("UPDATE settings SET value = 'live' WHERE key = 'marketing_send_mode'").run();
    res = await call('/social-posts', manager, 'POST', { message: 'Live attempt' });
    const liveId = res.data.id;
    res = await call(`/social-posts/${liveId}/publish`, owner, 'POST', { confirm: true });
    assertEqualOrThrow(res.data.code, 'live_unavailable', 'stored live mode is refused at publish');
    db.prepare(
      `UPDATE marketing_social_posts SET status = 'scheduled', scheduled_at = ? WHERE id = ?`,
    ).run(shift(now(), -1), liveId);
    await publishDuePosts(db, now());
    const live = db
      .prepare('SELECT status, error FROM marketing_social_posts WHERE id = ?')
      .get(liveId);
    assertEqualOrThrow(live.status, 'failed', 'a due post in live mode fails visibly');
    assertEqualOrThrow(live.error, 'live_unavailable', 'with the reason');

    const actions = db
      .prepare('SELECT action FROM marketing_audit_log')
      .all()
      .map((row: any) => row.action);
    for (const action of [
      'social.save',
      'social.publish',
      'social.fail',
      'social.schedule',
      'social.unschedule',
      'social.delete',
    ])
      assertOrThrow(actions.includes(action), `audit records ${action}`);
  } finally {
    server.close();
  }
  closeDatabase();
  console.log('\nAll marketing Facebook post checks passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
