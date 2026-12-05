# Marketing and Membership Center progress

<!-- docs:policy-allow: phase-numbering, implementation-plan -->

Where the Marketing and Membership Center stands against [the plan](IMPLEMENTATION_PLAN.md). Module
structure is in [Architecture](ARCHITECTURE.md); the capability matrix is
[Gap analysis](GAP_ANALYSIS.md). Every module is switched off by default and makes no network call.

## Built

| Phase | Module | Flags | Migration | Suites |
| --- | --- | --- | --- | --- |
| 1 | Smart Membership: profile, timeline, consent, points adjustment, tiers, loyalty mode, export, anonymize, segments | `marketing_center_enabled`, `marketing_membership_enabled` | v165 | `test:marketing-membership`, `test:migration-v165-marketing-membership` |
| 2 | SMS campaigns: drafts, preview, consent, quiet-hour and frequency-cap filtering, `dry_run` and `mock` sending | `marketing_campaigns_enabled` (needs membership) | v166 | `test:marketing-campaigns`, `test:migration-v166-marketing-campaigns` |
| 3 | Facebook posts: drafts, schedule, publish, retry, due-post sweep, `dry_run` and `mock` publishing | `marketing_facebook_enabled` | v167 | `test:marketing-social`, `test:migration-v167-marketing-social-posts` |
| 4 | Festival calendar: bundled Thai festivals, owner dates, per-year lunar dates, missing-date list, Buddhist Era display | `marketing_calendar_enabled` | v168 | `test:marketing-calendar`, `test:migration-v168-marketing-calendar-events` |

All eight suites run in `test:standard:5`.

## Test evidence

Focused checks run on the current tree, all passing:

- `test:marketing-membership`, `test:marketing-campaigns`, `test:marketing-social`,
  `test:marketing-calendar`
- `test:migration-v165-marketing-membership`, `test:migration-v166-marketing-campaigns`,
  `test:migration-v167-marketing-social-posts`, `test:migration-v168-marketing-calendar-events`
- `test:migration-registry` (152 migrations, v1 to v168)
- `test:authorization-permissions`, `test:customer-name-birthday`, `test:loyalty-points`,
  `test:promotion-orders`, `test:scheduled-orders`, `test:themed-date-time-inputs`,
  `test:script-coverage`
- `npm run i18n:check`, backend and frontend `tsc --noEmit`, `oxlint` on changed files,
  `npm run docs:check`

Screen checks ran against isolated servers on ports 4101 to 4103 and 4201 to 4205 with throwaway
databases, never the shop database:

- Membership: flags off, then on; member profile; SMS consent recorded.
- Campaigns: segment saved; campaign previewed (consent filter, rendered Thai message, SMS part
  count); dry-run send recorded one recipient and showed the result list.
- Facebook: tab opens with membership off; draft published in dry run; post scheduled and shown at
  the same store-local time; schedule cancelled back to draft.
- Festival calendar: tab opens with membership off; seven lunar festivals listed as missing for
  2570 BE; a test lunar date entered and moved into the upcoming list; a yearly shop date added;
  Thai and English names, Thai month names, and Buddhist Era years checked.

No real SMS or Facebook post was sent. No production deployment was made.

## Known issues

- `{store_name}` renders empty when `business_name` is not set, which leaves a double space in the
  message.
- English preview text reads "1 of 1 members" for a single member; the message has no plural form.
- `FEATURE_MATRIX.md` and `QA_REPORT.md` do not exist. The gap analysis serves as the feature
  matrix; the QA report belongs to the production-readiness phase.
- Lunar festival dates are not bundled. Until the owner enters a year's dates, those festivals show
  only in the missing list.
- The missing list follows the order of English names, not the calendar order.
- The marketing screens were checked through `next dev`, not the desktop static export; the shop
  app shows them only after a frontend build and an app restart, both pending owner approval.

## Next actions

1. Owner review of the four modules in the shop app after an approved backend and frontend build;
   the backend build runs migration v168 on the shop database (with the automatic pre-migration
   backup).
2. Phase 5, automation engine: birthday, win-back, tier change, points expiry, and festival-date
   triggers with idempotency keys.
3. Real SMS provider and Graph API publisher only after owner approval, with owner-supplied
   credentials stored through `writeProtectedSetting` and the outbound allowlist extended per host.
