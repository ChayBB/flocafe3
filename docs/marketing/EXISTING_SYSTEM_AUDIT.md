# Marketing and membership: existing system

This page records the customer, loyalty, promotion, and messaging modules that the Marketing and
Membership Center builds on. The center's own modules are described in
[Architecture](ARCHITECTURE.md); delivery is in the [proposal](IMPLEMENTATION_PLAN.md). Every row
cites the code that holds the behaviour.

## Summary

| Area | State | Primary evidence |
| --- | --- | --- |
| Customers | Built: CRUD, phone search, CSV import, top items, alerts | `main/routes/customers.ts`, `customers` table |
| Cashback wallet | Built and in use (`loyalty_mode = cashback`) | `loyalty_ledger`, `main/routes/bills.ts` |
| Points and tiers | Backend built, no settings UI | `main/lib/loyalty-points.ts`, migration v137 |
| Promotions and coupons | Engine and order integration built, no create or edit API or UI | `main/lib/promotion-engine.ts`, `main/services/promotions.ts`, migration v138 |
| Marketing hub UI | Settings menu with "coming soon" rows and a preview-only promotion form; the Members row opens `/marketing` for users with `marketing.view` | `frontend/src/components/settings/MarketingMembersCard.tsx` |
| Smart menu | Built: badges, upsell rules, events, report | `main/routes/smart-menu.ts`, `shared/smart-menu.ts` |
| WhatsApp messaging | Built: Baileys session, templates, automation sweep, broadcast, quiet hours, blocklist | `main/services/whatsapp.ts`, `shared/whatsapp-automation.ts` |
| QR cloud ordering | Built: connector pulls cloud orders; orders carry no customer identity | `main/services/qr-cloud/` |
| SMS | Absent | no provider, table, or setting in `main/`, `shared/`, `frontend/src/` |
| Facebook | Absent | no Graph API client, token, or allowlist entry |
| PDPA consent per customer | Built by the Marketing Center | `customer_consents`, see [Architecture](ARCHITECTURE.md) |
| Festival calendar | Absent | no holiday or festival data in source |

## Customers

- Base table `customers` (`id`, `name`, `email`, `phone`, `country_code`, `address`, `notes`,
  `tag_counts`, `is_active`, timestamps): `main/db.ts:12058`.
- Later columns: `phone_digits` (`main/db.ts:7412`), `country_code` (`main/db.ts:7428`),
  `tag_counts` (`main/db.ts:7757`), `first_name`, `last_name`, `birthday` (v136,
  `main/db.ts:11526`), `qualifying_cents`, `tier_code`, `tier_grace_until`, `tier_override_code`,
  `tier_override_until` (v137, `main/db.ts:11608`).
- Mounted at `/api/customers` (`main/routes/index.ts:149`). Endpoints in
  `main/routes/customers.ts`:

| Method and path | Line | Permission |
| --- | --- | --- |
| `DELETE /admin/cleanup` | 241 | `customers.cleanup` |
| `POST /admin/repair-phones` | 258 | `customers.maintenance` |
| `GET /alerts` | 312 | `customers.view` |
| `GET /` | 336 | `customers.view` |
| `GET /:id` | 455 | `customers.view` |
| `GET /:id/points` | 490 | `customers.view` |
| `PUT /:id/tier-override` | 524 | `customers.maintenance` |
| `GET /:id/wallet` | 555 | `customers.view` |
| `GET /:id/top-items` | 620 | `customers.view` |
| `POST /import-csv` | 641 | `customers.create` |
| `POST /` | 718 | `customers.create` |
| `PUT /:id` | 861 | `customers.edit` |

- There is no hard delete of a real customer. `DELETE /admin/cleanup` removes only rows with a
  null `id` (`main/routes/customers.ts:248`). Deactivation goes through `is_active`.
- The customers screen is `frontend/src/app/(dashboard)/customers/page.tsx`. It shows the wallet
  balance and a per-bill points history from `GET /:id/wallet`; it does not call `/points` or
  `/tier-override`.

## Loyalty

Two ledgers exist side by side. `loyalty_mode` selects which one a paid bill feeds.

- **Cashback wallet.** `loyalty_ledger` (`main/db.ts:12192`) with `type` `credit` or `debit`.
  Settlement credits it in `main/routes/bills.ts` (for example `main/routes/bills.ts:3278`) when
  `loyalty_enabled` is true. The settings screen edits it through `GET`/`PUT /api/settings/loyalty`
  (`main/routes/settings.ts:722`, `:736`).
