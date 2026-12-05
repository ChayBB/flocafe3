# Marketing and Membership Center architecture

<!-- docs:policy-allow: phase-numbering -->

The Marketing and Membership Center adds member management on top of the existing customer,
loyalty, and promotion modules described in [Existing system](EXISTING_SYSTEM_AUDIT.md). The
membership module is built. Campaigns, Facebook, the festival calendar, automation, and analytics
are proposals in [the plan](IMPLEMENTATION_PLAN.md).

## Boundaries

- **Core POS stays authoritative.** Orders, bills, payments, tax, KOT, and KDS keep their code
  paths. Marketing reads `bills` and never writes to orders, bills, or payments.
- **Loyalty and promotions stay where they are.** Points, tiers, and promotion evaluation remain in
  `main/lib/loyalty-points.ts`, `main/lib/promotion-engine.ts`, and `main/services/promotions.ts`.
  Settlement keeps calling them. Marketing adds management routes and screens on top.
- **Switched off by default.** `marketing_center_enabled` and `marketing_membership_enabled` seed as
  `0`. While either is off, every `/api/marketing` route except `/flags` answers `404` with code
  `marketing_disabled`, and the sidebar hides the Marketing entry.
- **Backend decides.** Consent, tier validation, segment rules, and permissions are evaluated in
  Express. See
  [Backend-authoritative security and tax](../decisions/0002-backend-authoritative-security-and-tax.md).
- **Network features are optional.** The membership module makes no network call. Later channels
  must fail closed when offline. See [Offline-first core](../decisions/0001-offline-first-core.md).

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
    AL[marketing_audit_log]
  end
  R --> F
  R --> CS & M & SG
  M --> C & PL & B & WA
  SG --> C & B & CS
  CS & M & SG --> AL
```

| Path | Holds |
| --- | --- |
| `shared/marketing.ts` | Flag keys, consent purposes, timeline and segment types, `validateSegmentRules`, `validateTiers` |
| `main/routes/marketing.ts` | `/api/marketing`; each handler runs in one transaction |
| `main/services/marketing/flags.ts` | Flag reads and writes, the module gate, `writeMarketingAudit` |
| `main/services/marketing/consent.ts` | Append-only consent and current state per purpose |
| `main/services/marketing/members.ts` | Profile, timeline, points adjustment, export, anonymize, tier set, loyalty mode |
| `main/services/marketing/segments.ts` | Segment CRUD and the parameterized segment query |
| `frontend/src/components/marketing/` | `MarketingCenter`, `MemberPanel`, `TiersEditor`, `SegmentsPanel` |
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

All five are configurable per role and per user like every other permission. See
[Roles and permissions](../reference/roles-and-permissions.md).

## Data

Migration v165, `add_marketing_membership`, adds three tables and three settings. It changes no
existing row.

| Table | Contract |
| --- | --- |
| `customer_consents` | One row per consent event: `purpose` (`marketing_sms`, `marketing_whatsapp`, `marketing_social_audience`, `profiling`), `status` (`granted`, `withdrawn`), `source` (`pos`, `qr`, `import`, `staff`), `notice_version`, actor, time. Triggers abort `UPDATE` and `DELETE`. The latest row per purpose is the current state. |
| `marketing_segments` | `id`, `name`, `rules_json`, creator, timestamps. |
| `marketing_audit_log` | Actor, `action`, target, `details_json`, time. Triggers abort `UPDATE` and `DELETE`. Actions: `flag.update`, `consent.record`, `points.adjust`, `tiers.replace`, `loyalty_mode.change`, `segment.save`, `segment.delete`, `member.export`, `member.anonymize`. |

Settings: `marketing_center_enabled = 0`, `marketing_membership_enabled = 0`,
`marketing_send_mode = dry_run`. `marketing_send_mode` has no reader until a sending channel exists.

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
