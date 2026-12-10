# QR SaaS — Debian 13 / Elysia / Bun / Caddy / PostgreSQL / Redis

**Status: staging integration.** The core API, PostgreSQL outbox, scoped connector credentials and integrated FloCafe order delivery support testing. Real PromptPay verification and tenant-scoped staff RBAC still need implementation before a production rollout. See `docs/CODEX_TASKS.md`.

## Quick start

1. Install Docker Compose on Debian 13: `sudo bash scripts/deploy-debian13.sh` (review firewall/SSH first).
2. `cp .env.example .env`; set `DOMAIN`, `QR_ORDERING_PUBLIC_ORIGIN`, a unique `ADMIN_BOOTSTRAP_TOKEN`, and independent DB/Redis passwords. Quote/URL-encode passwords as needed in connection URLs.
3. `docker compose build && docker compose up -d postgres redis`
4. `docker compose run --rm api bun run scripts/migrate.ts`
5. `docker compose up -d`; inspect `docker compose logs --tail=100`.
6. `curl https://YOUR_DOMAIN/health/ready`.
7. Create the first portal administrator with `docker compose exec api bun run scripts/create-admin.ts <email> "<name>"` and open the printed link once to set the password. In the portal at `/portal`, administrators add shops and branches, issue pairing codes, revoke a POS, and invite shop owners. Each invitation is a one-time password link valid for 7 days. Owners see their own shop's branches and POS status, and can change menu prices and photos. The branch POS applies each change, or reports a conflict for the owner to resolve when staff changed the item since. The owner dashboard shows sales, items, categories, payments, hourly sales, table use, kitchen times, members, staff, and estimated profit for any period up to 370 days, compared with the period before it, from the daily summaries each branch POS publishes. Owners set a monthly sales target per branch. Administrators turn QR ordering, owner menu editing, and owner reports on or off for each branch; all three are on by default. Alternatively, register a branch with `docker compose exec api bun run scripts/new-branch.ts "<shop>" "<branch>"`. It prints a one-time pairing code that expires in 30 minutes. Enter the code in FloCafe under Settings → OrderFlow → Cloud QR Ordering. The POS receives a token with all four connector scopes. `--tenant <id> "<branch>"` adds a branch to an existing shop. `--branch <id>` issues a new code for a new or replacement POS, which rotates the old POS's token. `--list` shows shops and branches. `POST /api/v1/admin/connector-installations/token` still issues a token directly for manual setup.

## Control Center

Set `PORTAL_V1_MONITOR=on` to enable POS heartbeats and the Control Center; without it, monitoring ingestion and the Control Center dashboard are disabled. The administrator can still manage shops and branches in the branch table. POS connectivity and local service states show as unknown when no heartbeat is available. Paired POS installations post `POST /api/v1/connectors/heartbeat` (any active installation token; tenant, branch and device come from the token, never the body; at most 6 per minute, 8 KB). The latest heartbeat per installation is kept in Redis under `pos:state:<tenant>:<branch>:<installation>` for 7 days. A row goes to `pos_status_history` only when the POS status, its health, or a service state changes.

Status comes only from heartbeat age: online up to `warning_after_s` (60), warning up to `offline_after_s` (120), then offline, or "closed" for `closed_grace_s` (900) when the last heartbeat said the store was closed. A POS that never sent a heartbeat is "unknown". Health is "ok" only with a fresh heartbeat in which every service reports and no CPU, RAM, disk or sync limit is crossed; stale data shows grey. Administrators change these values in the Control Center; they are stored in `monitor_settings`.

Portal roles: `admin` (everything), `support` (Control Center, incident handling, shop list, pairing codes and POS revocation; no shop or user changes, no settings, no finance), `owner` (own shop), and `manager` (read-only Business Dashboard and CSV for assigned branches with reporting enabled). In User Accounts, an administrator creates a manager for one shop and assigns the branches that user may access. Assignments apply to existing sessions and are recorded in the audit log. Revoking a POS requires typing the branch name.

POS events arrive at `POST /api/v1/connectors/events` (installation token; at most 100 events and 64 KB per batch, 30 batches a minute). Each event type has a fixed severity and a list of metadata keys; other keys, non-scalar values, and secret-looking strings are dropped, and a skewed `occurred_at` is replaced by the receive time. The POS-generated `event_id` makes retries land as `duplicate`. The Cloud itself records `pos.status_changed`, `security.pairing_used`, and `security.pos_revoked`. The Control Center lists events newest first by `occurred_at` with a keyset cursor. The Event Center filters by shop, branch, POS installation, event type, severity, Bangkok time range, order reference, bill reference, and correlation ID.