- **Points.** `points_ledger` (`main/db.ts:11550`) is append-only: triggers abort any `UPDATE` or
  `DELETE`. Kinds are `earn`, `redeem`, `reverse_earn`, `reverse_redeem`, `expire`, `adjust`. A
  unique partial index stops a bill earning twice. Settings seeded by v137: `points_spend_per_point`,
  `points_redeem_points`, `points_redeem_value`, `points_min_redemption`, `points_expiry_days`,
  `tier_grace_days`.
- **Tiers.** `member_tiers` (`main/db.ts:11574`) seeded with `silver`, `gold`, `platinum`
  (`main/db.ts:11601`). Every tier change is written to `member_tier_audit` (`main/db.ts:11583`).
- Logic lives in `main/lib/loyalty-points.ts`: `computeEarnedPoints`, `evaluateTier`,
  `setTierOverride`, `expireDuePoints`, `awardBillPoints`, `redeemPoints`, `reverseRefundedPoints`.
  Settlement calls `awardBillPoints` only when `pointsModeActive` (`main/routes/bills.ts:2994`).
- No screen creates or edits tiers, and no screen switches `loyalty_mode`. No code inserts into
  `member_tiers` outside the v137 seed.

## Promotions, coupons, and discounts

- Tables from v138 (`main/db.ts:11625`): `promotions` (`kind` `automatic` or `coupon`, `status`,
  `priority`, `stack_policy`, `conditions_json`, `reward_json`, schedule, usage limits, budget),
  `promotion_codes`, `order_promotions`, and append-only `promotion_redemptions`.
- `main/lib/promotion-engine.ts` is a pure evaluator: `evaluatePromotions`, `withinSchedule`,
  `allocateProportionally`, `validatePromotionRules`. Its `Channel` type is `'pos' | 'qr'`.
- `main/services/promotions.ts` loads active rows, builds the order context, and stores results.
  The context sets `channel: 'pos'` for every order (`main/services/promotions.ts:183`).
- Orders re-evaluate promotions through `syncOrderPromotions` (`main/routes/orders.ts:6978`).
  Settlement counts each redemption (`main/routes/bills.ts:2988`); refunds reverse it through
  `reverseOrderPromotionRedemptions` (`main/services/refund.ts:15`).
- No route creates, edits, or lists promotions.
- `PromotionDraftForm` validates a coupon draft and copies it as JSON but saves nothing
  (`frontend/src/components/settings/PromotionDraftForm.tsx:42`).
- `MarketingMembersCard` lists marketing tools; overview, coupons, promotions, campaigns, vouchers,
  and reports are marked coming soon (`frontend/src/components/settings/MarketingMembersCard.tsx:37`).
- Manual discounts are documented in [Order lifecycle](../architecture/order-lifecycle.md).

## Smart menu

- Routes under `/api/smart-menu` (`main/routes/index.ts:134`): settings, preview, menu meta,
  product badges, upsell rules CRUD, events, report (`main/routes/smart-menu.ts:56` to `:219`).
- Badge types and precedence: `shared/smart-menu.ts`. It reuses `withinSchedule` from the promotion
  engine.
- Upsell rule changes are audited in `upsell_rule_audit` (`main/db.ts:10873`).

## QR cloud ordering

- The connector in `main/services/qr-cloud/` polls the cloud for guest orders and accepts them
  locally (`connector.ts`, `client.ts`, `inbox.ts`, `order-acceptance.ts`).
- Accepted orders carry a menu locale but no customer, phone, or member reference
  (`main/services/qr-cloud/order-acceptance.ts:175`).
- Configuration and its bearer token are managed through `/api/qr-cloud`; the token is stored with
  `writeProtectedSetting` and hidden from the settings wildcard (`main/routes/settings.ts:236`).
- Background sync to FloAdmin lives in `main/services/cloud-sync.ts`; its default server is
  `DEFAULT_CLOUD_SERVER_URL` (`main/services/cloud-sync.ts:44`). See
  [Cloud integrations](../architecture/cloud-integrations.md).

## WhatsApp messaging

- Schema: `whatsapp_messages` and `whatsapp_blocklist` (`main/db.ts:12479`), plus
  `whatsapp_message_attempts` (`main/db.ts:10392`). Message `kind` is constrained to
  `bill_receipt`, `manual_reply`, `auto_followup`, `z_report`.
