# Upstream runtime isolation

Follow the [authoritative protocol](SAFE_UPSTREAM_MERGE.md).

## Native Isolated QA Environment

Native QA is the default for routine testing. It shares the host kernel and
depends on effective account permissions and host network policy. Use a
dedicated non-administrator `FloCafeQA` account. Before running candidate code,
record effective read and write denials under that account for the protected
checkout, live database, production settings, credentials and backup vault.
Keep the account outside privileged groups. Effective read or write access for
the QA account on any protected path blocks native QA; wide inherited grants on
the protected checkout are acceptable only while an explicit effective denial
for the QA account is verified. Production ACL changes require separate
approval.

Run `preflight.ps1 -RuntimePreflight -RunId <run>` to inspect canonical paths,
account resolution and current listeners. Keep source within the approved
integration root and test data under `C:\Project\FloCafe3-TestData`. Put
run-scoped runtime state under `C:\FloCafe3-QA\<run>`. Use the application
overrides `FLO_E2E_DB_PATH` and `FLO_E2E_USER_DATA_DIR` and isolated settings,
logs, temp, build and package cache paths. Use TCP 3301 for the API (`PORT`),
3302 for the gateway (`GATEWAY_PORT`), 3303 for KDS (`KDS_PORT`), and 3304
for Server App (`SERVER_APP_PORT`). The gateway supports `GATEWAY_BIND`;
check other listeners before launch. Reject collisions and exposed listeners
unless host network controls demonstrably isolate them. Never stop a live POS.

A reviewed launch configuration must use synthetic credentials, mock cloud,
printer, payment, messaging, notification and webhook services, and verified
outbound restrictions applied to the actual QA account and child processes.
Verify that enrollment, production synchronization, auto-update and remote
diagnostics cannot run. Review commands and startup scripts before execution.
Folder separation, environment flags and a manually populated PASS field do
not establish isolation. Retain independent probe transcripts and effective
policy evidence for Gate D review. Run only the exact reviewed candidate, test
inputs and launch configuration. Recheck access and listeners before execution.

Native mode covers code review, type checking, builds and routine automated QA
with mocked services and isolated test databases. Run installers, updates,
privileged or system-wide operations, untrusted executables and destructive
security tests only on a separately approved isolated test machine or guest.

## Windows Sandbox

Use `-Provider windows-sandbox -SandboxConfig <path>`. The verifier accepts an offline Windows Sandbox definition in the run's
test-data directory. Set networking, vGPU, audio input, video input, printer
redirection and clipboard redirection to `Disable`, and set `ProtectedClient`
to `Enable`. Map only the run's `input` directory read-only to
`C:\FloCafeInputs`. Use the XML element names enforced by
`verify-runtime-isolation.ps1`. Do not include a logon command or additional
mounts. Keep the input root limited to a reviewed export of the exact candidate,
synthetic or sanitized fixtures, and reviewed offline dependencies. Do not map
the Git checkout, package caches, credentials, real data or host settings.

After the verifier passes, launch the exact checked definition and copy inputs
to a guest-local directory. Use guest-local Electron user-data, SQLite, POS
settings, logs, temp and build output. Bind API, gateway and KDS to guest-local
addresses and use only synthetic endpoints, connector credentials and printer
fixtures. Disable production sync and auto-update in the guest. Test cloud
contracts against guest-local fixtures. Confirm sandbox launch and live endpoint
isolation before starting the integration application. If Windows Sandbox is
unavailable or any boundary cannot be verified, mark that provider BLOCKED.

The verifier checks the definition and bound input hashes. Record evidence
from the actual guest for the run before sign-off. Stop when a configuration or
input changes and repeat the approval.

## Offline virtual machine

Use `-Provider virtual-machine -ProviderEvidence <path>`. Use a dedicated guest
with networking disconnected, no shared clipboard, disks, host folders or
printer passthrough, and synthetic local data. Transfer reviewed inputs through
a read-only export and record effective guest and host configuration checks.

## Provider evidence

For Native or VM mode, put the evidence JSON and transcript files under the
run's test-data directory. The JSON includes `provider`, `run_id`,
`candidate_tree`, `reviewer`, and for Native `account_sid`. Each entry of
`checks` contains `status`, vault-independent run-relative `artifact`, and its
uppercase `sha256`. Use the check keys in `scripts/isolation-providers.ps1`.
An independent reviewer verifies that each transcript came from the intended
account or guest on this candidate. The wrapper binds the reviewed evidence
to the candidate tree and explicit Gate D approval. For Native it also checks
host prerequisites. The check does not install or change host security rules.
Run with `-PlanOnly` to obtain the proof hash before final approval.