The POS keeps pending events in the local SQLite outbox and retries unanswered events with the original ID. Accepted and duplicate results remove pending rows. Explicit rejections move to a separate local queue, capped at 500 rows, and appear as a count in a `sync.outbox_rejected` event. The pending queue is capped at 5,000 rows and records overflow in `sync.outbox_dropped`. Deploy the Cloud API before upgrading the POS event agent so the Cloud recognizes the rejection alert. A print-sent event records software dispatch, while physical print completion depends on printer feedback.

Set `PORTAL_V1_INCIDENTS=on` on the worker to evaluate `alert_rules` every 15 seconds (`apps/api/src/incidents.ts`): POS offline, QR orders unacknowledged past `after_s`, repeated `qr.order_failed`, printer failures in a row, sync backlog age, disk, RAM held high for `sustain_s`, and kitchen orders started but not ready after the POS standard minutes. An offline POS suppresses its QR acknowledgement incident. One unresolved incident exists per rule and branch; it resolves itself after two clean cycles, and a rule whose input failed to load is skipped rather than cleared. Admin and support can claim or release an incident, acknowledge it, mark it in progress, or resolve it with a note. The portal records these actions in the audit log and shows recent matching event types from the affected branch near the incident. Administrators edit rules. The worker prunes events after 90 days, status history after 180, resolved incidents after 365, and snapshots from revoked installations after seven days. Retention runs independently of incident evaluation when monitoring or incident evaluation is enabled. It removes up to 5,000 rows per table on each pass and retries after 15 seconds while a full batch remains. The normal check runs hourly.

The Business Dashboard notifications use an allowlist of operational incidents and committed refund events. The response includes the notification kind, branch, and time. Owners see their shop's notifications, and managers see notifications for their assigned branches. Offline notifications require the last heartbeat to show the shop was open.

## Business reports

The POS sends one summary per branch and business date. It uses the same collected sales, refunds issued, discounts, historical tax, paid bills, and payment-method totals as the local POS daily sales export. The POS applies its configured timezone and business-day cutoff before creating each summary. The Cloud stores one summary for each tenant, branch, and date, and timestamped retries cannot replace a newer timestamped report. The connector advances backfill after the Cloud acknowledges the full batch.

Owners and assigned managers can filter Sales Reports by branch and business-date range, search the displayed table, and download it as CSV. The reports include daily, monthly, hourly, and branch sales, items, payment methods, discounts, cancellations, refunds, and outstanding balances. The combined sales view requires a single currency for the selected period. Missing branch-days remain blank, and the dashboard shows the number of branch-days received and the latest update for each branch.

The outstanding balance report uses the last available POS snapshot per branch. That snapshot also contains occupied tables and open orders and is separate from the selected sales period. Only current business-day summaries carry a snapshot. Cancellation counts use the recorded cancellation time. The retained-bill count describes bill records that still exist on cancelled orders, so it cannot recover bills already deleted by POS retention.

### Live orders and kitchen

With Monitoring enabled, a paired POS sends a read-only snapshot to `POST /api/v1/connectors/business-live` during successful connector polling, at most once per 10 seconds. The Cloud retains the newest snapshot per installation and serves only the active installation. Owners and assigned managers use the Live Orders and Kitchen pages for branches with reporting enabled. The browser requests updates about every eight seconds while the view is visible and labels older snapshots with their capture time. Revoked installations are excluded from reads.

The snapshot prioritizes active orders and includes up to 60 orders and 25 items per order, subject to the payload cap. It records order-level timeline timestamps from the POS and individual food stages from KDS. Station labels come from an assigned table station when known. Kitchen wait starts at item creation or scheduled release, whichever is later. The POS kitchen time threshold drives the overdue flag. Item-level completion counts and average cooking times are unavailable until KDS records item-level timing.

## Portal verification and rollback

Run `bun run typecheck` and the relevant API tests from `qr-saas`. The PostgreSQL integration tests use `QR_NOTIFICATION_TEST_DATABASE_URL` pointing to an isolated loopback database whose name ends in `_test`. Tests that start the complete API also require `QR_NOTIFICATION_TEST_REDIS_URL`.

Run `bun run test:portal-load` against the same kind of local test database. It applies migrations in a disposable schema, verifies pre-V1 report data and branch access after upgrade, and drives loopback HTTP traffic from 25 shops and 1,000 branches. Set `PORTAL_LOAD_SECONDS` to change the run length. Without a Redis URL, the test uses an in-memory latest-state store and labels that mode in its output. Use a test Redis URL to measure the Redis path. Compare request counts, errors, skipped requests, and latency percentiles before and after changes.

