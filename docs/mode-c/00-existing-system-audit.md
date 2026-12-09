# Mode C Phase 0: existing system audit

Read-only audit for "Mode C: Hybrid Local Offline QR Ordering". It records what FloCafe already
has, what Mode C can reuse, what is missing, and the risks. No source code, network setting, or
deployment was changed.

> **Placement note.** `AGENTS.md` says `docs/` holds current-system documentation only, and that
> audits and plans belong in issues or specs. These files sit in `docs/mode-c/` because the task
> asked for that path. They are uncommitted. Move them (issue, private specs repo, or the notes
> folder) before any commit. `docs/marketing/` already holds similar planning files, which is the
> same conflict.

## Baseline

| Item | Value |
| --- | --- |
| Checkout | `C:\Project\FloCafe3` |
| Branch | `master` (not switched: shared checkout) |
| Baseline commit | `fe20e599954bc4002d342292def9ab05e8c818cc` (`chore: update debug.log`) |
| Working tree | 56 modified or untracked files from other sessions (cloud order access, ordering hours, bill merge, heartbeat). Not touched. |
| Proposed implementation branch | `feature/mode-c-hybrid-local-ordering`, in its own worktree, cut from the commit that is current when Phase 1 is approved |

## Modes in the request

- **Mode A:** phone on mobile data, Cloud, POS.
- **Mode B:** phone on shop Wi-Fi, Cloud, POS. Needs the shop internet and the VPS.
- **Mode C:** phone on shop Wi-Fi, local gateway, POS. Must work with no internet and no VPS.

## What the shop runs today (evidence)

Live settings, read from `flo.db` with `mode=ro` (secrets redacted):

| Setting | Value | Meaning |
| --- | --- | --- |
| `qr_cloud_mode` | `integrated` | Cloud connector runs inside the backend |
| `qr_cloud_enabled` | `1` | Polling on |
| `qr_cloud_url` | `https://order.aiwittaya.com` | Cloud customer site and API |
| `qr_cloud_poll_interval_ms` | `2000` | Poll every 2 s |
| `qr_cloud_automatic_since` | `2026-12-05T08:01:36Z` | Automatic acceptance on |
| `guest_qr_ordering_enabled` | `true` | LAN Server App guest ordering on |
| `server_app_enabled` | `true` | Server App on `:3003` |
| `server_app_api_rate_limit_max` | `600` | Server App per-IP API limit per minute |
| `guest_qr_public_base_url` | not set | LAN stickers use `http://<getLocalIP()>:3003/...` |
| `guest_qr_trusted_proxy` | not set | No proxy trusted |
| `qr_relay_server_url` | `https://qr-staging.test` | Legacy relay, unpaired (`qr_relay_store_id` empty) |
| `guest_order_access` | not set | The new daily order-access gate (uncommitted code) is inactive |

Two kinds of table QR exist side by side:

| Sticker | URL shape | Served by | Works when |
| --- | --- | --- | --- |
| Cloud sticker | `https://order.aiwittaya.com/#table=<table_key uuid>` | Cloud SPA, Cloud API | Phone has internet, VPS up, POS heartbeat fresh |
| LAN sticker | `http://<POS IPv4>:3003/server-standalone/?table=<id>&s=<hmac>` | Server App on the POS | Phone on a network that routes to that IP; POS IP unchanged |

Usage evidence:

- Cloud inbox (`%APPDATA%\flo-desktop\qr-cloud\inbox.db`): 189 `order.created` events; 136
  applied (134 by `cloud-automatic`); 53 still `received`. The last applied Cloud order is
  2026-12-05. None on 2026-12-06 to 2026-12-08.
- LAN Server App: 5 sticker joins on 2026-12-06 between 18:01 and 18:35 local time, 0 orders, 0
  `guest-*` idempotency rows. Phones did reach `:3003` then.
