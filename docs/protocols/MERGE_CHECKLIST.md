# Upstream merge checklist

Follow the [authoritative protocol](SAFE_UPSTREAM_MERGE.md).

- [ ] Preflight and compare the current stable release with upstream default branch.
- [ ] Record local customizations, common ancestor, risk and recommended pinned SHA.
- [ ] Record Gate A and verify recoverable history, index, files and database backups.
- [ ] Record Gate B and reproduce the reviewed overlay in an independent clone.
- [ ] Record Gate C and merge the pinned commit. Review conflicts individually.
- [ ] Bind Gate D to conflict decisions, migration plan and evidence from the selected isolation provider.
- [ ] Compare baseline and candidate using identical synthetic data and configuration.
- [ ] Record build, migration, offline, QR, retry, duplicate prevention, KDS, printer,
  cashier, payment, FloConnect, local feature and performance evidence.
- [ ] Verify original source, staging area, configuration and database access boundaries.
- [ ] Record rollback plan, remaining blockers and Gate E decision. Stop before release.
