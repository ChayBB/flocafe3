# Marketing and Membership Center architecture

<!-- docs:policy-allow: phase-numbering -->

The Marketing and Membership Center adds member management on top of the existing customer,
loyalty, and promotion modules described in [Existing system](EXISTING_SYSTEM_AUDIT.md). The
membership, SMS campaign, Facebook post, festival calendar, automation, and analytics modules are
built.

## Boundaries

- **Core POS stays authoritative.** Orders, bills, payments, tax, KOT, and KDS keep their code
  paths. Marketing reads `bills` and never writes to orders, bills, or payments.
- **Loyalty and promotions stay where they are.** Points, tiers, and promotion evaluation remain in
  `main/lib/loyalty-points.ts`, `main/lib/promotion-engine.ts`, and `main/services/promotions.ts`.
  Settlement keeps calling them. Marketing adds management routes and screens on top.
- **Switched off by default.** Every marketing flag defaults to `0`. While
  `marketing_center_enabled` is off, every `/api/marketing` route except `/flags` answers `404`
  with code `marketing_disabled`, and the sidebar hides the Marketing entry. Member, tier, and
  segment routes also need `marketing_membership_enabled`; campaign routes need membership and
  `marketing_campaigns_enabled`; Facebook post routes need only `marketing_facebook_enabled`, and
  calendar routes need only `marketing_calendar_enabled`; automation routes need membership,
  campaigns, and `marketing_automation_enabled`; analytics routes need membership and
  `marketing_analytics_enabled`.
- **Backend decides.** Consent, tier validation, segment rules, and permissions are evaluated in
  Express. See
  [Backend-authoritative security and tax](../decisions/0002-backend-authoritative-security-and-tax.md).
- **No real sends.** Campaigns and Facebook posts run in `dry_run` (record only) or `mock`
  (in-process mock provider). No live SMS provider or Graph API publisher exists, no Page token is
  stored, and no outbound host is added. `live` is refused when saved and again at send time.
- **Network features are optional.** The membership and campaign modules make no network call.
  Later channels must fail closed when offline. See [Offline-first core](../decisions/0001-offline-first-core.md).

## Modules

```mermaid
flowchart LR
  subgraph Existing
    C[customers]
    PL[points_ledger / member_tiers]
    B[bills]
    WA[whatsapp_messages]
  end
  subgraph Marketing
    F[flags gate]
    R[/api/marketing routes/]
    CS[consent]
    M[members: profile, timeline, adjust, export, anonymize, tiers, loyalty mode]
    SG[segments]
    CA[campaigns]
    SP[SmsProvider: mock]
    SO[social posts + due-post sweep]
    FP[SocialProvider: mock]
    AL[marketing_audit_log]
  end
  R --> F
  R --> CS & M & SG & CA & SO
  M --> C & PL & B & WA
  SG --> C & B & CS
  CA --> SG & CS & SP
  SO --> FP
  CS & M & SG & CA & SO --> AL
```

| Path | Holds |
| --- | --- |
| `shared/marketing.ts` | Flag keys, consent purposes, timeline and segment types, `validateSegmentRules`, `validateTiers`, campaign placeholders, `renderCampaignMessage`, `smsSegments` |
| `main/routes/marketing.ts` | `/api/marketing`; each handler runs in one transaction |
| `main/services/marketing/flags.ts` | Flag reads and writes, the module gate, campaign settings, `writeMarketingAudit` |
| `main/services/marketing/consent.ts` | Append-only consent and current state per purpose |
| `main/services/marketing/members.ts` | Profile, timeline, points adjustment, export, anonymize, tier set, loyalty mode |
| `main/services/marketing/segments.ts` | Segment CRUD and the parameterized segment query |
| `main/services/marketing/campaigns.ts` | Campaign drafts, recipient planning, preview, send |
| `main/services/marketing/providers/sms.ts` | `SmsProvider` interface and the in-memory mock provider |
| `main/services/marketing/social.ts` | Facebook post drafts, schedule, publish, retry, and the due-post sweep started by `main/server.ts` |
| `main/services/marketing/providers/facebook.ts` | `SocialProvider` interface and the in-memory mock publisher |
| `main/services/marketing/calendar.ts` | Festival occurrences for a date range, missing lunar years, owner events, and per-year lunar dates |
| `main/services/marketing/automation.ts` | Automation rules, trigger matching, preview, the claimed-run send, and the 15-minute sweep started by `main/server.ts` |
| `main/services/marketing/analytics.ts` | Read-only member analytics (repeat rate, tier mix, points liability, RFM bands) and campaign and automation attribution over a bounded store-local range |
| `frontend/src/components/marketing/` | `MarketingCenter`, `MemberPanel`, `TiersEditor`, `SegmentsPanel`, `CampaignsPanel`, `SocialPanel`, `CalendarPanel`, `AutomationPanel`, `AnalyticsPanel` |
| `frontend/src/app/(dashboard)/marketing/page.tsx` | The `/marketing` screen |

