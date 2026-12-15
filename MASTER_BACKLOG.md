# FloCafe master backlog reconciliation

Generated 2026-12-15. Basis: master 5fcd3af2 (3.14.19), unmerged branches, read-only VPS counts.

Source/commit/branch inspection plus aggregate-only VPS reads. No tests re-run; earlier results cited.

## Summary by status

- DONE: UPD-01, UPD-03, ORD-01, SRC-01, SRC-02, UI-01, UI-04, KDS-01
- PARTIALLY IMPLEMENTED: CON-01, ORD-02, NET-01, NET-02, NET-03, UI-02, SRC-04, UI-03, CRM-02, REL-01, OPS-01
- NOT IMPLEMENTED: DEP-01, DEP-02, VOI-01
- IMPLEMENTED BUT UNVERIFIED: UPD-02, CON-02, MON-01, CRM-01, INT-01
- BLOCKED: VPS-DRIFT-01
- DUPLICATE: SRC-03

## VPS snapshot (read-only, aggregate)

- Containers: api, worker, caddy, postgres, redis healthy; netdata up; qa-words-v1 still up
- Deliveries: 210 acknowledged, 42 expired, 7 cancelled, 0 pending
- Orders in a transient status older than 1 hour: 0
- กุ๊กนพ: 8 orders stay pos_accepted since 12-10/11; connector last seen 2026-12-11 20:12 UTC
- Open incidents: 2 (kind not read)

## Shortest critical path to production readiness

1. VPS-DRIFT-01: bring the 9 VPS-only files and migrations 034/035 into git (read-only copy), so production is reproducible.
2. REL-01: user runs the YOK-cafe 3.14.19 pilot, then the shop updates from 3.14.15 (run the 3.14.15 -> 3.14.19 copy test in the VM first, UPD-01).
3. After the shop reconnects: confirm heartbeat (CON-02), re-count the 8 pos_accepted orders (ORD-02), run one table order to POS and KOT.
4. ORD-01: fix the two stale test expectations so CI is green before any further VPS change.
5. Decision on Mode C (NET-01) and PR #27: ship in slices or freeze. Everything else is P2/P3.

## Features

### UPD-01 Update-Only installer preserves installed data

- Priority: P0
- Component: POS
- Status: DONE
- Evidence: scripts/build-update-only.cjs; build/update-only/{flo-update.js,installer-update.nsh,semver.nsh}; commit 8c00d9b6; release v3.14.19 (published latest, tag 3569b5b7); VM QA 3.14.17 -> 3.14.19: install exit 0, DB v173, integrity ok, 0 lost orders/payments
- Remaining: Direct 3.14.15 -> 3.14.19 path (the shop version) not tested in VM; Real printer/KOT on an installed 3.14.19 not tested
- Dependencies: none
- Acceptance: Installer upgrades from min tested 3.13.24 without data loss; SemVer guard blocks downgrade
- Next action: Run the 3.14.15 -> 3.14.19 upgrade on a copy of the shop DB in the VM before the shop update.

### UPD-02 In-app online update (electron-updater) with DB preservation

- Priority: P1
- Component: POS
- Status: IMPLEMENTED BUT UNVERIFIED
- Evidence: main/update-channel.ts; main/update-state.ts; package.json electron-updater; commit 4003760f (feed points at ChayBB/flocafe3); releases/latest/download/latest.yml shows 3.14.19
- Remaining: No evidence that the in-app updater was exercised end to end against a v173 DB in this audit; Shop is on 3.14.15 and updates by manual Update-Only install
- Dependencies: UPD-01
- Acceptance: In-app update from N-1 to N installs, restarts and opens the existing DB
- Next action: Run one in-app update in the VM from an older Update-Only build against a published test release.

### UPD-03 Recovery build for DB schema ahead of installed app

- Priority: P1
- Component: POS
- Status: DONE
- Evidence: commit 265c22df (recovery build opens databases migrated by 3.14.17); recovery 3.14.19 -> recovery.1 -> 3.14.19 PASS in VM
- Remaining: 3.14.15 cannot open v173 DB; rollback path for the shop is the recovery installer only
- Dependencies: UPD-01
- Acceptance: Rollback to recovery build keeps data; roll forward keeps data
- Next action: Document the rollback choice in the shop update pack (already in kooknop-3.14.19).

### CON-01 Connector pairing, import and configuration

