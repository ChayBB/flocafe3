# Marketing and Membership Center architecture

<!-- docs:policy-allow: phase-numbering -->

The Marketing and Membership Center adds member management on top of the existing customer,
loyalty, and promotion modules described in [Existing system](EXISTING_SYSTEM_AUDIT.md). The
membership and SMS campaign modules are built. Facebook, the festival calendar, automation, and
analytics are proposals in [the plan](IMPLEMENTATION_PLAN.md).

## Boundaries

- **Core POS stays authoritative.** Orders, bills, payments, tax, KOT, and KDS keep their code
  paths. Marketing reads `bills` and never writes to orders, bills, or payments.
- **Loyalty and promotions stay where they are.** Points, tiers, and promotion evaluation remain in
  `main/lib/loyalty-points.ts`, `main/lib/promotion-engine.ts`, and `main/services/promotions.ts`.
  Settlement keeps calling them. Marketing adds management routes and screens on top.
- **Switched off by default.** `marketing_center_enabled` and `marketing_membership_enabled` seed as
  `0`. While either is off, every `/api/marketing` route except `/flags` answers `404` with code
  `marketing_disabled`, and the sidebar hides the Marketing entry. Campaign routes also need
  `marketing_campaigns_enabled`, which seeds as `0`.
- **Backend decides.** Consent, tier validation, segment rules, and permissions are evaluated in
  Express. See
  [Backend-authoritative security and tax](../decisions/0002-backend-authoritative-security-and-tax.md).
- **No real sends.** Campaigns run in `dry_run` (record only) or `mock` (in-process mock
  provider). No live SMS provider exists; `live` is refused when saved and again at send time.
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
    AL[marketing_audit_log]
  end
  R --> F
  R --> CS & M & SG & CA
  M --> C & PL & B & WA
  SG --> C & B & CS
  CA --> SG & CS & SP
  CS & M & SG & CA --> AL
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
| `frontend/src/components/marketing/` | `MarketingCenter`, `MemberPanel`, `TiersEditor`, `SegmentsPanel`, `CampaignsPanel` |
| `frontend/src/app/(dashboard)/marketing/page.tsx` | The `/marketing` screen |

The endpoint contract is in [API reference](../reference/api.md#marketing).

## Permissions

| Permission | Default roles | Allows |
| --- | --- | --- |
| `marketing.view` | owner, manager | Member profile, timeline, consent history, tiers, segments, previews |
| `marketing.manage` | owner, manager | Replace the tier set, save and delete segments |
| `marketing.consent.manage` | owner, manager, cashier | Record or withdraw consent |
| `marketing.settings.manage` | owner | Switch flags, change loyalty mode, adjust points |
| `marketing.member.export` | owner | Export a member's data, anonymize a member |
| `marketing.campaigns.manage` | owner, manager | Create, edit, delete, and preview campaign drafts |
| `marketing.campaigns.send` | owner | Send a campaign |

All seven are configurable per role and per user like every other permission. See
[Roles and permissions](../reference/roles-and-permissions.md).

## Data

Migration v165, `add_marketing_membership`, adds three tables and three settings. It changes no
existing row.

| Table | Contract |
| --- | --- |
| `customer_consents` | One row per consent event: `purpose` (`marketing_sms`, `marketing_whatsapp`, `marketing_social_audience`, `profiling`), `status` (`granted`, `withdrawn`), `source` (`pos`, `qr`, `import`, `staff`), `notice_version`, actor, time. Triggers abort `UPDATE` and `DELETE`. The latest row per purpose is the current state. |
| `marketing_segments` | `id`, `name`, `rules_json`, creator, timestamps. |
| `marketing_audit_log` | Actor, `action`, target, `details_json`, time. Triggers abort `UPDATE` and `DELETE`. Actions: `flag.update`, `consent.record`, `points.adjust`, `tiers.replace`, `loyalty_mode.change`, `segment.save`, `segment.delete`, `member.export`, `member.anonymize`, `campaign_settings.update`, `campaign.save`, `campaign.delete`, `campaign.send`. |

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
