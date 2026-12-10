/**
 * Marketing automation: birthday, win-back, tier promotion, points expiry, and festival triggers
 * claim one run per rule, customer, and period, so a second sweep sends nothing. Consent, phone,
 * and the frequency cap shared with campaigns hold; quiet hours defer; live mode sends nothing;
 * dry run calls no provider and mock mode uses only the in-process mock.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/marketing-automation.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-marketing-automation-'));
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
const { runAutomations, previewRule } = require('../main/services/marketing/automation');
const { recentlyMessaged } = require('../main/services/marketing/campaigns');
const { mockSmsOutbox, clearMockSmsOutbox } = require('../main/services/marketing/providers/sms');

const AT = '2027-03-10 03:00:00';
const NOW = new Date('2027-03-10T03:00:00Z');

function grantSms(db: any, customerId: string) {
  db.prepare(
    `INSERT INTO customer_consents (customer_id, purpose, status, source, created_at)
     VALUES (?, 'marketing_sms', 'granted', 'staff', ?)`,
  ).run(customerId, now());
}

function member(
  db: any,
  id: string,
  phone: string | null,
  birthday: string | null,
  consent = true,
) {
  seedCustomer(db, id, id, phone ?? undefined);
  if (birthday) db.prepare('UPDATE customers SET birthday = ? WHERE id = ?').run(birthday, id);
  if (consent) grantSms(db, id);
}

function seedPaidBill(db: any, id: number, customerId: string, paidAt: string) {
  db.prepare(
    `INSERT INTO orders (id, order_number, customer_id, status, total, created_at, updated_at)
     VALUES (?, ?, ?, 'completed', 100, ?, ?)`,
  ).run(id, `O-${id}`, customerId, paidAt, paidAt);
  db.prepare(
    `INSERT INTO bills (id, bill_number, order_id, customer_id, subtotal, total, payment_status, paid_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, 100, 100, 'paid', ?, ?, ?)`,
  ).run(id, `B-${id}`, id, customerId, paidAt, paidAt, paidAt);
}

function setting(db: any, key: string, value: string) {
  db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(key, value);
}

const runFor = (db: any, customerId: string) =>
  db
    .prepare('SELECT * FROM marketing_automation_runs WHERE customer_id = ? ORDER BY id')
    .all(customerId);

async function main() {
  console.log('Marketing automation');
  console.log('='.repeat(60));

  for (const file of ['automation.ts']) {
    const source = fs.readFileSync(
      path.join(__dirname, '..', 'main', 'services', 'marketing', file),
      'utf8',
    );
    assertOrThrow(
      !/\bfetch\(|require\(['"]https?['"]\)|from ['"](node:)?https?['"]|axios/.test(source),
      `${file} makes no network call`,
    );
  }

  const db = initTestDb();
  const { authHeader: owner } = seedOwnerUser(db);
  const { authHeader: manager } = seedManagerUser(db);
  setting(db, 'timezone', 'Asia/Bangkok');
  setting(db, 'marketing_quiet_hours_start', '00:00');
  setting(db, 'marketing_quiet_hours_end', '00:00');
  setting(db, 'marketing_frequency_cap_days', '0');

  member(db, 'c-bday', '+66810000001', '1990-03-12');
  member(db, 'c-bday-far', '+66810000002', '1990-04-20');
  member(db, 'c-leap', '+66810000003', '2000-02-29');
  member(db, 'c-nophone', null, '1991-03-11');
  member(db, 'c-noconsent', '+66810000004', '1992-03-11', false);
  member(db, 'c-lapsed', '+66810000005', null);
  member(db, 'c-ancient', '+66810000006', null);
  member(db, 'c-recent', '+66810000007', null);
  member(db, 'c-promoted', '+66810000008', null);
  member(db, 'c-points', '+66810000009', null);
  member(db, 'c-spent', '+66810000010', null);
  seedPaidBill(db, 1, 'c-lapsed', '2027-02-01 05:00:00');
  seedPaidBill(db, 2, 'c-ancient', '2026-06-01 05:00:00');
  seedPaidBill(db, 3, 'c-recent', '2027-03-05 05:00:00');
  db.prepare(
    "INSERT OR REPLACE INTO member_tiers (code, name, min_qualifying_cents, multiplier, sort_order) VALUES ('gold', 'Gold', 100000, 1.5, 1)",
  ).run();
  db.prepare("UPDATE customers SET tier_code = 'gold' WHERE id = 'c-promoted'").run();
  db.prepare(
    `INSERT INTO member_tier_audit (customer_id, from_tier, to_tier, reason, created_at)
     VALUES ('c-promoted', NULL, 'gold', 'promoted', '2027-03-09 10:00:00')`,
  ).run();
  const ledger = db.prepare(
    `INSERT INTO points_ledger (customer_id, bill_id, kind, points, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, '2026-03-20 00:00:00')`,
  );
  ledger.run('c-points', 11, 'earn', 100, '2027-03-20 00:00:00');
  ledger.run('c-points', null, 'redeem', -30, null);
  ledger.run('c-spent', 12, 'earn', 50, '2027-03-20 00:00:00');
  ledger.run('c-spent', null, 'redeem', -50, null);
  db.prepare(
    `INSERT INTO marketing_calendar_events
       (id, festival_key, name_th, name_en, rule, date, duration_days, category, source, active, created_at, updated_at)
     VALUES ('fest-1', NULL, 'งานร้าน', 'Shop fair', 'dated', '2027-03-12', 1, 'custom', 'owner', 1, ?, ?)`,
  ).run(now(), now());

  const app = createApp({ '/api/marketing': marketingRoutes });
  const { baseUrl, server } = await startServer(app);
  const call = (urlPath: string, headers: Record<string, string>, method = 'GET', body?: unknown) =>
    api(baseUrl, `/api/marketing${urlPath}`, { method, headers, body });
  try {
    let res = await call('/automation-rules', owner);
    assertEqualOrThrow(res.status, 404, 'automation is absent while flags are off');
    await call('/flags', owner, 'PUT', { center: true, automation: true });
    res = await call('/automation-rules', owner);
    assertEqualOrThrow(res.status, 404, 'automation needs membership and campaigns');
    await call('/flags', owner, 'PUT', { membership: true, campaigns: true });
    res = await call('/automation-rules', manager);
    assertEqualOrThrow(res.status, 200, 'automation opens with all its flags on');

    const save = async (body: Record<string, unknown>) => {
      const saved = await call('/automation-rules', manager, 'POST', body);
      assertEqualOrThrow(saved.status, 200, `manager saves ${body.trigger}`);
      return saved.data;
    };
    res = await call('/automation-rules', manager, 'POST', { name: 'x', trigger: 'nope' });
    assertEqualOrThrow(res.data.code, 'trigger_invalid', 'an unknown trigger is refused');
    res = await call('/automation-rules', manager, 'POST', {
      name: 'Fest',
      trigger: 'festival',
      calendar_event_id: 'missing',
    });
    assertEqualOrThrow(res.data.code, 'festival_invalid', 'a festival rule needs a festival');

    const empty = await save({ name: 'Empty', trigger: 'birthday' });
    assertEqualOrThrow(empty.enabled, 0, 'a new rule starts switched off');
    res = await call(`/automation-rules/${empty.id}/enable`, owner, 'POST', { enabled: true });
    assertEqualOrThrow(res.data.code, 'message_required', 'a rule without a message stays off');

    const birthday = await save({
      name: 'Birthday',
      trigger: 'birthday',
      days: 3,
      message: 'HBD {first_name}',
    });
    res = await call(`/automation-rules/${birthday.id}/enable`, manager, 'POST', { enabled: true });
    assertEqualOrThrow(res.status, 403, 'a manager cannot switch an automation on');
    res = await call(`/automation-rules/${birthday.id}/enable`, owner, 'POST', { enabled: true });
    assertEqualOrThrow(res.data.enabled, 1, 'the owner switches it on');

    // 29 February birthdays fall on 28 February in other years.
    let summary = await runAutomations(db, {
      at: '2027-02-26 03:00:00',
      nowDate: new Date('2027-02-26T03:00:00Z'),
    });
    assertEqualOrThrow(summary.dryRun, 1, 'one birthday is due on 26 February');
    assertEqualOrThrow(
      runFor(db, 'c-leap')[0]?.period_key,
      '2027',
      'the leap-day member is greeted',
    );

    const others = [
      await save({ name: 'Win back', trigger: 'winback', days: 30, message: 'Miss you {name}' }),
      await save({ name: 'Tier', trigger: 'tier_promoted', message: 'Now {tier}' }),
      await save({ name: 'Expiry', trigger: 'points_expiry', days: 14, message: '{points} pts' }),
    ];
    res = await call('/segments', manager, 'POST', { name: 'Gold', rules: { tiers: ['gold'] } });
    others.push(
      await save({
        name: 'Fair',
        trigger: 'festival',
        days: 3,
        calendar_event_id: 'fest-1',
        segment_id: res.data.id,
        message: 'Fair soon',
      }),
    );
    for (const rule of others)
      await call(`/automation-rules/${rule.id}/enable`, owner, 'POST', { enabled: true });

    const preview = previewRule(db, birthday.id, AT, NOW);
    assertEqualOrThrow(preview.eligible, 1, 'preview counts one eligible birthday');
    assertEqualOrThrow(preview.skipped.no_phone, 1, 'preview reports a missing phone');
    assertEqualOrThrow(preview.skipped.no_consent, 1, 'preview reports missing consent');
    assertEqualOrThrow(preview.alreadyHandled, 0, 'nothing ran for these yet');

    clearMockSmsOutbox();
    summary = await runAutomations(db, { at: AT, nowDate: NOW });
    assertEqualOrThrow(summary.status, 'done', 'the run completes');
    assertEqualOrThrow(mockSmsOutbox().length, 0, 'dry run hands nothing to a provider');
    assertEqualOrThrow(runFor(db, 'c-bday')[0]?.body, 'HBD c-bday', 'birthday message renders');
    assertEqualOrThrow(runFor(db, 'c-bday')[0]?.status, 'dry_run', 'birthday is a dry run');
    assertEqualOrThrow(runFor(db, 'c-bday-far').length, 0, 'a later birthday waits');
    assertEqualOrThrow(runFor(db, 'c-nophone')[0]?.skip_reason, 'no_phone', 'no phone is skipped');
    assertEqualOrThrow(
      runFor(db, 'c-noconsent')[0]?.skip_reason,
      'no_consent',
      'no consent is skipped',
    );
    assertEqualOrThrow(
      runFor(db, 'c-lapsed')[0]?.period_key,
      '2027-02-01',
      'win-back is keyed by last visit',
    );
    assertEqualOrThrow(
      runFor(db, 'c-ancient').length,
      0,
      'a visit outside the window is left alone',
    );
    assertEqualOrThrow(runFor(db, 'c-recent').length, 0, 'a recent visitor is not won back');
    const promoted = runFor(db, 'c-promoted');
    assertOrThrow(
      promoted.some((r: any) => r.body === 'Now Gold' && r.period_key.startsWith('tier:')),
      'a promotion names the new tier',
    );
    assertOrThrow(
      promoted.some((r: any) => r.body === 'Fair soon' && r.period_key === '2027-03-12'),
      'the festival reaches its segment',
    );
    assertEqualOrThrow(
      runFor(db, 'c-points')[0]?.period_key,
      '2027-03-20',
      'expiry is keyed by date',
    );
    assertEqualOrThrow(runFor(db, 'c-points')[0]?.body, '70 pts', 'points render the balance');
    assertEqualOrThrow(runFor(db, 'c-spent').length, 0, 'spent points do not trigger expiry');
    assertOrThrow(
      !runFor(db, 'c-bday').some((r: any) => r.body === 'Fair soon'),
      'the festival skips members outside its segment',
    );

    const before = db.prepare('SELECT COUNT(*) AS n FROM marketing_automation_runs').get().n;
    summary = await runAutomations(db, { at: AT, nowDate: NOW });
    assertEqualOrThrow(
      summary.dryRun + summary.skipped + summary.sent,
      0,
      'a second run claims nothing',
    );
    assertEqualOrThrow(
      db.prepare('SELECT COUNT(*) AS n FROM marketing_automation_runs').get().n,
      before,
      'no run row is added',
    );
    assertEqualOrThrow(
      previewRule(db, birthday.id, AT, NOW).alreadyHandled,
      3,
      'preview sees handled runs',
    );

    // Mock mode sends through the mock only, and the cap spans campaigns and automation.
    setting(db, 'marketing_send_mode', 'mock');
    member(db, 'c-mock', '+66810000011', '1993-03-11');
    summary = await runAutomations(db, { at: AT, nowDate: NOW });
    assertEqualOrThrow(summary.sent, 1, 'mock mode sends one message');
    assertOrThrow(
      mockSmsOutbox().some((m: any) => m.to === '+66810000011' && m.body === 'HBD c-mock'),
      'the mock outbox holds it',
    );
    assertEqualOrThrow(runFor(db, 'c-mock')[0]?.provider, 'mock', 'the provider is recorded');
    assertOrThrow(
      recentlyMessaged(db, 'c-mock', '2027-03-01 00:00:00', 'any'),
      'campaigns see automation sends for the cap',
    );

    setting(db, 'marketing_frequency_cap_days', '7');
    member(db, 'c-capped', '+66810000012', '1994-03-11');
    db.prepare(
      `INSERT INTO marketing_campaigns (id, name, segment_id, message, status, created_at, updated_at)
       VALUES ('camp-1', 'Sent', NULL, 'Hi', 'sent', ?, ?)`,
    ).run(AT, AT);
    db.prepare(
      `INSERT INTO marketing_campaign_recipients (campaign_id, customer_id, phone, body, status, created_at)
       VALUES ('camp-1', 'c-capped', '+66810000012', 'Hi', 'sent', '2027-03-08 00:00:00')`,
    ).run();
    await runAutomations(db, { at: AT, nowDate: NOW });
    assertEqualOrThrow(
      runFor(db, 'c-capped')[0]?.skip_reason,
      'frequency_cap',
      'a recent campaign SMS caps automation',
    );

    // Quiet hours defer, live mode sends nothing, and an interrupted send is not retried.
    setting(db, 'marketing_quiet_hours_start', '00:00');
    setting(db, 'marketing_quiet_hours_end', '23:59');
    member(db, 'c-quiet', '+66810000013', '1995-03-11');
    summary = await runAutomations(db, { at: AT, nowDate: NOW });
    assertEqualOrThrow(summary.status, 'quiet_hours', 'quiet hours defer the run');
    assertEqualOrThrow(runFor(db, 'c-quiet').length, 0, 'nothing is claimed in quiet hours');
    setting(db, 'marketing_quiet_hours_end', '00:00');
    setting(db, 'marketing_send_mode', 'live');
    summary = await runAutomations(db, { at: AT, nowDate: NOW });
    assertEqualOrThrow(summary.status, 'live_unavailable', 'live mode sends nothing');
    assertEqualOrThrow(runFor(db, 'c-quiet').length, 0, 'nothing is claimed in live mode');
    setting(db, 'marketing_send_mode', 'dry_run');
    db.prepare(
      `INSERT INTO marketing_automation_runs
         (rule_id, customer_id, period_key, status, created_at, updated_at)
       VALUES (?, 'c-bday-far', 'stuck', 'pending', '2027-03-10 02:00:00', '2027-03-10 02:00:00')`,
    ).run(birthday.id);
    await runAutomations(db, { at: AT, nowDate: NOW });
    const stuck = db
      .prepare("SELECT status, error FROM marketing_automation_runs WHERE period_key = 'stuck'")
      .get();
    assertEqualOrThrow(stuck.error, 'interrupted', 'an interrupted send is marked failed');

    res = await call(`/automation-rules/${birthday.id}`, manager, 'DELETE');
    assertEqualOrThrow(res.data.code, 'automation_has_runs', 'a rule with history is kept');
    res = await call(`/automation-rules/${empty.id}`, manager, 'DELETE');
    assertEqualOrThrow(res.data.ok, true, 'a rule that never ran can be deleted');
    res = await call(`/automation-rules/${birthday.id}/runs`, manager);
    assertOrThrow(res.data.length >= 4, 'runs are listed');
    res = await call(`/automation-rules/${birthday.id}/preview`, manager);
    assertEqualOrThrow(res.status, 200, 'preview answers over the API');

    res = await call('/automation/run', owner, 'POST', {});
    assertEqualOrThrow(res.data.code, 'confirmation_required', 'a manual run needs confirmation');
    res = await call('/automation/run', manager, 'POST', { confirm: true });
    assertEqualOrThrow(res.status, 403, 'a manager cannot run automations by default');
    res = await call('/automation/run', owner, 'POST', { confirm: true });
    assertEqualOrThrow(res.status, 200, 'the owner runs automations now');

    const actions = db
      .prepare('SELECT action FROM marketing_audit_log')
      .all()
      .map((row: any) => row.action);
    for (const action of [
      'automation.save',
      'automation.enable',
      'automation.delete',
      'automation.run',
    ])
      assertOrThrow(actions.includes(action), `audit records ${action}`);
  } finally {
    server.close();
  }
  closeDatabase();
  console.log('\nAll marketing automation checks passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
