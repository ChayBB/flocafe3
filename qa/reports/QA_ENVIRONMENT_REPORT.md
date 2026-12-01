# Phase 3 environment discovery

Environment identifier `flocafe3-phase3-20261128`. Local branch `master`, commit
`ad05d91c72b5159d70b45d5723c868b0dfb452ca`, application version `3.14.1`.
The baseline includes pre-existing working-tree changes in orders, QR, Cloud Connector,
Quick Order, menu settings, tests, documentation and a test screenshot. They were left in place.
The public FloCafe upstream is a reference. Runtime findings here come from the local checkout.

## Verified configuration and entry points

| Area | Evidence from local source |
| --- | --- |
| Desktop startup | `main/index.ts` uses Electron and supports `FLO_E2E_USER_DATA_DIR` for its E2E override. Its optional-network switch is `FLO_E2E_SKIP_OPTIONAL_NETWORK` and gates selected startup operations. |
| SQLite | `main/db.ts:624` resolves `flo.db` under packaged Electron `userData` or the repository root for an unpackaged run. Backups and the initialization marker use `userData`. A repository-root `flo.db` name was present. Its contents were not accessed. |
| Browser test bootstrap | `frontend/playwright.config.ts` launches `tests/e2e-server.cjs`. The bootstrap stubs Electron `userData` with an OS temporary directory and calls `initDatabase` before seeding synthetic records. Its temporary directory is not an approved QA runtime path. |
| Origins and bindings | `tests/e2e-urls.cjs` validates loopback client origins. The bootstrap sets `PORT`, `KDS_PORT` and `SERVER_APP_PORT`. All three servers bind to `0.0.0.0`. They expose `/api/health`. |
| Notifications | The browser harness sets `FLO_WHATSAPP_SOCKET_DISABLED=1` and `FLO_MATRIX_OFFLINE=1`. These gates apply to application features and do not enforce a process-wide network allowlist. |
| Cloud Connector | `main/services/qr-cloud/config.ts` uses persisted settings including `qr_cloud_enabled`, `qr_cloud_url`, `qr_cloud_auto_start` and a stored connector credential slot. A production or staging URL was not resolved or probed. |
| Printer | `main/printers` includes real network and host printer transports. `tests/helpers/fake-escpos-printer.ts` can capture output on loopback. The browser bootstrap does not require it as the only available transport. |
| Payment | `main/routes/payment-methods.ts` builds PromptPay payloads from configured accounts. A QA fixture must disable real account targets and use only synthetic tender records or an approved mock. |
| Logs | Desktop file logging is provided by `electron-log` in `main/index.ts`. The reviewed standalone harness does not establish a mandatory Phase 3 log root. |

Discovery used repository reads, process names, a filtered TCP listener snapshot, an environment
name check without values, and a local Docker engine availability check. The filtered snapshot
showed no matching listeners on the normal, existing E2E or proposed QA ports and no matching
FloCafe, Electron or Node process was reported by the process-name filter. These are point-in-time
observations, not a port reservation or proof about other hosts or sessions. Docker's CLI was present
but the local Linux engine pipe was unavailable.

No QA database was opened or created. Actual QA ports and PIDs are empty. Schema version,
`integrity_check`, foreign-key validation, write confinement, startup, health, shutdown and reset
were not run. See the isolation report for the blocking conditions.
