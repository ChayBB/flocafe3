# Mode C — Existing system audit

Baseline `8a32c02c994cc35a979a0d7c18150d779926d6a3` on `master`. Commit `9b447d22` already contains the Mode C gateway, branch host, certificates and local order sync. Ten unrelated working-tree changes were present before this audit. Use this baseline for planning and verify the installed build and VPS version independently before a pilot. See [Wi-Fi evidence](01-root-cause-analysis.md) and [Architecture proposal](02-architecture-proposal.md).

| Area | Evidence and reuse |
| --- | --- |
| Public Cloud QR | The Cloud-issued sticker carries `#table=<uuid>`. Session creation binds the table, tenant, branch and opening generation. The browser uses a same-origin API and replays its pending submission key from tab storage. [Cloud table QR](../../qr-saas/apps/api/src/pos-table-qr.ts), [customer page](../../frontend/src/cloud-ordering.tsx) |
| Existing local gateway | A dedicated listener mounts the customer router and offline bundle. It serves menu, assets, session, submission, order history and bill requests. Settings control lifecycle and port. Certificate availability selects HTTPS or HTTP. [Gateway](../../main/local-qr-gateway.ts), [customer routes](../../main/lib/local-qr-gateway-api.ts), [settings routes](../../main/routes/local-qr-gateway.ts) |
| Table identity and catalog | The local gateway resolves Cloud sticker keys through the POS mapping and uses local guest table sessions. Verify that Cloud and local agree about a closed/reopened table, including automatic acceptance, before exposure. The local catalog maps POS items for the customer page. [Local customer routes](../../main/lib/local-qr-gateway-api.ts), [guest sessions](../../main/lib/guest-table-session.ts) |
| Orders, KDS and KOT | Local QR reuses guest placement, which calls the POS order API. The POS owns validation, financial records and kitchen routing. Guest placement dispatches KOT through the existing printer API. Verify status provenance, retry, offline printer and manual reprint before promising kitchen delivery in the UI. [Guest placement](../../main/lib/guest-order-placement.ts), [POS order routes](../../main/routes/orders.ts) |
| Durable identities | Cloud writes order, idempotency and outbox records in its order transaction. Local and Cloud ingestion have distinct POS acceptance paths. Existing replay on either path is insufficient evidence of one POS order when a request crosses paths before synchronization. [Cloud API](../../qr-saas/apps/api/src/index.ts), [POS connector acceptance](../../main/services/qr-cloud/order-acceptance.ts) |
| Local sync | Gateway enqueues a local receipt after POS placement. Connector inbox persists retries and rejected records. Cloud imports local receipts and checks Cloud idempotency. A committed POS order and its later sync enqueue are separate operations. Verify recovery of the gap. The import currently checks existence of a prior key and returns duplicate without comparing the prior hash in that branch. [Gateway API](../../main/lib/local-qr-gateway-api.ts), [sync sender](../../main/services/qr-cloud/local-order-sync.ts), [import](../../qr-saas/apps/api/src/local-orders.ts) |
| TLS and network | Branch certificate flow generates the private key at the POS and sends a CSR. LAN Server App and dedicated gateway are separate listeners. Pilot requires guest-network ACL, DNS and certificate evidence from actual Android/iPhone devices. [Gateway certificate client](../../main/services/qr-cloud/gateway-cert.ts), [network guide](../guides/local-qr-gateway-network.md) |
| Auth and limits | Verify method/path exposure, trusted host/origin, token and table scope, cookie separation, cache policy and device/session quotas. Existing listener rejects unknown API routes, but that says nothing about access to staff ports or printers from the customer network. [Gateway](../../main/local-qr-gateway.ts), [product invariants](../reference/product-invariants.md) |

## Release blockers

- **P0** — Prove one durable POS acceptance across retries, path changes, lost ACK and competing submissions. Reject payload conflicts and prevent a second KOT.
- **P0** — Prove table-cycle, store-close and branch checks on both paths, including old stickers and both automatic and staff-managed ordering.
- **P0** — Prove crash recovery between POS commit and sync enqueue, and isolate guest clients from staff ports, database and printers.
- **P1** — Prove cold browser load and HTTPS on the actual customer SSID with WAN disconnected. Verify branch certificate renewal and expiry alerts.
- **P2** — Document device/resolver limitations and support diagnostics. Measure performance separately.
- **P3** — UI status wording and installer diagnostics, after the acceptance contract is verified.

This review inspects the repository and supplied evidence. No service or network probe from the restaurant SSID, runtime change, production access, benchmark or end-to-end test was performed in this phase.
