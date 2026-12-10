# Mode C — Architecture proposal

**Proposal for approval. Pilot status: NO-GO until the audit blockers are validated.** Reuse the existing Local QR Gateway, branch certificate workflow, guest placement and Cloud connector. Enable the feature per branch and keep it off by default. Use one **branch-specific** table QR for both public and local routing. A sticker carrying the central Cloud hostname can keep working on Cloud. Turning it into a cold-start offline QR would require the store to answer HTTPS for that hostname, with a certificate covering the shared name. Avoid granting branches that scope. Allow branch sticker replacement at opt-in, and keep a separate local fallback optional where device DNS behavior requires it.

```mermaid
flowchart LR
    Phone["Customer scans branch QR"] --> DNS["Phone DNS resolver"]
    DNS -->|Public answer| Cloud["Cloud customer API"]
    DNS -->|Guest LAN answer| Gateway["HTTPS guest-only gateway"]
    Cloud --> Connector["Existing connector and durable inbox"]
    Connector --> POS["POS order engine and SQLite"]
    Gateway --> POS
    POS --> Kitchen["Existing KDS and KOT"]
    POS --> Sync["Local receipt reconciliation"]
    Sync --> Cloud
```

## Network and certificate

- Use the same configured branch hostname on both paths. Publish a public route to Cloud and answer locally on the customer SSID with the authorized gateway address. Confirm A and AAAA behavior. No automatic failover guarantee for cached DNS, Private DNS/DoH, VPNs or cellular fallback. [Google DNS transports](https://developers.google.com/speed/public-dns/docs/secure-transports)
- Use a publicly trusted certificate specific to the branch. Keep its key on the POS, reuse the CSR workflow and validate renewal before expiry. DNS-01 can validate ownership without forwarding a public port to the POS. Serve required assets, fonts and images from local storage. [Let's Encrypt DNS-01](https://letsencrypt.org/docs/challenge-types/)
- If the router supports local records, configure the branch name there after manual approval. Otherwise use a dedicated resolver such as AdGuard Home or dnsmasq with the existing DHCP service configured to advertise it. Verify the actual router UI and guest isolation first. Follow the [Thai installation steps in the proposal](#คำแนะนำสำหรับผู้ติดตั้ง) and the [existing network guide](../guides/local-qr-gateway-network.md).
- Allow customer traffic to the resolver and gateway only as needed. Use a guest VLAN or approved ACL for separation. Allow gateway TCP 443 and block customer access to staff APIs, database, printer and management ports. Keep foreign or unknown keys on a local error page. Avoid redirecting the same hostname to itself or silently resubmitting to Cloud.

## Order acceptance and recovery

```mermaid
sequenceDiagram
    participant B as Browser
    participant E as Local gateway or Cloud
    participant P as POS order engine
    participant K as Existing kitchen pipeline
    B->>E: Submit with stable attempt key and original table context
    E->>P: Place or reconcile same submission
    P->>P: Validate table, store, price and persist result
    P-->>E: Durable acceptance or prior result
    P->>K: Dispatch once for accepted items
    E-->>B: Show POS acceptance when confirmed
    P-->>E: Reconcile receipt and retry sync after reconnect
```

Define a common identity including tenant, branch, authoritative table cycle, client request ID and a canonical payload hash. Preserve the ID and original draft across network failure and reload. Independently issued Cloud and local session credentials are not interchangeable. Until cross-path reconciliation is proved, a retry must remain on its originating path or ask staff to confirm an uncertain result.

Make POS acceptance authoritative and persist a replay result with order placement. Verify whether the existing POS idempotency table and receipt fields can carry the common identity. Use an additive migration only if needed. Reconcile a local receipt that matches an unacknowledged Cloud order against that order and prevent later delivery from creating a second sale. A conflicting hash or table cycle requires rejection and audit. Keep Cloud imports out of the POS delivery loop. Cover the post-commit queue gap with a transactional outbox or a durable rebuild from the POS acceptance record. Separate committed POS acceptance from kitchen dispatch and printer receipt.

## Expected source changes

This is a candidate list for review. This proposal updates only the three planning documents and their index.

| Surface | Expected files |
| --- | --- |
| Local transport and lifecycle | [Gateway](../../main/local-qr-gateway.ts), [customer API](../../main/lib/local-qr-gateway-api.ts), [self-check](../../main/lib/local-qr-gateway-self-check.ts), [settings API](../../main/routes/local-qr-gateway.ts) |
| Shared placement and replay | [Guest placement](../../main/lib/guest-order-placement.ts), [POS order routes](../../main/routes/orders.ts), [connector acceptance](../../main/services/qr-cloud/order-acceptance.ts), [connector receipt delivery](../../main/services/qr-cloud/order-delivery.ts) |
| Sync and Cloud reconcile | [Sync sender](../../main/services/qr-cloud/local-order-sync.ts), [inbox](../../main/services/qr-cloud/inbox.ts), [Cloud import](../../qr-saas/apps/api/src/local-orders.ts), [Cloud order API](../../qr-saas/apps/api/src/index.ts) |
| Customer and installer UI | [Cloud ordering](../../frontend/src/cloud-ordering.tsx), [Local Offline Mode settings](../../frontend/src/components/settings/LocalOfflineModeSettings.tsx) and locale strings if diagnostic gaps remain, [offline bundle](../../scripts/build-cloud-ordering.cjs) if asset validation needs it |
| Verification and migration | [Gateway tests](../../tests/local-qr-gateway.test.ts), [certificate tests](../../tests/local-qr-gateway-cert.test.ts), [sync tests](../../tests/local-qr-order-sync.test.ts), focused Cloud integration and browser cases. [POS schema](../../main/db.ts) and [Cloud migrations](../../qr-saas/db/migrations) only if verified necessary. |

## คำแนะนำสำหรับผู้ติดตั้ง

หลังอนุมัติ pilot ให้ยืนยัน IP และ guest SSID จากเครื่องจริงก่อน ใช้ local DNS ของ router ถ้ารองรับ host override และถ้าไม่รองรับให้ตั้ง resolver แยกแล้วให้ DHCP เดิมแจกที่อยู่ resolver ตรวจว่า 4G ได้ Cloud ส่วน Wi-Fi ร้านได้ gateway ด้วยชื่อเดียวกัน จากนั้นทดสอบมือถือใหม่ที่ไม่เคยเปิดเมนูโดยตัด WAN ใน QA ก่อน การถอยกลับใช้คืนค่า DNS ให้ชี้ Cloud ตรวจ DNS cache และ HTTPS จากมือถือ แล้วปิด feature flag โดยเก็บออเดอร์และคิวเดิมไว้

## Approval gate

Start implementation on an isolated branch and QA with synthetic data, unique ports and credentials, no routes or credentials to production, and stubbed kitchen integrations. Mandatory acceptance includes race/retry, closed store, old table cycle, foreign QR, no-WAN cold load on Android/iPhone, guest ACL isolation, queue recovery and rollback. Performance targets of 100 sessions, 30 concurrent submissions and p95 below 500 ms remain **not tested**. The audit does not authorize source edits, network changes or a deployment.
