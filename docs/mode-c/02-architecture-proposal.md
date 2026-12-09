# Mode C Phase 0: architecture proposal

Smallest change set that gives one table QR three paths (A, B, C) and keeps Mode C working with no
internet and no VPS. Nothing here is implemented. Each phase needs explicit approval; the pilot
needs its own approval.

## Decision summary

| Topic | Decision | Why |
| --- | --- | --- |
| Local gateway | Reuse the Server App guest logic behind a new **guest-only HTTPS listener** on the POS (`:443`) | Sessions, device tokens, quotas, cooldown, idempotency, Guest-user audit and KOT already exist and are tested. A new server would duplicate them |
| Customer UI | Serve the **existing Cloud SPA** (`dist/cloud-ordering`, from `scripts/build-cloud-ordering.cjs`) from the gateway | It calls only relative same-origin paths, so it runs unchanged if the gateway speaks the Cloud customer API |
| API shape | Gateway implements the Cloud customer subset: `POST /api/v1/table-qr/session`, `GET /api/v1/menu`, `GET /api/v1/menu-images/*`, `POST /api/v1/orders`, `GET /api/v1/table-session/orders`, bill request | One client, two backends |
| QR host | One host **per branch**, first-level label, for example `qr-<branchcode>.aiwittaya.com/#table=<table_key>` | Avoids putting the `order.aiwittaya.com` private key on every shop PC (one stolen PC could impersonate every tenant), stays inside Cloudflare's universal `*.aiwittaya.com` edge certificate, and avoids Let's Encrypt's 5-per-week duplicate-certificate limit that one shared name would hit |
| Split horizon | Public DNS: `qr-<code>` CNAME to the Cloud (proxied). Shop DNS: `qr-<code>` A record to the POS guest-subnet IP | The phone needs no logic; DNS picks the path |
| Certificate | POS makes the key and a CSR; the connector sends the CSR to the Cloud; the Cloud completes ACME DNS-01 for that branch's name only and returns the chain | Private key never leaves the POS; no DNS credential on any POS; publicly trusted; no self-signed certificates |
| Idempotency | The client's `Idempotency-Key` becomes the single POS dedupe key on both paths | Stops double orders across a Wi-Fi to 4G switch or a Cloud outage |
| Network | Guest SSID or guest router with client isolation, the DNS record, and an ACL that lets guests reach only POS `:443` | Separates customers from staff APIs; applied by the owner, never by FloCafe |

Existing Cloud stickers (`order.aiwittaya.com`) keep working for Modes A and B. Mode C needs the new
branch-host stickers (one reprint).

## Architecture

```mermaid
flowchart LR
  subgraph Phone
    SPA[Cloud ordering SPA<br/>same bundle on both origins]
  end
  subgraph Internet
    CFDNS[(Public DNS<br/>qr-code CNAME to Cloud)]
    CF[Cloudflare edge]
    API[qr-saas API + Postgres<br/>order.aiwittaya.com]
    ACME[ACME CA<br/>DNS-01]
  end
  subgraph Shop LAN
    LDNS[(Shop DNS<br/>qr-code A to POS IP)]
    subgraph POS["POS (Electron backend)"]
      GW[Guest-only HTTPS listener :443<br/>NEW thin adapter]
      SA[Server App guest logic<br/>sessions, quotas, idempotency]
      MAIN[Main API :3001<br/>orders, KDS, KOT]
      CONN[Cloud connector<br/>inbox, ACK, heartbeat, outbox]
      PRN[Printer queue]
    end
  end
  SPA -- "4G (Mode A)" --> CFDNS --> CF --> API
  SPA -- "Wi-Fi + internet, DNS bypass (Mode B)" --> CF
  SPA -- "Wi-Fi (Mode C)" --> LDNS --> GW
  GW --> SA --> MAIN --> PRN
  API -- "poll / ACK" --- CONN
  CONN --> MAIN
  CONN -- "CSR / chain" --- API
  API -- "DNS-01" --- ACME
  CONN -- "sync local orders (key K)" --> API
```

## Order sequence across a network switch

```mermaid
sequenceDiagram
  autonumber
  participant P as Phone SPA
  participant C as Cloud API
  participant G as POS gateway
  participant S as POS order pipeline
  P->>P: key K = randomUUID(), saved in sessionStorage
  P->>C: POST /api/v1/orders (Idempotency-Key K)
  C-->>P: (reply lost: Wi-Fi drops)
  Note over C: order stored with K, event queued
  P->>G: retry POST /api/v1/orders (K) over shop Wi-Fi
  G->>S: place as Guest, POS key qr-K
  S-->>G: order 0123 (KOT printed once)
  G-->>P: 201 order 0123
  C->>S: connector delivers event (carries K)
  S->>S: qr-K exists, replay stored result, no new items, no KOT
  S-->>C: ACK receipt with order 0123
  S->>C: outbox syncs local order (K), Cloud dedupes on (tenant, branch, K)
```

## Idempotency end to end

| Hazard | Guard |
| --- | --- |
| Retry or refresh | SPA keeps K in `sessionStorage` until resolved (exists today) |
| Switch Wi-Fi to 4G or back | Same origin on both paths, so K survives; POS dedupes on `qr-K` from either path (**new**) |
| Lost ACK | Connector rebuilds the receipt from `order_idempotency` (exists) |
| POS restart | `order_idempotency` and `inbox.db` are durable (exists) |
| Cloud restart | `idempotency_records` and outbox in Postgres (exists) |
| KOT duplicate | A replay creates no `order_items`, so nothing prints (exists) |
| Payload changed under one key | Both sides compare a normalized request hash; the local and Cloud payloads must normalize identically (**new**) |
| Local orders reach the Cloud later | Outbox with K; Cloud upserts on `(tenant_id, branch_id, key)` (**new**) |
| Table and store guards | Gateway checks table active, bill hold, `guest_order_access`, quotas locally; no Cloud call on the order path |

