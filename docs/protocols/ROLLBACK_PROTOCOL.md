# Upstream integration rollback

Follow the [authoritative protocol](SAFE_UPSTREAM_MERGE.md).

Use `rollback-integration.ps1 -RunId <run>` to preview the quarantine path.
After explicit run-bound approval, add `-Apply -Approval <record>`. The script
renames the isolated clone to a sibling suffixed `-quarantine`. It preserves
conflicts, files, and backups. It refuses a missing workspace record, changed
branch or HEAD, and a target that already exists.

If a workspace failed before its identity was recorded, keep it quarantined in
place until a human validates it. The recovery operator can reconstruct a
checkout in another approved location by restoring the history bundle, writing
each staged blob back with `git hash-object -w --no-filters`, and restoring the
saved index and working files. Check the original branch, HEAD, index, status,
and hashes against the plan in a disposable clone. Restore database backups only
under the existing disaster recovery procedure and explicit authorization.
This workflow never changes the production checkout or restores its databases.