To disable monitoring features, turn off `PORTAL_V1_MONITOR` on the API and `PORTAL_V1_INCIDENTS` on the worker, then restart those services. The portal can still manage shops and serve sales reports. For a version rollback, retain the additive database schema and its rows and restart on the previously validated application version. Verify the older application against a backup or staging copy before a production rollout.

## Notes

- No card data is processed or stored. PromptPay integration is a Codex P0 task, not a working payment gateway.
- The portal is a static page and script served by the API at `/portal`. It uses its own `/api/v1/portal/*` routes. Sessions are 12-hour `HttpOnly; Secure; SameSite=Strict` cookies, and mutations also require the `X-Flo-Portal: 1` header. Passwords are hashed with argon2id. Sign-in is limited per client and per email, and every administrative action is written to `portal_audit`. Invitation links use `PORTAL_PUBLIC_ORIGIN` (default `https://order.aiwittaya.com`). Caddy must forward `/portal`, `/portal/*`, and `/api/v1/portal/*` to the API. Photo uploads are up to about 128 KB of JSON, so the portal request body limit must be at least 256 KB.
- Payments are recorded on the POS. The Cloud has no payment confirmation route.
- Row-level security keeps each branch's rows apart. Connector and guest requests run inside a transaction that sets `app.tenant_id` and `app.branch_id` and switches to the `qr_app` role (`apps/api/src/tenant-scope.ts`). Token lookups, admin routes and the outbox worker run as the database owner. Every new table needs a policy in its migration, and `tenant-isolation.test.ts` checks the two-shop case.
- Cloud stickers use a public table ID. The guest session endpoint issues short-lived tokens for active POS tables without a manual opening step. POS synchronization repairs previously closed stickers. Ordering pauses only while a printed bill awaits cashier receipt confirmation.
- `outbox_events` are durably handed off to `connector_deliveries`; Redis Pub/Sub is only an optimization.
- Never expose PostgreSQL or Redis ports to the Internet.
- Backups: `bash scripts/backup.sh`, encrypt and send offsite, test restore. Local backups alone are insufficient.
- Keep `ALLOW_LEGACY_CONNECTOR_TOKEN=false` for registered installations. The transitional legacy token only supports reading orders and table QR management before a branch has registered an installation.
- Pin dependency versions/digests and generate/commit `bun.lock` in CI before production deployment.

## Mobile menu preview

Use one staging table with menu items in the same tenant and branch. Call
`POST /api/v1/admin/table-menu-previews` with the existing admin bearer credential
and the table's `tenant_id`, `branch_id`, and `table_id`. The response contains
`preview_path` and `expires_at`. Prefix the path with the public HTTPS origin
and keep the complete fragment after `#`. The fragment contains a read-only
credential valid for three hours, or until the table session is revoked.

Pipe the complete URL to `node qr-saas/scripts/menu-preview-qr.cjs` from the
FloCafe checkout with its dependencies installed. The command creates
`menu-preview-qr.png` in the current directory. Scan that QR on the test phone
and check the table name, menu, and prices. The preview reads the Cloud catalog
without creating orders or Connector events. Use an HTTPS hostname and
certificate the test phone can resolve and trust.

## Connector notifications

Connect to `wss://YOUR_DOMAIN/api/v1/connectors/notifications` with the same
`Authorization: Bearer <connector token>` header as HTTPS polling. The server
uses the configured connector tenant and branch. Query parameters do not select
credentials or scope.

The server sends one kind of data frame:

```json
{"type":"order.available","version":1,"event_id":"…","delivery_id":"…","order_id":"…"}
```

`delivery_id` is the delivery row's primary key, which is `event_id` in this
schema. Treat the message as a hint to fetch pending work with
`GET /api/v1/connectors/events`. Keep that HTTPS poll running as the fallback
and deduplicate work by event ID. A reconnect can replay pending events.
The registered connector uses `POST /api/v1/connectors/ack-receipt` after POS persistence. Replaying the same receipt returns the same result.

The relay checks PostgreSQL on connect, on a Redis wake-up, and every five
seconds while connected. It considers the oldest 64 eligible pending events
at a time. The server uses WebSocket ping/pong and closes slow connections
so they can resume via polling. Caddy proxies upgrades and keeps credentials
out of access logs.

The notification tests run with `bun test`. To also run the SQL integration
test, set `QR_NOTIFICATION_TEST_DATABASE_URL` to a loopback PostgreSQL database
ending in `_test`. The test uses temporary tables that are dropped at commit.