- Priority: P0
- Component: Connector
- Status: PARTIALLY IMPLEMENTED
- Evidence: main/services/qr-cloud/{pairing,config,setup,connector}.ts; qr-saas/apps/api/src/{pairing,connector-auth}.ts; tables connector_installations, connector_pairing_codes; qr-saas/apps/api/src/pairing.test.ts
- Remaining: The connector lives inside the POS; no standalone Windows Connector executable exists in the repo; No import/export of connector configuration found; Connector config rules: never change the shop connector config without approval
- Dependencies: none
- Acceptance: A new POS pairs with a code, stores config, survives restart and DB restore (pairing tokens invalidated on restore by design)
- Next action: Decide whether a standalone Windows Connector is required; if not, close this item as "embedded in POS" and write the pairing-restore procedure.

### CON-02 Connector heartbeat and event outbox

- Priority: P1
- Component: Connector
- Status: IMPLEMENTED BUT UNVERIFIED
- Evidence: main/services/qr-cloud/{heartbeat,event-outbox,print-health,portal-events}.ts; qr-saas heartbeat.ts + heartbeat.test.ts; commit 9916291e; VPS: connector_installations.last_seen_at, outbox_events=259
- Remaining: Shop (kooknop) connector last seen 2026-12-11 20:12 UTC (about 4 days silent at audit time; on 3.14.15); Cause not verified: shop closed, POS off, network or old version
- Dependencies: CON-01
- Acceptance: Heartbeat visible in portal within 2 intervals when the POS is online
- Next action: Ask the shop whether the POS ran since 12-11; after update to 3.14.19 confirm heartbeat appears.

### ORD-01 Cloud QR order delivery: poll, ACK, retry, idempotency

- Priority: P0
- Component: VPS+Connector
- Status: DONE
- Evidence: qr-saas/apps/api/src/{connector-ack,connector-order-source,cloud-order-access,m3-delivery.test}.ts; main/services/qr-cloud/{order-delivery,order-acceptance,inbox}.ts; tables connector_deliveries, idempotency_records; commits c548fcd3, 107c7ee1; VPS read-only: 210 deliveries acknowledged, 42 expired, 7 cancelled, 0 pending
- Remaining: qr-saas test tenant-isolation fails on master (stale POS_UNAVAILABLE/OPEN expectation after 107c7ee1); e2e cloud-ordering-drinks fails on master ("รอร้านรับออเดอร์" vs "ส่งเข้าครัวแล้วกำลังปรุง")
- Dependencies: CON-01
- Acceptance: No order stays unacknowledged beyond the expiry window; Retry never creates a duplicate POS order
- Next action: Fix the two stale test expectations in one small PR (test only, no behavior change).

### ORD-02 Stuck / unreconciled Cloud QR orders (VPS read-only count)

- Priority: P1
- Component: VPS
- Status: PARTIALLY IMPLEMENTED
- Evidence: VPS orders aggregate by status; No orders in PENDING/SUBMITTED/POS_UNAVAILABLE/OPEN older than 1 hour; กุ๊กนพ: 8 orders pos_accepted (2026-12-10..11), never moved to served; กุ๊กนพ: 37 of 92 served orders have pos_fetched_at null; QA tenant: 1 pos_accepted (2026-12-14); 2 open incidents (kind not read)
- Remaining: 8 กุ๊กนพ orders accepted by POS but never closed on the cloud; likely the status sync stopped when the connector went silent 12-11; Meaning of pos_fetched_at null on served orders not verified
- Dependencies: CON-02, ORD-01
- Acceptance: Every accepted order reaches served/cancelled within the shop day or is flagged as an incident
- Next action: After the shop updates and the connector reconnects, re-count; if the 8 stay pos_accepted, add a status reconcile job.

### NET-01 Local QR gateway / Hybrid QR (Mode C)

- Priority: P1
- Component: POS+VPS
- Status: PARTIALLY IMPLEMENTED
- Evidence: branches feat/mode-c-pilot (1 ahead), codex/mode-c-phase1 (5 ahead), feat/zero-config-network (4 ahead); commit 03d6a2d7, 9b447d22; docs/mode-c audit and proposal on master (751a7147)
- Remaining: Not merged to master; Branch work includes Trusted Devices that master removed (52703838); No field validation on the shop network
- Dependencies: NET-03, VPS-DRIFT-01
- Acceptance: Guests reach the Server App on the same subnet with own IPs; cloud and local paths never double-submit an order
- Next action: Product decision: ship Mode C or freeze it; if shipped, rebase onto master without Trusted Devices.