## Split-horizon DNS assessment

| Case | Behaviour | Outcome |
| --- | --- | --- |
| Shop DNS honoured | Phone resolves the POS, Mode C | Works offline |
| Android Private DNS (strict or automatic DoT), Chrome or iOS secure DNS, iCloud Private Relay | Resolver outside the shop answers, Mode B | Works while internet is up; fails when it is down |
| VPN on the phone | Same as above | Same |
| Wi-Fi with no internet | Android may route DNS and traffic over 4G (Mode A); iOS stays on Wi-Fi | Mode A works only if the Cloud and POS heartbeat are up |
| DNS cache after a switch | TTL decides. Keep the local record TTL short (60 s); the Cloud record is proxied | A session token from the other backend gets 401 and the SPA renews it; K keeps the order safe |
| DNS rebinding protection on the router | Some routers drop public names that answer private IPs | Only an issue if the record comes from public DNS; a local authoritative record is not affected. Verify on the T626ProV2 |
| IPv6 | The local record is A-only; the phone may still have the Cloud AAAA cached or get it from a bypassing resolver | Add a local AAAA for the POS or block AAAA for that name on the shop DNS |
| Redirect loops | Neither side redirects between hosts; the SPA uses `redirect: 'error'` | None |
| Multi-tenant and multi-branch | The host maps to one branch on both sides; the gateway accepts only its own branch's `table_key` values (from `table_qr_links`), and the Cloud rejects a `table_key` whose branch differs from the host | Tokens cannot cross branches |

The router model must be checked for a static DNS host record before choosing between: (1) a record
on the existing router, (2) a separate guest router or AP with its own DNS (dnsmasq or similar), or
(3) a DNS service on the POS. Option 3 makes the POS a single point of failure for all guest DNS and
is not recommended.

## HTTPS assessment

- Publicly trusted certificate for `qr-<code>.aiwittaya.com`, 90-day lifetime, renewed through the
  Cloud when 30 days remain, so the shop can stay offline for weeks.
- POS key in `<userData>/qr-gateway/` with mode `0600`, encrypted with Electron `safeStorage`, never
  in `flo.db`, exports, backups or git.
- The Cloud's Cloudflare token stays on the VPS, scoped to DNS edit on the one zone, and signs only
  the requesting branch's own name, checked against the CSR SAN.
- Gateway refuses to start without a valid, unexpired certificate for its configured host. Mode A
  and B are unaffected.
- No self-signed or private-CA certificate for guests. The existing Secure Network keeps serving
  staff devices.

## Security assessment

- Gateway exposes guest routes and static files only. No `/api/auth/*`, staff, CRM, print, settings
  or KDS route is mounted on it.
- Per-IP rate limits as in the Server App, keyed on the socket address (no proxy trusted).
- Staff and guests on one subnet today: recommend a guest SSID with client isolation and an ACL that
  allows guests only to POS `:443` (and the internet). FloCafe documents this; the owner applies it.
- Fix separately: unauthenticated `GET /api/auth/pin-users` on `:3003`.

## Files expected to change

POS:

- `main/local-qr-gateway.ts` (new): HTTPS listener, guest-only router, static SPA and images.
- `main/lib/guest-cloud-api-adapter.ts` (new): Cloud customer API on top of the Server App guest
  functions.
- `main/server-app.ts`: export the guest handlers instead of keeping them inline.
- `main/lib/guest-order-placement.ts`: unified key `qr-<K>` for both sources.
- `main/services/qr-cloud/order-acceptance.ts`, `order-delivery.ts`: read K from the Cloud event.
- `main/services/qr-cloud/gateway-cert.ts` (new) and `client.ts`: CSR, chain fetch, renewal.
- `main/services/qr-cloud/event-outbox.ts` or a new `local-order-sync.ts`: report Mode C orders.
- `main/services/secure-network-wiring.ts`: leave `443` to the gateway when it is on.
- `main/db.ts`: settings and an idempotency key migration (forward only).
- `frontend/src/components/settings/CloudConnectorSettings.tsx`: gateway status, host, certificate
  expiry, DNS self-check, sticker printing with the branch host.
- `frontend/src/lib/i18n/messages/en.json`, `th.json`.
- `tests/`: gateway, adapter, idempotency across paths, certificate handling; wired into
  `package.json`.

Cloud (`qr-saas/`):

- `apps/api/src/index.ts`: store K with the order, put it in the connector event, accept synced
  local orders, map host to branch.
- `apps/api/src/local-cert.ts` (new): CSR check and ACME DNS-01.
- `db/migrations/036_*.sql`: K on orders, host per branch, certificate state.
- `deploy/Caddyfile`: serve `qr-*.aiwittaya.com`.

Docs, after the work lands: `docs/architecture/cloud-integrations.md` (current-system description
only).

## Proposed phases (each needs approval)

1. Gateway and Cloud API adapter over HTTP on test ports (E2E on `4101-4103`), no certificate.
2. Unified idempotency key on POS and Cloud (Cloud deploy needs approval).
3. Branch QR host: Cloud host mapping, public DNS, new stickers.
4. Certificate by CSR through the connector, storage, renewal.
5. Local SPA, menu images and branding served offline.
6. Mode C orders synced to the Cloud.
7. Network guide and in-app DNS and certificate self-check.
8. Security fixes (`pin-users`, route separation) and ACL guide.
9. Pilot in one shop (separate approval).
