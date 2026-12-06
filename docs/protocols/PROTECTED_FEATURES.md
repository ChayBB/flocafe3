# Protected upstream features

Revalidate this inventory against the approved baseline for each run. Follow
the [authoritative protocol](SAFE_UPSTREAM_MERGE.md). File presence identifies
a review target and does not establish full feature coverage.

| Capability | Starting source evidence |
| --- | --- |
| QR Ordering and cloud connector | [Table QR API](../../qr-saas/apps/api/src/pos-table-qr.ts), [POS connector](../../main/services/qr-cloud/connector.ts) |
| OrderFlow, persistent outbox, ACK and retry | [Order delivery](../../main/services/qr-cloud/order-delivery.ts), [event outbox](../../main/services/qr-cloud/event-outbox.ts) |
| Local API, offline and hybrid runtime | [Express entry point](../../main/server.ts), [cloud-integration contracts](../architecture/cloud-integrations.md) |
| Tenant scoping and bill payment gate | [Connector auth](../../qr-saas/apps/api/src/connector-auth.ts), [payment gate migration](../../qr-saas/db/migrations/010_table_bill_payment_gate.sql) |
| POS PromptPay receipt QR | [PromptPay payload](../../main/lib/promptpay.ts), [thermal printer](../../main/printers/thermal.ts) |
| Payment methods, cashier accountability and day closing | [Payment methods](../../main/routes/payment-methods.ts), [cash sessions](../../main/routes/cash-sessions.ts), [day-close guards](../../main/services/cash-day-close-guards.ts) |
| KDS, Thai speech, KOT and receipt printing | [KDS server](../../main/kds-server.ts), [speech](../../main/services/kds-speech.ts), [KOT actions](../../main/services/kds-kot-actions.ts), [receipt implementation](../../main/services/receipt.ts) |
| Quick Order and Smart Menu | [Quick Order route](../../main/routes/quick-order.ts), [Smart Menu service](../../main/services/smart-menu.ts) |
| Staff/table planning and membership | [Table staff plans](../../main/services/table-staff-plans.ts), [membership](../../main/services/marketing/members.ts) |
| Existing UI and Thai translations | [Frontend architecture](../architecture/frontend.md), [Thai messages](../../frontend/src/lib/i18n/messages/th.json) |

During discovery, establish the exact PromptPay provider, printer margins,
staff scheduling and FloConnect contracts from their active entry points. Record
external boundaries or absent coverage explicitly. Compare the local and
upstream behavior, including customizations beyond this initial inventory.