### NET-02 Zero-Config and seamless network switching

- Priority: P2
- Component: POS
- Status: PARTIALLY IMPLEMENTED
- Evidence: branch feat/zero-config-network (4 ahead, last commit 2026-12-09); commit b5928ec5 (automatic HTTPS for LAN devices) on master; main/services/qr-cloud/tls.ts
- Remaining: Seamless switch between cloud and local path has no test evidence; Branch unmerged
- Dependencies: NET-01
- Acceptance: Switching Wi-Fi or losing internet keeps ordering working with no manual step
- Next action: Write the acceptance scenarios before any further work; test in the VM with the network cut.

### NET-03 CoreDNS, Caddy, certificates, automatic provisioning

- Priority: P2
- Component: VPS+POS
- Status: PARTIALLY IMPLEMENTED
- Evidence: VPS-only: acme.ts, branch-qr-host*, gateway-cert*, migrations 034/035, table gateway_certificates; commit 9b447d22 on branch only; master: LAN HTTPS b5928ec5 and tls.ts; No CoreDNS reference anywhere in repo
- Remaining: CoreDNS: NOT IMPLEMENTED (no code, no config); Certificate provisioning exists only as VPS-only source, not in git master
- Dependencies: VPS-DRIFT-01
- Acceptance: A new branch gets a hostname and certificate without manual VPS edits
- Next action: Land the VPS-only source into git first (VPS-DRIFT-01), then decide whether CoreDNS is still required.

### VPS-DRIFT-01 VPS source differs from git master

- Priority: P0
- Component: VPS
- Status: BLOCKED
- Evidence: VPS differs from master in 34 files, has 9 VPS-only files (acme.ts, branch-qr-host*, gateway-cert*, local-orders*, migrations 034/035); master qr-saas/db/migrations ends at 033
- Remaining: No reproducible build of the production API from git; A deploy from master would drop VPS-only routes and lose columns/tables
- Dependencies: none
- Acceptance: git contains exactly what runs on the VPS; a clean checkout builds the same image
- Next action: Import the VPS-only files into a branch (read-only copy from the VPS), review, merge. Never sync the full tree from master onto the VPS.

### DEP-01 Deployment Manager