- Cloud poll log (2026-11-08 to 2026-12-08, 185,908 polls): 866 `offline`, 376 `timeout`, 103
  `auth_failed`, 15 `server_error`. Some outages fell in evening service, for example 2026-11-21
  17:30-18:44 and 2026-11-29 17:48-18:48 local time. During these the Cloud refuses new orders with
  `POS_UNAVAILABLE` once readiness expires, so Modes A and B stop too. This is the gap Mode C fills.

POS host state at audit time: Ethernet `Media disconnected`; Wi-Fi on `172.20.10.5/28` (an iPhone
hotspot range), network profile `Public`; nothing listening on `:3001-3003`. The shop network could
not be probed, so the reference network below is **unverified**.

| Reference value (unverified) | Status |
| --- | --- |
| Router True T3 T626ProV2, gateway `192.168.123.1` | Not observed |
| POS Ethernet `192.168.123.3/24` and `192.168.1.35/24` | Not present (cable unplugged); Ethernet DHCP is off, so static IPs are plausible |
| Shop Wi-Fi `192.168.1.0/24` | Not observed |
| Kitchen printer BIXOLON `192.168.123.190:9600` | Not probed |
| Staff mobile `192.168.1.35:3003` | Not probed |

Windows inbound firewall rules exist for TCP `3001-3004`, `443`, `3451`, `3461` (Private and Public)
and UDP `5353` (mDNS).

## Component inventory

### 1. LAN Server App guest ordering (already a local gateway)

`main/server-app.ts` on `:3003`, bound to `0.0.0.0`, with `main/lib/guest-table-session.ts`,
`main/lib/guest-qr.ts`, `main/lib/guest-order-placement.ts`, and the page at
`frontend/src/app/server-standalone/page.tsx`.

| Capability | Where | Reuse for Mode C |
| --- | --- | --- |
| Permanent sticker code `HMAC(sticker:<table>:<version>)`, version bump retires prints | `guest-qr.ts` `guestStickerCode` | Yes, or map the Cloud `table_key` to the POS table |
| Table session per table, reset hour 07:00 | `guest-table-session.ts` | Yes |
| Device tokens, 20 per session | `addGuestDevice`, `findGuestDevice` | Yes |
| Cooldown 2 s, 20 orders and 150 items per session | `gateGuestOrder` | Yes |
| Unlock and staff-hold flow | `requestGuestUnlock` | Yes |
| Menu with translations, bestsellers, smart menu, ETag cache | `GET /api/guest/menu` | Yes |
| Order placement as the audited Guest user over loopback to `:3001` | `callMainApiAsGuest` | Yes |
| Per-table serialization of guest orders | `oneGuestOrderAtATime` | Yes |
| Idempotency: page key, POS key `guest-<table>-<key>`, stored response replay | `placeGuestOrder`, `order_idempotency` | Yes, with a unified key (see gaps) |
| Bill request, bill-hold check | `POST /api/guest/bill-request`, `tableAwaitingBillPayment` | Yes |
| Order-access gate (`OPEN/PAUSED/CLOSING/CLOSED`) for the Guest user | `main/services/guest-order-access.ts` (uncommitted) | Yes |
| Rate limits per IP; `trust proxy` only for the configured proxy | `serverAppApiRateLimit`, `isTrustedGuestProxy` | Yes |
| `Referrer-Policy: no-referrer`, 100 KB guest JSON limit, hidden-segment 404 | `server-app.ts` | Yes |

### 2. Cloud QR ordering (`qr-saas/`, deployed at `https://order.aiwittaya.com`)

- Bun and Elysia API with Postgres; tenant-scoped through `enterTenant` and `inTenant`.
- Sticker: `table_key` UUID in the URL fragment. `POST /api/v1/table-qr/session` exchanges it for a
  43-character bearer table token (stored as a hash, expiring, revocable).
