# Authentication QA batch

Five cases pass. The other 199 master-plan cases have not run.
The original workbook and runtime placement matrix remain unchanged baselines; live results
are recorded in `QA_EXECUTION_RESULTS.json`.

| Case | Result | Observed behavior |
| --- | --- | --- |
| QA-AUTH-001 | PASS | Owner signs in through the POS form, reloads with owner identity restored by `/auth/me`, retains the same store and can read staff administration. |
| QA-AUTH-002 | PASS | Three digits do not submit; the fourth digit starts exactly one server login. The table picker opens in Thai with the day theme. |
| QA-AUTH-003 | PASS | Two active staff with the same code are rejected with `ambiguous_credentials`; no session is stored and orders return 401. |
| QA-AUTH-004 | PASS | Staff disabled by the owner cannot sign in; protected orders return 401 and revisiting POS redirects to login. |
| QA-AUTH-005 | PASS | Logout through the staff profile succeeds; reusing the stale token to read orders returns 401. |

The ambiguous-code fixtures have different names because normal staff administration rejects
the same name/code combination. The sign-in form accepts only the code, so the submitted
credential remains ambiguous. No database bypass was used to manufacture the accounts.

The runner uses repository Playwright 1.65.1 and matching Chromium 159.0.8154.6 inside the
internal QA network. Chromium sandbox startup succeeds and process arguments contain no
`--no-sandbox`. It runs as UID 10001 with a read-only root, no new privileges, no host mounts
or ports, and private shared memory. All capabilities are dropped except `SYS_CHROOT`,
required by the namespace sandbox filesystem jail under the official seccomp profile.
The application and printer containers still drop all capabilities.

The seccomp profile comes from
[Playwright's Docker resources](https://github.com/microsoft/playwright/blob/main/utils/docker/seccomp_profile.json),
following the [non-root sandbox guidance](https://playwright.dev/docs/docker).
Its SHA-256 is pinned in the runner and recorded with the results.

Current evidence: `QA_BROWSER_AUTH_RESULTS.json` contains per-case assertions, runtime
database, runner image, profile hash, screenshot directory and cleanup status. Five screenshots
are retained in that directory. The temporary browser container was removed; its results
volume remains labeled for QA. The two application services remain healthy with schema 154,
integrity `ok` and no foreign-key violations.

Repeat commands:

```powershell
docker --context desktop-linux build -f qa/config/Dockerfile.browser -t flocafe3-qa-browser:auth .
node qa/scripts/browser-runner.cjs --qa
python qa/scripts/execution-report.py
```

Windows desktop, physical devices and the remaining application cases are not covered by
this batch. No confirmed product defect was found in these five cases.