The endpoint contract is in [API reference](../reference/api.md#marketing).

## Permissions

| Permission | Default roles | Allows |
| --- | --- | --- |
| `marketing.view` | owner, manager | Member profile, timeline, consent history, tiers, segments, previews |
| `marketing.manage` | owner, manager | Replace the tier set, save and delete segments, edit festivals and enter lunar dates |
| `marketing.consent.manage` | owner, manager, cashier | Record or withdraw consent |
| `marketing.settings.manage` | owner | Switch flags, change loyalty mode, adjust points |
| `marketing.member.export` | owner | Export a member's data, anonymize a member |
| `marketing.campaigns.manage` | owner, manager | Create, edit, delete, and preview campaign drafts and automation rules |
| `marketing.campaigns.send` | owner | Send a campaign, switch automations on or off, run automations now |
| `marketing.social.manage` | owner, manager | Create, edit, and delete Facebook post drafts |
| `marketing.social.publish` | owner | Publish, retry, schedule, and unschedule Facebook posts |

All nine are configurable per role and per user like every other permission. See
[Roles and permissions](../reference/roles-and-permissions.md).

## Data

Migration v165, `add_marketing_membership`, adds three tables and three settings. It changes no
existing row.

| Table | Contract |
| --- | --- |
| `customer_consents` | One row per consent event: `purpose` (`marketing_sms`, `marketing_whatsapp`, `marketing_social_audience`, `profiling`), `status` (`granted`, `withdrawn`), `source` (`pos`, `qr`, `import`, `staff`), `notice_version`, actor, time. Triggers abort `UPDATE` and `DELETE`. The latest row per purpose is the current state. |
| `marketing_segments` | `id`, `name`, `rules_json`, creator, timestamps. |
| `marketing_audit_log` | Actor, `action`, target, `details_json`, time. Triggers abort `UPDATE` and `DELETE`. Actions: `flag.update`, `consent.record`, `points.adjust`, `tiers.replace`, `loyalty_mode.change`, `segment.save`, `segment.delete`, `member.export`, `member.anonymize`, `campaign_settings.update`, `campaign.save`, `campaign.delete`, `campaign.send`, `social.save`, `social.delete`, `social.schedule`, `social.unschedule`, `social.publish`, `social.fail`, `calendar.save`, `calendar.delete`, `calendar.lunar_date`, `automation.save`, `automation.enable`, `automation.disable`, `automation.delete`, `automation.run`. |

Settings: `marketing_center_enabled = 0`, `marketing_membership_enabled = 0`,
`marketing_send_mode = dry_run`.

Migration v166, `add_marketing_campaigns`, adds two tables and four settings. It changes no existing
row.

| Table | Contract |
| --- | --- |
| `marketing_campaigns` | `id`, `name`, `channel` (`sms`), `segment_id`, `message`, `status` (`draft`, `sending`, `sent`, `cancelled`), `send_mode` and `provider` recorded at send, recipient, sent, skipped, and failed counts, creator, sender, timestamps. |
| `marketing_campaign_recipients` | One row per planned recipient: `campaign_id` (cascade), `customer_id`, `phone`, rendered `body`, `status` (`dry_run`, `sent`, `skipped`, `failed`), `skip_reason`, `provider_message_id`, `error`. Unique per campaign and customer. |

Settings: `marketing_campaigns_enabled = 0`, `marketing_quiet_hours_start = 21:00`,
`marketing_quiet_hours_end = 09:00`, `marketing_frequency_cap_days = 7`.

Migration v167, `add_marketing_social_posts`, adds one table and one setting
(`marketing_facebook_enabled = 0`). It changes no existing row.

| Table | Contract |
| --- | --- |
| `marketing_social_posts` | `id`, `channel` (`facebook`), `message` (up to 2000 characters), optional `link`, `status` (`draft`, `scheduled`, `publishing`, `published`, `failed`), `scheduled_at` (UTC), `send_mode`, `provider`, `external_id`, `error`, `attempts`, creator, publisher, timestamps. |

Migration v168, `add_marketing_calendar_events`, adds one table and one setting
(`marketing_calendar_enabled = 0`) and seeds the bundled festivals. It changes no existing row.

| Table | Contract |
| --- | --- |
| `marketing_calendar_events` | `id`, `festival_key`, `name_th`, `name_en`, `rule` (`fixed` month and day, `nth_weekday` month, weekday and `nth`, `lunar` with no date, `dated` one `date`), `duration_days` (1 to 31), `category` (`public`, `buddhist`, `cultural`, `commercial`, `custom`), `source` (`bundled`, `owner`), `active`, timestamps. Bundled rows use ids `bundled:<festival_key>`. An entered lunar date is a `dated` row carrying the festival's key, unique per key and date. |

Migration v169, `add_marketing_automation`, adds two tables and one setting
(`marketing_automation_enabled = 0`). It changes no existing row.

| Table | Contract |
| --- | --- |
| `marketing_automation_rules` | `id`, `name`, `trigger` (`birthday`, `winback`, `tier_promoted`, `points_expiry`, `festival`), `days` (0 to 365), `calendar_event_id`, `segment_id` (set to null when the segment is deleted), `message`, `enabled` (new rules start at 0), creator, timestamps. |
| `marketing_automation_runs` | One row per rule, customer, and `period_key` (unique): `phone`, rendered `body`, `status` (`pending`, `dry_run`, `sent`, `skipped`, `failed`), `skip_reason`, `send_mode`, `provider`, `provider_message_id`, `error`, timestamps. Deleted with its rule. |

## Behaviour that protects data

- **Points adjustment** writes an `adjust` row to `points_ledger`, needs a reason, works only in
  points mode, and refuses a result below zero. Positive adjustments never expire.
- **Tier replacement** refuses to remove a code that a customer still holds as tier or override
  (`409` `tier_in_use`), then re-evaluates every customer with a tier through `evaluateTier`, so
  promotions apply at once and demotions follow the normal grace period.
- **Loyalty mode** changes only the `loyalty_mode` setting after `confirm: true`. Both ledgers keep
  their rows.
- **Anonymize** clears personal columns on `customers`, sets `is_active = 0`, and withdraws granted
  consent. The row and its `id` stay, so bills, both ledgers, tier history, and tax records keep
  their links. WhatsApp message rows are not altered.
- **Segments** compile to parameterized SQL over active customers and paid bills; no rule value is
  spliced into the query.
- **Campaign recipients** are planned at send: no phone, latest `marketing_sms` consent not
  `granted`, or a `sent` message from another campaign within the frequency cap each record a
  skipped row. Quiet hours use the store timezone and refuse the send before anything is written.
  A campaign leaves `draft` once, so it cannot be sent twice.
- **Facebook posts** are claimed by moving to `publishing` inside a transaction, so a manual
  publish and the sweep cannot publish the same post twice. The sweep runs every minute only while
  the center and Facebook flags are on, publishes up to 20 due posts, marks a post stuck in
  `publishing` for 10 minutes as `failed` (`interrupted`), and fails due posts visibly in `live`
  mode. A failed post keeps its error and can be edited or retried.
- **Festival dates** are never guessed. Lunar festivals ship without dates, and the calendar lists
  each active lunar festival with no date for a year the range touches (from 21 January to
  30 November) until the owner enters one. Bundled festivals can be renamed or switched off but
  not deleted, and their date rule cannot change. Dates resolve in the store timezone.
- **Automation runs** are claimed by inserting a row unique per rule, customer, and period before
  any send, so a second sweep, a manual run, or a restart cannot message the same customer twice
  for one occasion. Quiet hours defer the whole sweep and `live` mode sends nothing; neither
  claims a row. A row left in `pending` for 10 minutes becomes `failed` (`interrupted`) and is
  not resent. Each sweep claims at most 200 new runs per rule. Win-back looks back 30 days past
  the chosen absence and tier promotion 7 days, so switching a rule on does not message the whole
  history. A rule that has run cannot be deleted, only switched off, so its runs keep counting
  toward the frequency cap.
- **WhatsApp automation** (`main/services/whatsapp.ts`) stays separate. Marketing automation
  sends SMS only and does not read or change WhatsApp rules.
