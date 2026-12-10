# Marketing and membership: gap analysis

Compares the requested Marketing and Membership Center with what the source provides. Evidence for
every "exists" entry is in [Existing system](EXISTING_SYSTEM_AUDIT.md). Delivery order is in the
[proposal](IMPLEMENTATION_PLAN.md).

Legend: **Reuse** means build on the existing module unchanged. **Extend** means add to an existing
module or table. **New** means nothing exists. **Built** means the membership module provides it;
see [Architecture](ARCHITECTURE.md).

## Membership

| Capability | Gap | Action |
| --- | --- | --- |
| Member profile (name, phone, birthday) | Fields exist on `customers` | Reuse |
| Member profile screen with tier, points, consent | `/marketing` member panel | Built |
| Customer timeline (bills, points, tier changes, messages, consent) | Read-only union over existing tables | Built |
| Points ledger | Built and append-only | Reuse `main/lib/loyalty-points.ts` |
| Switching cashback to points | Owner-only, confirmed, audited | Built |
| Tier configuration | Tier set editor on `member_tiers`, audited | Built |
| Tier override | API exists, no UI | Extend the member screen |
| PDPA consent | Append-only `customer_consents` | Built |
| PDPA data subject requests (export, erase) | Owner-only export and anonymize | Built |
| Segmentation | Saved segments evaluated on demand | Built |
| Member identity on QR orders | QR orders carry no customer | Out of scope for membership; noted as a risk |

## Promotions and coupons

| Capability | Gap | Action |
| --- | --- | --- |
| Rule engine, stacking, budgets, redemptions | Built | Reuse |
| Create, edit, pause promotions | No API, preview-only form | New CRUD routes and replace `PromotionDraftForm` |
| QR channel promotions | Context hard-codes `channel: 'pos'` | Extend after the QR flow can carry a channel; not before |
| Member-tier and birthday promotions | Engine has customer context; no admin path | Extend through CRUD |

## Campaigns and messaging

| Capability | Gap | Action |
| --- | --- | --- |
| SMS sending | Built: mock provider only | Real provider adapter needs owner approval |
| Dry run | Built | Dry run is the default send mode |
| Consent and opt-out filtering | Built for SMS campaigns | Reuse for later channels |
| Quiet hours | Built for SMS campaigns | Reuses the WhatsApp quiet-hours check |
| Frequency cap per customer | Built | None |
| Campaign records and per-recipient results | Built | None |
| WhatsApp as a campaign channel | Built separately | Extend later through the same adapter interface |

## Facebook

| Capability | Gap | Action |
| --- | --- | --- |
| Post drafts, schedule, publish, retry | Built: dry run and mock publisher only | None |
| Page post through Graph API | Absent | Official Graph API client, after owner approval |
| Token storage | Pattern exists | Reuse `writeProtectedSetting` with the Graph client |
| Outbound host allowlist | No Graph host | Extend the allowlist for `graph.facebook.com` only, with the Graph client |

## Festival calendar, automation, analytics

| Capability | Gap | Action |
| --- | --- | --- |
| Thai festival calendar | Built: fixed dates bundled, lunar dates entered by the owner per year | Use as a trigger in the automation engine |
| Automation triggers | Built for SMS: birthday, win-back, tier promotion, points expiry, festival, keyed per rule, customer, and period | WhatsApp automation stays separate |
| Campaign attribution | Built: campaign and automation messages joined to paid bills and redemptions within a 1 to 90 day window | Correlation only; no control group |
| Member analytics (repeat rate, tier mix, RFM) | Built: read-only report on paid bills, tiers, and the points ledger over a range of up to 400 days | None |

## Platform

| Capability | Gap | Action |
| --- | --- | --- |
| Feature flags | `marketing_center_enabled`, `marketing_membership_enabled` checked server-side | Built; later modules add their own flag |
| `marketing.*` permissions | Five entries in `shared/permissions.ts` | Built |
| Marketing audit log | Append-only `marketing_audit_log` | Built |
| English and Thai strings | Hub keys exist | Extend `en.json` and `th.json` only |
