# Marketing and Membership Center proposal

<!-- docs:policy-allow: phase-numbering, implementation-plan -->

This page is the delivery proposal for the Marketing and Membership Center. It describes work that
does not exist yet and is pending owner approval. Each phase starts only after the previous phase is
approved. Baseline: [Existing system](EXISTING_SYSTEM_AUDIT.md). Gaps:
[Gap analysis](GAP_ANALYSIS.md). Structure: [Architecture](ARCHITECTURE.md).

## Rules for every phase

- Every marketing surface sits behind a server-checked flag that defaults off. With the flag off,
  marketing routes return `404` and POS, QR, KDS, KOT, and payment paths run unchanged.
- Marketing code never runs inside the order, bill, payment, or KOT request path. Settlement keeps
  calling the existing loyalty and promotion hooks only.
- Migrations only add tables, columns, indexes, and settings. No existing data is rewritten.
- No API key, token, or password is committed. Provider secrets go through
  `writeProtectedSetting` and are added to `SENSITIVE_SETTING_KEYS`.
- Development and test runs never send real SMS or real Facebook posts. The send mode defaults to
  `dry_run`, and the mock provider is the only provider wired in tests.
- New strings go to `en.json` and `th.json` only.
- New test suites use the throwing `assert*OrThrow` helpers and are wired into `package.json`.
- E2E runs use ports 4101 to 4103.

## Flags

| Setting key | Default | Gates |
| --- | --- | --- |
| `marketing_center_enabled` | `0` | The Marketing navigation entry and every `/api/marketing` route (exists) |
| `marketing_membership_enabled` | `0` | Phase 1 member features (exists) |
| `marketing_send_mode` | `dry_run` | Campaign send mode: `dry_run` or `mock` (exists). `live` is refused until a provider is approved |
| `marketing_campaigns_enabled` | `0` | Phase 2 campaigns (exists) |
| `marketing_quiet_hours_start`, `marketing_quiet_hours_end` | `21:00`, `09:00` | Campaign quiet hours in the store timezone (exists) |
| `marketing_frequency_cap_days` | `7` | Days between campaign messages to one customer (exists) |
| `marketing_facebook_enabled` | `0` | Phase 3 Facebook posts (exists) |
| `marketing_automation_enabled` | `0` | Phase 5 sweep |
| `marketing_analytics_enabled` | `0` (no seeded row) | Phase 6 reports |

A module flag has effect only when `marketing_center_enabled` is `1`.

## Phase 1: Smart Membership

Built behind `marketing_center_enabled` and `marketing_membership_enabled`: member profile,
timeline, consent, points adjustment, tier set, loyalty mode switch, member export and anonymize,
and saved segments. Structure, permissions, and tables are in [Architecture](ARCHITECTURE.md); the
endpoints are in [API reference](../reference/api.md#marketing). Covered by
`npm run test:marketing-membership` and `npm run test:migration-v165-marketing-membership`.

Not in this phase: member identity on QR orders, promotion create and edit screens, and the
`channel: 'qr'` promotion context.

## Phase 2: Campaign engine with SMS adapter

Built behind `marketing_campaigns_enabled` (with the Phase 1 flags): SMS campaign drafts aimed at a
saved segment, placeholders, an SMS part counter, preview with skip reasons, consent, quiet-hour,
and frequency-cap filtering, `dry_run` and `mock` sending through the `SmsProvider` interface, and
per-recipient results. Migration v166 adds `marketing_campaigns` and
`marketing_campaign_recipients`. Covered by `npm run test:marketing-campaigns` and
`npm run test:migration-v166-marketing-campaigns`.

Not in this phase: a real SMS provider. It is added only with owner approval and credentials
supplied by the owner. SMS reply opt-out needs provider webhooks, which a desktop POS cannot receive
while offline; withdrawal is recorded by staff.

## Phase 3: Facebook through the Graph API

Built behind `marketing_facebook_enabled` (with `marketing_center_enabled`; membership is not
needed): post drafts with an optional link, scheduling in the store timezone, publish now, retry
after failure, a one-minute due-post sweep, and `dry_run` and `mock` publishing through the
`SocialProvider` interface. Migration v167 adds `marketing_social_posts`. Covered by
`npm run test:marketing-social` and `npm run test:migration-v167-marketing-social-posts`; the
suite also checks that the Facebook module source contains no network call.

Not in this phase: the Graph API publisher, Page token storage, and the `graph.facebook.com`
outbound allowlist entry. They are added only with owner approval and an owner-supplied Page
token, through the official Graph API only. Risks for that step: token expiry, Meta permission
review, and offline publish attempts, which fail visibly and can be retried.

## Phase 4: Thai festival calendar

Built behind `marketing_calendar_enabled` (with `marketing_center_enabled`; membership is not
needed): a bundled list of fixed-date Thai festivals and Children's Day, lunar festivals without
dates that the owner enters per year, owner yearly and one-off dates, a 90-day upcoming list with
Buddhist Era years in Thai, and a list of lunar festivals still missing a date. Dates resolve in the
store timezone per [Business time](../architecture/business-time.md). Migration v168 adds
`marketing_calendar_events`. Covered by `npm run test:marketing-calendar` and
`npm run test:migration-v168-marketing-calendar-events`.

Not in this phase: bundled lunar dates. A wrong bundled date would mislead every shop, so the owner
enters each year from an official calendar and a missing year stays visible. Campaigns and
automation read the calendar from Phase 5.

## Phase 5: Automation engine

Built behind `marketing_automation_enabled` (with the center, membership, and campaign flags): SMS
rules for birthday, win-back, tier promotion, points expiry, and festival dates from the Phase 4
calendar, an optional segment filter, preview, a run-now action, and a 15-minute sweep. Each run is
keyed by rule, customer, and period, so a restart never sends twice. Sends use the Phase 2 send
mode, consent, quiet-hour, and frequency-cap rules, and the cap counts campaign and automation
sends together. Migration v169 adds `marketing_automation_rules` and `marketing_automation_runs`.
Covered by `npm run test:marketing-automation` and
`npm run test:migration-v169-marketing-automation`.

Not in this phase: moving WhatsApp automation rules. WhatsApp automation keeps its own sweep and
rules; marketing automation sends SMS only, so the two never own the same channel.

## Phase 6: Analytics

Built behind `marketing_analytics_enabled` (with the center and membership flags): member repeat
rate, joins, tier mix, points liability, RFM bands, and attribution of campaign and automation
messages to paid bills and redemptions within a 1 to 90 day window. Queries are read-only over
existing tables, limited to store-local ranges of up to 400 days and 200 rows per list. No
migration: the flag reads as off until saved. Covered by `npm run test:marketing-analytics`.

## Phase 7: Production readiness

Scope: QA report, deployment and rollback procedure (flags off is the rollback; migrations are
additive), PDPA notice and data-handling page, security review of secrets and outbound hosts.
Deployment to the shop needs explicit owner approval.
