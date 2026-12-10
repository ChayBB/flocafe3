/**
 * Marketing campaigns: drafts target a saved segment, only members with SMS consent and a phone
 * receive a message, the frequency cap and quiet hours hold, dry run calls no provider, mock mode
 * uses only the in-process mock, live mode is refused, and a campaign sends once.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/marketing-campaigns.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-marketing-campaigns-'));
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
  seedCustomer,
  api,
  assertOrThrow,
  assertEqualOrThrow,
  closeDatabase,
  now,
} = require('./helpers/test-setup');
const { marketingRoutes } = require('../main/routes/marketing');
const { mockSmsOutbox, clearMockSmsOutbox } = require('../main/services/marketing/providers/sms');
const { renderCampaignMessage, smsSegments } = require('../shared/marketing');
const { storeTimezone } = require('../main/services/attendance');

function localHhMm(db: any, offsetMinutes: number): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: storeTimezone(db),
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(new Date(Date.now() + offsetMinutes * 60_000));
}

function grantSms(db: any, customerId: string, status = 'granted') {
  db.prepare(
    `INSERT INTO customer_consents (customer_id, purpose, status, source, created_at)
     VALUES (?, 'marketing_sms', ?, 'staff', ?)`,
  ).run(customerId, status, now());
}

async function main() {
  console.log('Marketing campaigns');
  console.log('='.repeat(60));

  assertEqualOrThrow(
    renderCampaignMessage('Hi {first_name} from {store_name} {unknown}', {
      first_name: 'Nok',
      store_name: 'Flo',
    }),
    'Hi Nok from Flo {unknown}',
    'placeholders render and unknown tokens stay',
  );
  assertEqualOrThrow(smsSegments('Hello').parts, 1, 'short GSM text is one part');
  assertEqualOrThrow(smsSegments('ก'.repeat(70)).parts, 1, '70 Thai characters fit one part');
  assertEqualOrThrow(smsSegments('ก'.repeat(71)).parts, 2, '71 Thai characters need two parts');
  assertEqualOrThrow(smsSegments('ก').encoding, 'ucs2', 'Thai uses UCS-2');

  const db = initTestDb();
  const { authHeader: owner } = seedOwnerUser(db);
  const { authHeader: manager } = seedManagerUser(db);
  seedCustomer(db, 'c-ok', 'Nok Somsri', '+66811111111');
  seedCustomer(db, 'c-ok2', 'Ploy', '+66822222222');
  seedCustomer(db, 'c-noconsent', 'Arun', '+66833333333');
  seedCustomer(db, 'c-withdrawn', 'Mali', '+66844444444');
  seedCustomer(db, 'c-nophone', 'Dao');
  db.prepare("UPDATE customers SET first_name = 'Nok' WHERE id = 'c-ok'").run();
  grantSms(db, 'c-ok');
  grantSms(db, 'c-ok2');
  grantSms(db, 'c-nophone');
  grantSms(db, 'c-withdrawn');
  grantSms(db, 'c-withdrawn', 'withdrawn');
  db.prepare("UPDATE settings SET value = 'Flo Cafe' WHERE key = 'business_name'").run();
  db.prepare(
    "INSERT OR REPLACE INTO settings (key, value) VALUES ('marketing_quiet_hours_start', '00:00'), ('marketing_quiet_hours_end', '00:00')",
  ).run();

  const app = createApp({ '/api/marketing': marketingRoutes });
  const { baseUrl, server } = await startServer(app);
  const call = (urlPath: string, headers: Record<string, string>, method = 'GET', body?: unknown) =>
    api(baseUrl, `/api/marketing${urlPath}`, { method, headers, body });
  try {
    let res = await call('/campaigns', owner);
    assertEqualOrThrow(res.status, 404, 'campaigns are absent while flags are off');
    await call('/flags', owner, 'PUT', { center: true, campaigns: true });
    res = await call('/campaigns', owner);
    assertEqualOrThrow(res.status, 404, 'campaigns need membership switched on too');
    await call('/flags', owner, 'PUT', { membership: true });
    res = await call('/campaigns', owner);
    assertEqualOrThrow(res.status, 200, 'campaigns open with center, membership and campaigns on');

    res = await call('/campaign-settings', owner);
    assertEqualOrThrow(res.data.sendMode, 'dry_run', 'send mode starts as dry run');
    res = await call('/campaign-settings', owner, 'PUT', { sendMode: 'live' });
    assertEqualOrThrow(res.data.code, 'live_unavailable', 'live mode cannot be chosen');
    res = await call('/campaign-settings', manager, 'PUT', { sendMode: 'mock' });
    assertEqualOrThrow(res.status, 403, 'a manager cannot change the send mode');
    res = await call('/campaign-settings', owner, 'PUT', { quietHoursStart: '25:00' });
    assertEqualOrThrow(res.data.code, 'time_invalid', 'invalid quiet hour is refused');

    res = await call('/segments', owner, 'POST', { name: 'Everyone', rules: {} });
    const segmentId = res.data.id;

    res = await call('/campaigns', manager, 'POST', {
      name: 'Rainy day',
      segment_id: segmentId,
      message: 'สวัสดี {first_name} ที่ {store_name}',
    });
    assertEqualOrThrow(res.status, 200, 'manager creates a draft');
    const campaignId = res.data.id;
    assertEqualOrThrow(res.data.status, 'draft', 'new campaign is a draft');
    res = await call('/campaigns', manager, 'POST', { name: 'Long', message: 'x'.repeat(481) });
    assertEqualOrThrow(res.data.code, 'message_too_long', 'message length is capped');

    res = await call(`/campaigns/${campaignId}/preview`, manager, 'POST');
    assertEqualOrThrow(res.data.matched, 5, 'preview matches every active member');
    assertEqualOrThrow(res.data.eligible, 2, 'only consented members with a phone are eligible');
    assertEqualOrThrow(res.data.skipped.no_consent, 2, 'missing and withdrawn consent are skipped');
    assertEqualOrThrow(res.data.skipped.no_phone, 1, 'member without phone is skipped');
    assertOrThrow(
      res.data.samples.some((s: any) => s.body === 'สวัสดี Nok ที่ Flo Cafe'),
      'preview renders the message per member',
    );
    assertEqualOrThrow(res.data.sms.encoding, 'ucs2', 'Thai message counts as UCS-2');

    res = await call(`/campaigns/${campaignId}/send`, manager, 'POST', { confirm: true });
    assertEqualOrThrow(res.status, 403, 'a manager cannot send by default');
    res = await call(`/campaigns/${campaignId}/send`, owner, 'POST', {});
    assertEqualOrThrow(res.data.code, 'confirmation_required', 'send needs confirmation');

    // Dry run records recipients and calls no provider.
    clearMockSmsOutbox();
    res = await call(`/campaigns/${campaignId}/send`, owner, 'POST', { confirm: true });
    assertEqualOrThrow(res.status, 200, 'owner sends in dry run');
    assertEqualOrThrow(res.data.status, 'sent', 'campaign is finished');
    assertEqualOrThrow(res.data.send_mode, 'dry_run', 'send mode is recorded');
    assertEqualOrThrow(res.data.sent_count, 2, 'two dry-run messages recorded');
    assertEqualOrThrow(res.data.skipped_count, 3, 'three members skipped');
    assertEqualOrThrow(mockSmsOutbox().length, 0, 'dry run hands nothing to a provider');
    res = await call(`/campaigns/${campaignId}/send`, owner, 'POST', { confirm: true });
    assertEqualOrThrow(res.data.code, 'campaign_not_draft', 'a campaign sends once');
    res = await call(`/campaigns/${campaignId}`, manager, 'PUT', { name: 'x', message: 'y' });
    assertEqualOrThrow(res.data.code, 'campaign_not_draft', 'a sent campaign cannot be edited');
    res = await call(`/campaigns/${campaignId}/recipients`, manager);
    assertEqualOrThrow(res.data.length, 5, 'every planned recipient has a row');
    assertEqualOrThrow(
      res.data.filter((r: any) => r.status === 'dry_run').length,
      2,
      'eligible rows are marked dry_run',
    );

    // Mock mode uses only the in-process mock, and the frequency cap then holds.
    await call('/campaign-settings', owner, 'PUT', { sendMode: 'mock', frequencyCapDays: 7 });
    res = await call('/campaigns', manager, 'POST', {
      name: 'Mock one',
      segment_id: segmentId,
      message: 'Hi {name}',
    });
    const mockId = res.data.id;
    res = await call(`/campaigns/${mockId}/send`, owner, 'POST', { confirm: true });
    assertEqualOrThrow(res.data.provider, 'mock', 'mock provider is recorded');
    assertEqualOrThrow(res.data.sent_count, 2, 'mock sends to two members');
    assertEqualOrThrow(mockSmsOutbox().length, 2, 'mock outbox holds both messages');
    assertOrThrow(
      mockSmsOutbox().some((m: any) => m.to === '+66811111111' && m.body === 'Hi Nok Somsri'),
      'mock message has the rendered body and phone',
    );

    res = await call('/campaigns', manager, 'POST', {
      name: 'Mock two',
      segment_id: segmentId,
      message: 'Again',
    });
    const capId = res.data.id;
    res = await call(`/campaigns/${capId}/preview`, manager, 'POST');
    assertEqualOrThrow(res.data.skipped.frequency_cap, 2, 'recently messaged members are capped');
    assertEqualOrThrow(res.data.eligible, 0, 'nobody is eligible inside the cap');

    // Quiet hours block sending.
    await call('/campaign-settings', owner, 'PUT', {
      quietHoursStart: localHhMm(db, -60),
      quietHoursEnd: localHhMm(db, 60),
    });
    res = await call(`/campaigns/${capId}/send`, owner, 'POST', { confirm: true });
    assertEqualOrThrow(res.data.code, 'quiet_hours', 'sending is refused in quiet hours');
    assertEqualOrThrow(
      db.prepare('SELECT status FROM marketing_campaigns WHERE id = ?').get(capId).status,
      'draft',
      'a refused send leaves the draft untouched',
    );

    // Live mode, even if stored directly, never sends.
    db.prepare("UPDATE settings SET value = 'live' WHERE key = 'marketing_send_mode'").run();
    res = await call(`/campaigns/${capId}/send`, owner, 'POST', { confirm: true });
    assertEqualOrThrow(res.data.code, 'live_unavailable', 'stored live mode is refused at send');

    res = await call(`/campaigns/${capId}`, manager, 'DELETE');
    assertEqualOrThrow(res.data.ok, true, 'a draft can be deleted');
    res = await call(`/campaigns/${mockId}`, manager, 'DELETE');
    assertEqualOrThrow(res.data.code, 'campaign_not_draft', 'a sent campaign cannot be deleted');

    const actions = db
      .prepare('SELECT action FROM marketing_audit_log')
      .all()
      .map((row: any) => row.action);
    for (const action of [
      'campaign.save',
      'campaign.send',
      'campaign.delete',
      'campaign_settings.update',
    ])
      assertOrThrow(actions.includes(action), `audit records ${action}`);
  } finally {
    server.close();
  }
  closeDatabase();
  console.log('\nAll marketing campaign checks passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