- Order: `POST /api/v1/orders` with `Idempotency-Key` (the client's `crypto.randomUUID()`, kept in
  `sessionStorage` until resolved). `idempotency_records(tenant_id, branch_id, key, request_hash,
  order_id)`; a reused key with a different payload or table returns 409.
- Admission checks: ordering hours, `STORE_ORDERING_CLOSED`, `POS_UNAVAILABLE` (readiness
  heartbeat), `bill_awaiting_payment`, branch module `qr_ordering`.
- The customer SPA is `frontend/src/cloud-ordering.tsx`, bundled by
  `scripts/build-cloud-ordering.cjs`. All API calls are relative (`fetch(path, { mode:
  'same-origin', redirect: 'error' })`), so the same bundle can run against any origin that serves
  the same API paths.
- Edge: Cloudflare proxy (A `104.21.24.182`, `172.67.219.226`; AAAA `2606:4700:3033::6815:18b6`,
  `2606:4700:3034::ac43:dbe2`; `alt-svc: h3`). No HSTS header was returned, though the repo's
  `qr-saas/deploy/Caddyfile` sets `Strict-Transport-Security ... includeSubDomains`.
- No per-IP limit on guest session or order routes in the API (only pairing, bill requests, portal
  login). Cloudflare WAF and bot settings were not inspected.

### 3. Cloud connector (`main/services/qr-cloud/`)

| Part | File | Reuse |
| --- | --- | --- |
| Poll, durable inbox (`inbox.db`, `event_id` primary key) | `connector.ts`, `inbox.ts` | Yes |
| Automatic and staff acceptance, POS key `cloud-qr-<cloud order id>` | `order-acceptance.ts`, `guest-order-placement.ts` | Yes, key must change (see gaps) |
| ACK receipt with retries, receipt rebuilt from the idempotency record | `order-delivery.ts` | Yes |
| Kitchen status snapshots with revisions | `order-delivery.ts` | Yes |
| Table states and bill hold sync | `client.ts`, `table-qr.ts` | Yes |
| Cloud sticker links cached locally (`table_qr_links`: POS table id to Cloud URL) | `table-qr.ts` | Yes: gives the local gateway the `table_key` to POS table map |
| Heartbeat with readiness and order admission | `heartbeat.ts` | Yes |
| Event outbox (`portal-outbox.db`, 5,000 rows, batch 100) | `event-outbox.ts` | Pattern reusable for syncing local orders |
| Catalog publish, owner menu changes, branding, reports | `catalog.ts`, `owner-menu.ts`, `branding.ts`, `owner-report.ts` | Indirect |
| TLS: pinned private CA for staging, SSRF and rebinding guard | `tls.ts`, `config.ts` | Pattern only |

### 4. Order pipeline, KDS, KOT, printing

Guest and Cloud orders both enter through the main API as the Guest user. A replay returns the
stored response with no new `order_items` rows, so no new KOT is printed. Cloud recovery "does not
place the order or print a ticket again". Printing goes to the shop's Bixolon over TCP from the POS,
which needs no internet.

### 5. LAN HTTPS (Secure Network)

`main/security/lan-tls/` issues certificates from a **private local CA** and serves HTTPS for POS
(preferred port `443`, then `3441-3450`), KDS (`3451-3460`) and Server App (`3461-3470`). Devices
must install `ca.cer`. Customer phones will not, so this cannot serve guests without warnings. Port
`443` is already the POS surface's first choice, which collides with a guest gateway on `443`.

### 6. Other network features

- mDNS: `flo.local` via `bonjour-service` (`main/index.ts`). Android and many guest phones do not
  resolve `.local` reliably; not a guest path.
- Legacy QR relay (`main/services/qr-relay.ts`): WebSocket tunnel from Cloud to the Server App.
  Unpaired and superseded by `integrated`.

## Gaps for Mode C