- Priority: P2
- Component: POS+VPS
- Status: NOT IMPLEMENTED
- Evidence: No code found. Deployment is manual: docs/maintainers/releases.md, docs/protocols/*, scripts in C:/FloCafe3-QA (outside repo)
- Remaining: Whole feature; Manual VPS deploy plan exists only as a QA note (15-vps-deploy-plan-3.14.19.md)
- Dependencies: VPS-DRIFT-01
- Acceptance: One command applies a reviewed API change with backup and rollback
- Next action: Turn the 3.14.19 deploy plan into a versioned maintainer runbook in docs/maintainers (documentation only first).

### DEP-02 Compatibility Checker

- Priority: P2
- Component: POS+VPS
- Status: NOT IMPLEMENTED
- Evidence: Only qa/reports/QA_RUNTIME_COMPATIBILITY_MATRIX.csv and protocols/SAFE_UPSTREAM_MERGE.md; no runtime checker
- Remaining: POS does not check cloud API version or schema compatibility at pairing time
- Dependencies: CON-01
- Acceptance: POS and VPS report their versions and warn on an unsupported pair
- Next action: Add a version field to the heartbeat and show a mismatch banner in the portal (small, reuses CON-02).

### MON-01 Central POS monitoring dashboard (portal, incidents, live)

- Priority: P1
- Component: VPS
- Status: IMPLEMENTED BUT UNVERIFIED
- Evidence: qr-saas/apps/api/src/{portal,portal-auth,incident-center,control-center,business-live,monitoring,alert_rules}; tables branch_live_snapshots, incidents, alert_rules, portal_*; commit 9916291e; tests portal.test.ts, incident-center.test.ts, monitoring.test.ts passed in the qr-saas run (66 pass, 1 unrelated fail)
- Remaining: Not exercised against live data in this audit; 2 open incidents unread; Netdata is host monitoring only, separate from this
- Dependencies: CON-02
- Acceptance: Owner sees branch online state, last order, print health and incidents
- Next action: Open the portal as owner (test tenant) and read the 2 open incidents.

### SRC-01 Staff Smart Search (POS / Server App)

- Priority: P1
- Component: POS
- Status: DONE
- Evidence: On master and in v3.14.17 and v3.14.19: frontend/src/components/pos/SmartSearchResults.tsx, ProductGrid.tsx, shared/smart-search-dictionary.ts, shared/staff-ordering.ts (flags smartSearch, foodDictionary); e2e staff-smart-search passed (ports 31101-31103) on the dev branch that contains master code
- Remaining: Feature flag smartSearch defaults to false: the shop must switch it on in Settings; PR #27 (feat/staff-smart-search) is still open with conflicts; it carries unported local-gateway paths and the Trusted Devices removal, not the search itself
- Dependencies: none
- Acceptance: Staff finds a dish by abbreviation in POS ordering with the flag on
- Next action: Enable the flag on the pilot POS (YOK-cafe) and test; decide separately whether PR #27 is still needed.

### SRC-02 Customer (guest) Smart Search for Cloud QR

- Priority: P1
- Component: VPS+POS
- Status: DONE
- Evidence: PR #32 merged 9ecd4f64, commit 3c3844a8; VPS API patched 2026-12-15, selector v4, YOK-cafe T1 verified with 6 queries; tests: smart-menu, qr-cloud 94/94, e2e staff-smart-search
- Remaining: No e2e for abbreviation search on the guest page; กุ๊กนพ table links use the earlier variant with global dictionary only; Shop dictionary sync not tested from a real POS; Guest bundle baked from the dev machine flo.db
- Dependencies: VPS-DRIFT-01
- Acceptance: Guest finds dish by abbreviation; shop dictionary sync publishes words
- Next action: After the shop runs 3.14.19, sync the dictionary from POS Settings and test one table.

### SRC-03 Smart search implementations overlap

- Priority: P2
- Component: POS+VPS
- Status: DUPLICATE
- Evidence: shared/smart-search-dictionary.ts reused by guest search (3c3844a8); branch commit 8d473b14 (Server App search), PR #27 (staff search)
- Remaining: Three entry points (staff POS, Server App, guest) share one dictionary but diverge in UI code
- Dependencies: SRC-01
- Acceptance: One dictionary and one matching function across all three
- Next action: Keep shared/smart-search-dictionary.ts as the single matcher; do not add a second.

### UI-01 Vertical Menu / vertical smart toolbar

- Priority: P2
- Component: POS
- Status: DONE
- Evidence: On master and in v3.14.17 and v3.14.19: frontend/src/components/server-app/VerticalSmartToolbar.tsx, shared/staff-ordering.ts (verticalLayout, verticalSmartToolbar, STAFF_MENU_LAYOUTS standard|vertical, defaultLayout)
- Remaining: Flags default off: verticalLayout false, defaultLayout standard (verticalSmartToolbar true); Commits 8d473b14, e01d055f, 8a32c02c exist only on feat/zero-config-network by hash; the remaining delta against master was not itemised
- Dependencies: none
- Acceptance: Staff chooses standard or vertical menu in Preferences
- Next action: Diff master against feat/zero-config-network for server-app files to see what is left, then merge or drop.

### UI-02 Staff Rotation (table assignment by server)

- Priority: P2
- Component: POS
- Status: PARTIALLY IMPLEMENTED
- Evidence: commits 795cf810, 2eb2180a, 1f8134a6 on master; frontend/src/components/tables/TableRotationPlanPanel.tsx
- Remaining: A later rotation fix existed only as uncommitted edits (11 files) in the removed hotfix worktree; kept only as a patch outside the repo; Not re-verified in this audit
- Dependencies: none
- Acceptance: Servers rotate away from day-start tables; assignment follows plan mode
- Next action: Review the saved hotfix patch, then commit the fix on a new branch or drop it.

### UI-04 Table staff owner and backup staff

- Priority: P3
- Component: POS
- Status: DONE
- Evidence: commit 002ac009 on master; frontend/src/components/tables/StaffTablesDialog.tsx (owner and backup_user_id)
- Remaining: A primary table / spare table pairing (table, not staff) has no code
- Dependencies: none
- Acceptance: Each table has an owner and backup staff
- Next action: Clarify whether "main / backup table" means tables or staff; if tables, write the requirement.

### SRC-04 Search by ingredient (raw material)

- Priority: P3
- Component: POS
- Status: PARTIALLY IMPLEMENTED
- Evidence: shared/smart-search-dictionary.ts has an ingredient group (e.g. fish sauce, lime)
- Remaining: No per-product ingredient field is searched; the group only helps the dictionary matcher
- Dependencies: SRC-01
- Acceptance: Typing an ingredient lists dishes that use it
- Next action: Write the requirement (source of ingredient data) before any code.

### UI-03 Standard / Easy Ordering UI

- Priority: P2
- Component: POS
- Status: PARTIALLY IMPLEMENTED
- Evidence: frontend/src/app/server-standalone/page.tsx; branch commits 8a32c02c (standard or vertical choice)
- Remaining: No separate "Easy Ordering" mode found on master; Requirement not defined in the repo
- Dependencies: UI-01
- Acceptance: Defined acceptance for an easy mode (not in repo)
- Next action: Write a one-page requirement before any code.

### CRM-01 Customer analytics and member reports

- Priority: P3
- Component: POS
- Status: IMPLEMENTED BUT UNVERIFIED
- Evidence: commit e19eb840 (member analytics, campaign attribution); commit 7ca68a0a (PostHog analytics)
- Remaining: Not exercised in this audit; PostHog is optional network feature and must stay off offline
- Dependencies: none
- Acceptance: Reports match order data
- Next action: No action until requested.

### CRM-02 CRM / loyalty / smart membership

- Priority: P3
- Component: POS
- Status: PARTIALLY IMPLEMENTED
- Evidence: commits 5a5af794 (points ledger, tiers), 6b48baf5 (smart membership behind switched-off flags), 8a4a9512
- Remaining: Smart membership flags are off by default; no shop uses it
- Dependencies: none
- Acceptance: Flags on: points earn and redeem on a paid bill
- Next action: No action until a shop asks.

### VOI-01 Thai voice ordering (customer or staff speaks an order)

- Priority: P3
- Component: POS
- Status: NOT IMPLEMENTED
- Evidence: Only KDS read-out voice found (ccdd9837, b8e8ccdf); no speech-to-text or voice ordering code
- Remaining: Whole feature
- Dependencies: none
- Acceptance: Requirement not defined
- Next action: Do not start; confirm it is wanted.

### KDS-01 KDS (kitchen display) incl. voice read-out

- Priority: P1
- Component: POS
- Status: DONE
- Evidence: main/kds-server.ts :3002; commits ccdd9837, b8e8ccdf; memory: KDS uses Edge online Thai voice
- Remaining: Voice depends on the Edge online voice; offline fallback is POS voice
- Dependencies: none
- Acceptance: Orders appear and are read out; ready bell plays
- Next action: No action.

### INT-01 Integrations (Google Drive, WhatsApp, cloud reporting)

- Priority: P3
- Component: POS
- Status: IMPLEMENTED BUT UNVERIFIED
- Evidence: docs/architecture/cloud-integrations.md; invariant: optional, must fail gracefully offline
- Remaining: Not exercised in this audit
- Dependencies: none
- Acceptance: Fail gracefully offline
- Next action: No action.

### REL-01 Release 3.14.19 shop rollout

- Priority: P0
- Component: POS
- Status: PARTIALLY IMPLEMENTED
- Evidence: v3.14.19 published; packs kooknop-3.14.19 and pilot-yok-3.14.19 prepared; shop on 3.14.15 schema v169
- Remaining: YOK-cafe pilot not yet run by the user; Shop update not yet done; Test order and KOT check at the shop not done
- Dependencies: UPD-01
- Acceptance: YOK pilot passes; shop updates; one table test order reaches POS and KOT
- Next action: User runs the YOK-cafe pilot, then the shop update.

### OPS-01 Housekeeping

- Priority: P2
- Component: VPS+Dev
- Status: PARTIALLY IMPLEMENTED
- Evidence: container qa-words-v1 still up (route removed); QA GitHub token vm/qa-gh-token.txt (expires 2027-01-10); Docker Desktop started during QA; worktree junction hazards (memory)
- Remaining: Stop qa-words-v1 (needs approval); Revoke the QA token and delete the file; Remove stray worktrees with rmdir on junctions first
- Dependencies: none
- Acceptance: No unused container, token or worktree remains
- Next action: Ask for approval, then clean.
