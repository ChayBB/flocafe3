# Upstream approval gates

The [authoritative protocol](SAFE_UPSTREAM_MERGE.md) defines the order. The human
operator confirms each scope. The operator records the approval from the actual
user message in an access-controlled file. The scripts do not create approvals or
authenticate an identity behind JSON. Restrict write access to the vault and
approval records to authorized operators.

Each JSON record has string fields `gate`, `scope`, `run_id`, `local_sha`,
`upstream_sha`, `plan_hash`, `evidence_hash` and `user_reference`. Use uppercase
`Get-FileHash` SHA-256 values. The exact plan file is bound to every approval.

| Gate | Scope | Evidence binding |
| --- | --- | --- |
| A | `backup` | Empty string. User approves assessment, backup scope and pinned input. |
| B | `prepare` | SHA-256 of the verified `backup.json`. User approves the reviewed overlay and isolated snapshot commit. |
| C | `integrate` | `Fingerprint @($backupHash,$workspaceHash)` of the verified backup and workspace records. |
| D | `resolve-conflicts` | SHA-256 of `conflicts.json`. Record approved high-risk resolutions and migration approach before editing. |
| D | `conflicts-and-migrations` | Review high-risk resolutions before editing and approve the resulting tree plus sandbox input proof before building. |
| E | `release-candidate` | SHA-256 of the QA evidence file. |
| F | `production-deployment` | Separate authorization and deployment procedure. The skill never executes F. |
| ROLLBACK | `quarantine` | SHA-256 of `workspace.json`. |

For composite evidence use `Fingerprint` from `scripts/common.ps1` in a fresh
PowerShell process. Gate D's final proof depends on the selected isolation
provider. For Windows Sandbox it is
`Fingerprint @($candidateTree,$sandboxConfigHash,$reviewedInputs)`, where
`reviewedInputs` is the ordered map produced by the sandbox check. For the
Native QA and offline VM providers it is
`Fingerprint @($candidateTree,$provider,$providerEvidence)`, where
`providerEvidence` is the ordered map of the reviewed evidence record hash and
its artifact hashes. Run the check in plan mode to review the proof before
recording the final approval.
Bind both the initial resolution permission and the final proof to the same
run and pinned SHAs. Repeat approval after a changed scope or relevant input.

Database evidence JSON has `plan_hash`, `result` (`PASS`), `scope` and
`recovery_evidence`. For `scope: "none"`, provide evidence that no database
is in scope. Otherwise add an `artifacts` object mapping vault-relative paths
to uppercase SHA-256 hashes of the verified database backups. QA JSON has `run_id`, `local_sha`, `upstream_sha`,
`integration_tree` and a `checks` object mapping each report key to an object
with `status` and `evidence`. Retain the supporting command results and links in
the vault. A missing or failed check keeps the release blocked.
