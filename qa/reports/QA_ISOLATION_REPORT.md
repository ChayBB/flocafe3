# Phase 3 production isolation

Environment `flocafe3-phase3-20261128` remains blocked before application startup.

## Protected resources

| Resource | Sanitized identifier |
| --- | --- |
| Desktop and developer databases | Packaged Electron `userData/flo.db`, repository-root `flo.db`, corresponding `-wal` and `-shm` files, initialization markers and backups |
| Host data and settings | Live Electron profile, logs, browser storage, SQLite settings, configuration files and credential stores |
| API and KDS | FloCafe API, KDS and Server App using standard local ports 3001, 3002 and 3003, plus any overrides, published origins or LAN clients |
| Cloud and infrastructure | Production Cloud Connector, external QR service, relay, staging and production tenants, and any restaurant VPS or tunnel |
| Credentials and notifications | Staff credentials, JWTs, cloud tokens, payment identifiers, Google Drive credentials, and WhatsApp sessions and customer contacts |
| Real devices and money | Installed, USB and network printers and queues, live KDS stations, physical cash drawers, provider endpoints and PromptPay recipients |
| Processes | Existing POS, KDS, Connector and related processes regardless of name or port |

No discovered production resource was opened, connected to, modified, restarted or stopped.
Network address details and credential values were not collected. A named staging endpoint
was not verified and is treated as external.

## Blocking evidence

- `main/server.ts:460`, `main/kds-server.ts:1305` and `main/server-app.ts:1522` listen on
  `0.0.0.0`. A loopback client URL does not limit inbound binding.
- `tests/e2e-server.cjs:23` creates an OS temporary directory and uses an Electron stub. It
  does not prove canonical containment in a designated runtime root or reject filesystem
  aliases, symlinks and Windows junctions along that path.
- The reviewed harness does not enforce an outbound allowlist, restrict access to host print
  transports or launch with a verified clean process environment. Optional-network flags are
  narrower than these requirements.
- The Docker CLI returned a local engine connection failure. No verified isolated guest or
  equivalent containment boundary was available.

The proposed remediation is a dedicated sandbox with no production network route or host printer
access and a QA-only launcher that validates canonical runtime paths, reserves the expected
ports and tracks its own processes. If the approved containment relies on hooks in the existing
startup path, approval is required before adding those hooks.