| # | Missing piece | Why it matters |
| --- | --- | --- |
| G1 | One QR that resolves to the Cloud outside the shop and to the POS inside it | The Cloud sticker only reaches the Cloud; the LAN sticker only reaches the LAN and is plain HTTP |
| G2 | A publicly trusted certificate on the POS for the QR host | The Cloud SPA needs `https` (secure context, `crypto.randomUUID`); a private CA warns |
| G3 | The Cloud customer API surface (`/api/v1/table-qr/session`, `/api/v1/menu`, `/api/v1/orders`, `/api/v1/table-session/orders`, menu images, branding) served locally | Lets the existing Cloud SPA run unchanged on the POS |
| G4 | A guest-only listener | `:3003` mixes guest routes with staff login, PIN user list, orders, CRM and print routes |
| G5 | One idempotency key across both paths | Today the POS keys Cloud orders by Cloud order ID and LAN orders by `guest-<table>-<key>`; a cart sent to the Cloud, then retried locally after a network switch, would create two orders |
| G6 | Local orders reported to the Cloud | Cloud history and owner dashboards would miss Mode C orders |
| G7 | Local DNS override and a guest network or ACL | No DNS server or router integration exists; customers and staff share a subnet |

## Risks

| ID | Risk | Severity |
| --- | --- | --- |
| R1 | Shipping the private key for `order.aiwittaya.com` to every shop PC: one stolen POS can impersonate every tenant's ordering site on networks it controls | High; avoid by using a branch-scoped host |
| R2 | Split-horizon DNS bypassed by Android Private DNS, Chrome or iOS secure DNS, iCloud Private Relay, VPNs | Medium; phone goes to the Cloud (Mode B), which fails only when the internet is down |
| R3 | Android drops or deprioritizes Wi-Fi with no internet and sends DNS over 4G | Medium; Mode A takes over if the Cloud is up |
| R4 | Router cannot hold a static DNS record, or blocks private answers (rebinding protection) | Unknown until the T626ProV2 is inspected |
| R5 | Double orders across Cloud and local paths during a network switch | High until G5 is done |
| R6 | Guests reaching staff APIs on `:3001` and `:3003` from the same subnet | Pre-existing; High |
| R7 | Port `443` contention with Secure Network | Medium |
| R8 | Certificate expiry while offline for long periods | Low with 90-day certificates renewed at 30 days left |

## Pre-existing issues found (outside Mode C)

| Priority | Issue | Evidence |
| --- | --- | --- |
| P1 | `GET /api/auth/pin-users` on `:3003` is unauthenticated and lists active staff names and roles to anyone on the network, including customers | `main/server-app.ts:615` |
| P1 | LAN sticker IP is chosen at print time by `getLocalIP()` (Wi-Fi beats wired; ties broken by adapter order). With two IPs on one Ethernet adapter, or the PC on another Wi-Fi at print time, stickers can carry an address guests cannot reach | `main/routes/tables.ts:486-495`, `main/server-state.ts:91-120` |
| P1 | Staff APIs on `:3001` and staff routes on `:3003` share the guest Wi-Fi subnet; firewall rules allow the Public profile | Firewall rules; `docs/architecture/cloud-integrations.md` (bound to `0.0.0.0`) |
| P2 | 53 Cloud inbox events stuck in `received` (from before automatic acceptance) | `inbox.db` |
| P2 | `guest_order_access` (uncommitted) resolves to `CLOSED` on every new business date until staff reopen it, once the setting exists; that also blocks Cloud orders through the heartbeat | `main/services/guest-order-access.ts` |
| P3 | `qr_relay_server_url` still points at `https://qr-staging.test` | settings |

## Proposed changes (summary)

See [02-architecture-proposal.md](02-architecture-proposal.md). In short: keep the Cloud as is,
turn the existing Server App guest logic into a guest-only HTTPS listener that speaks the Cloud
customer API, give each branch its own QR host with a certificate issued through the Cloud from a
CSR made on the POS, make the client's `Idempotency-Key` the POS dedupe key on both paths, and
point the QR host at the POS through the shop's local DNS.