- Triggers: `after_payment`, `feedback_delay`, `winback`, `points_threshold`, `nth_visit`,
  `z_report_day_close` (`shared/whatsapp-automation.ts:32`). Templates carry `Reply STOP to opt
  out.` Quiet hours default to 22:00 to 09:00 (`shared/whatsapp-automation.ts:188`).
- The automation sweep runs on a timer (`main/services/whatsapp.ts:1744`). Broadcast is
  `POST /api/whatsapp/automation/broadcast` (`main/routes/whatsapp.ts:385`).
- Permissions `whatsapp.use` and `whatsapp.manage` (`shared/permissions.ts:574`, `:581`).

## Roles and permissions

- Fixed roles `owner`, `manager`, `cashier`, `server`, `chef` (`shared/role-permissions.ts:9`).
- Permission catalogue `shared/permissions.ts`; routes gate with `requirePermission`
  (`main/services/authorization.ts:172`). Owners override defaults per role or user, and every
  change is written to `authorization_audit_log` (`main/db.ts:9670`).
- Customer defaults: `customers.view` and `customers.create` for owner, manager, cashier, server;
  `customers.edit` adds no server; `customers.maintenance` owner and manager; `customers.cleanup`
  owner only (`shared/permissions.ts:294` to `:322`).
- The `marketing.*` permissions are listed in [Architecture](ARCHITECTURE.md#permissions). See
  [Roles and permissions](../reference/roles-and-permissions.md) and
  [Authentication and authorization](../architecture/authentication-and-authorization.md).

## Settings, secrets, and feature flags

- Settings are key-value rows in `settings` (`main/db.ts:12206`). Migrations seed defaults with
  `insertSettingIfMissing`.
- Secrets use `readProtectedSetting` and `writeProtectedSetting`
  (`main/security/protected-setting.ts:111`, `:128`), backed by Electron `safeStorage`. Keys in
  `SENSITIVE_SETTING_KEYS` never leave through the settings wildcard (`main/routes/settings.ts:223`).
- There is no generic feature-flag module. Optional features gate on their own setting, for example
  `whatsapp_enabled`, `qr_cloud_enabled`, `loyalty_enabled`. Marketing flag keys are in
  `MARKETING_FLAG_SETTINGS` (`shared/marketing.ts`).

## Migrations

- `MIGRATIONS` (`main/db.ts:7142`) is append-only; the highest version is 165,
  `add_marketing_membership`. Rules are in
  [Data and migrations](../architecture/data-and-migrations.md#adding-a-migration).

## Audit logging

Per-domain append-only logs, not one shared table:

| Table | Defined at | Records |
| --- | --- | --- |
| `order_audit_log` | `main/db.ts:9249` | order and item mutations by actor |
| `authorization_audit_log` | `main/db.ts:9670` | permission changes |
| `auth_audit_log` | `main/db.ts:10340` | sign-in events |
| `upsell_rule_audit` | `main/db.ts:10873` | smart-menu upsell rule changes |
| `guest_qr_audit` | `main/db.ts:11487` | guest QR actions |
| `member_tier_audit` | `main/db.ts:11583` | tier promotions, demotions, overrides |
| `tax_config_audit` | `main/db.ts:12321` | tax configuration changes |

## Internationalization

- Two catalogues: `frontend/src/lib/i18n/messages/en.json` and `th.json`. Marketing hub keys sit
  under `settings.marketing*` and `promotionDraft`. Parity is checked by `npm run i18n:check`. See
  [Internationalization](../architecture/internationalization.md).

## Tests that cover these areas

| Area | Suites |
| --- | --- |
| Customers | `tests/customer-*.test.ts`, `tests/phone-migration.test.ts` |
| Loyalty | `tests/loyalty-points.test.ts`, `tests/loyalty-toggle.test.ts`, `tests/integration-loyalty*.test.ts`, `tests/migration-v137-loyalty-points.test.ts` |
| Promotions | `tests/promotion-engine.test.ts`, `tests/promotion-orders.test.ts`, `tests/migration-v138-promotions.test.ts` |
| Smart menu | `tests/smart-menu.test.ts` |
| WhatsApp | `tests/whatsapp-*.test.ts`, `tests/reports-whatsapp.test.ts` |
| QR cloud | `tests/qr-cloud-*.test.ts` |
| Authorization | `tests/authorization-*.test.ts`, `tests/permission-*.test.ts` |
| Browser | `frontend/e2e/marketing-members-menu.spec.ts`, `frontend/e2e/promotion-draft-form.spec.ts`, `frontend/e2e/customer-*.spec.ts` |
