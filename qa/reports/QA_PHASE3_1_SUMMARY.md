# QA environment result

The Docker API and mock-printer lane is running and passes its environment gate.
See `QA_PHASE3_SUMMARY.md` for the current scope and limitations.

- Static review accepts the inert proposal and internal-only runtime configuration;
  unsafe service, mount, privilege, environment, network and port mutations are rejected.
- Six container startup rejection checks pass before filesystem writes.
- Eight Windows path and junction checks pass using synthetic fixtures.
- Nine disposable Docker infrastructure checks pass and their resources were removed.
- The actual FloCafe runtime passes three health checks, schema 154, SQLite integrity
  and foreign-key validation with five staff roles and fourteen synthetic tables.
- Seven environment smoke checks pass, including manager sign-in and mock-only printing
  through the application printer API.
- Stop/start preserves the prior QA database. Both QA services remain running internally.

No host ports are published. The contained browser runner passes the first five authentication
cases; 199 cases have not run. The Windows desktop lane is pending. The original workbook
hash is unchanged; current case results are in `QA_EXECUTION_RESULTS.json`.
