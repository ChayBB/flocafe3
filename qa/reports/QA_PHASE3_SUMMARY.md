# Phase 3 exit gate

## Docker API and browser environment ready; Windows lane pending

The QA image builds from locked dependencies and an explicit source allowlist. The test
harness initializes a fresh database under `/qa/runtime/run-<id>/appdata/flo.db` in a QA-only
named volume. Fixtures include five staff roles, fourteen tables, a customer, a bilingual
product name, a kitchen station, a manual tender and a mock network printer.
The normal host and desktop databases are not mounted or used.

The application and printer run as UID 10001 with read-only roots, dropped capabilities,
no new privileges and one internal Docker network. The launcher checks actual container
ownership, mounts, environment, network and absence of published ports. Only QA-owned
resources may be reused. All three internal health endpoints pass; SQLite schema 154 has
integrity `ok` and no foreign-key violations.

Seven environment smoke checks pass, including manager sign-in and a real printer API
request captured by the mock. The capture contains 429 print bytes plus status-query bytes.
The application has no IPv4 default route and cannot reach the synthetic external destination.
Stop/start succeeds, preserves the prior QA database and creates a fresh run directory.
Both QA services remain running.

Host port publication did not work on this engine's internal network. The runtime therefore
publishes no ports; host browser preview is unavailable. The contained browser runner passes
the first five authentication cases. Windows desktop, physical printer output, packaged Electron raster
rendering and recovery workflows have not been validated by this environment.

The 204-case workbook is unchanged as a baseline. Live results are five `PASS` and 199
`NOT_RUN`; see `QA_EXECUTION_RESULTS.json` and `QA_AUTH_BATCH_SUMMARY.md`.
See `QA_RUNTIME_RESULTS.json`, `QA_RUNTIME_SMOKE_RESULTS.json`,
`QA_RUNTIME_LIFECYCLE_RESULTS.json` and `QA_RUN_GUIDE.md` for results and commands.
