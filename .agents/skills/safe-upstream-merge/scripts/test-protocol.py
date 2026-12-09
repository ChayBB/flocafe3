"""Run the wrappers in disposable synthetic Git repositories on Windows."""
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest


SCRIPTS = Path(__file__).resolve().parent
PWSH = shutil.which("pwsh") or shutil.which("powershell")


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest().upper()


def fingerprint(value):
    return hashlib.sha256(json.dumps(value, separators=(",", ":")).encode()).hexdigest().upper()


class ProtocolTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="flo-merge-test-")
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.source = self.root / "protected"
        self.upstream = self.root / "upstream-origin"
        self.vault = self.root / "backups"
        self.integration = self.root / "integration"
        for directory in (self.source, self.vault, self.integration):
            directory.mkdir()
        self.test_data = self.root / "test-data"
        self.scripts = self.root / "skill" / "scripts"
        self.scripts.mkdir(parents=True)
        for file in SCRIPTS.glob("*.ps1"):
            shutil.copy2(file, self.scripts)
        policy = json.loads((SCRIPTS.parent / "policy.json").read_text())
        policy.update(
            protected_repository=str(self.source),
            allowed_integration_root=str(self.integration),
            backup_root=str(self.vault),
            test_data_root=str(self.test_data),
        )
        self.write_json(self.scripts.parent / "policy.json", policy)
        # Redirect only transport in the fixture. No external repository is contacted.
        create = self.scripts / "create-integration-workspace.ps1"
        create.write_text(
            create.read_text().replace("$policy.upstream_repository,$run.upstream",
                                       f"'{self.upstream.as_posix()}',$run.upstream"),
            encoding="utf-8",
        )
        self.git(self.source, "init", "-b", "main")
        self.write(self.source / "order.txt", "base\n")
        self.write(self.source / ".gitignore", "private.cfg\n")
        self.git(self.source, "add", ".")
        self.commit(self.source, "base")
        self.git(self.root, "clone", "--", str(self.source), str(self.upstream))
        self.write(self.upstream / "order.txt", "upstream\n")
        self.git(self.upstream, "add", "order.txt")
        self.commit(self.upstream, "upstream")
        self.sha = self.git(self.upstream, "rev-parse", "HEAD")
        self.write(self.source / "order.txt", "staged\n")
        self.git(self.source, "add", "order.txt")
        self.write(self.source / "order.txt", "local worktree\n")
        self.write(self.source / "custom.txt", "custom untracked\n")
        self.write(self.source / "private.cfg", "ignored fixture\n")
        self.run_id = "20261206t120000z-fixture"
        self.run_dir = self.vault / self.run_id
        self.plan_file = self.vault / "reviewed.json"

    def write(self, path, content):
        path.write_text(content, encoding="utf-8")

    def write_json(self, path, value):
        self.write(path, json.dumps(value))
        return path

    def git(self, repo, *args):
        result = subprocess.run(
            ["git", "-C", str(repo), *args], capture_output=True, text=True, encoding="utf-8"
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        return result.stdout.strip()

    def commit(self, repo, message):
        self.git(repo, "-c", "user.name=Fixture", "-c", "user.email=fixture@localhost",
                 "-c", "commit.gpgSign=false", "commit", "-m", message)

    def script(self, name, *args, error=None):
        command = [PWSH, "-NoProfile", "-File", str(self.scripts / f"{name}.ps1")]
        result = subprocess.run(
            [*command, *map(str, args)],
            capture_output=True, text=True, encoding="utf-8",
        )
        output = result.stdout + result.stderr
        if error is None:
            self.assertEqual(result.returncode, 0, output)
        else:
            self.assertNotEqual(result.returncode, 0, output)
            self.assertIn(error, output)
        return result.stdout.strip()

    def approval(self, gate, scope, evidence="", **overrides):
        return self.write_json(self.vault / f"{gate}.json", {
            "gate": gate, "scope": scope, "run_id": self.run_id,
            "local_sha": self.plan["baseline"]["head"], "upstream_sha": self.sha,
            "plan_hash": digest(self.plan_file), "evidence_hash": evidence,
            "user_reference": "synthetic approval in isolated protocol fixture", **overrides,
        })

    def prepare_backup(self):
        plan = self.script("preflight", "-RunId", self.run_id, "-UpstreamSha", self.sha,
                           "-IncludeIgnored", "private.cfg")
        self.write(self.plan_file, plan)
        self.plan = json.loads(plan)
        approval = self.approval("A", "backup")
        db = self.write_json(self.vault / "db.json", {
            "plan_hash": digest(self.plan_file), "result": "PASS",
            "scope": "none", "recovery_evidence": "synthetic repo without a database",
        })
        self.script("backup-local", "-PlanPath", self.plan_file, "-Approval", approval,
                    "-DatabaseEvidence", db)

    def prepare_workspace(self):
        self.prepare_backup()
        approval = self.approval("B", "prepare", digest(self.run_dir / "backup.json"))
        self.script("create-integration-workspace", "-RunId", self.run_id, "-Approval", approval)
        return self.integration / self.run_id

    def test_backup_and_tamper_detection(self):
        self.prepare_backup()
        backup = self.run_dir / "files"
        self.assertEqual((backup / "custom.txt").read_bytes(), (self.source / "custom.txt").read_bytes())
        self.assertEqual((backup / "private.cfg").read_bytes(), (self.source / "private.cfg").read_bytes())
        self.assertEqual((backup / "order.txt").read_bytes(), (self.source / "order.txt").read_bytes())
        self.assertEqual(digest(self.run_dir / "git-index"), digest(self.source / ".git/index"))
        self.assertTrue(any((self.run_dir / "staged-objects").iterdir()))
        self.write(backup / "custom.txt", "tampered")
        approval = self.approval("B", "prepare", digest(self.run_dir / "backup.json"))
        self.script("create-integration-workspace", "-RunId", self.run_id, "-Approval", approval,
                    error="Backup file mismatch")
        self.assertFalse((self.integration / self.run_id).exists())

    def test_merge_guards_conflict_and_quarantine(self):
        repo = self.prepare_workspace()
        self.assertTrue((repo / "custom.txt").is_file())
        self.assertFalse((repo / "private.cfg").exists())
        backup = digest(self.run_dir / "backup.json")
        workspace = digest(self.run_dir / "workspace.json")
        self.script("invoke-safe-merge", "-RunId", self.run_id)
        self.assertFalse((repo / ".git/MERGE_HEAD").exists())
        self.script("invoke-safe-merge", "-RunId", self.run_id, "-Mode", "Approved",
                    error="Missing approval")
        approval = self.approval("C", "integrate", fingerprint([backup, workspace]),
                                 upstream_sha="0" * 40)
        self.script("invoke-safe-merge", "-RunId", self.run_id, "-Mode", "Approved",
                    "-Approval", approval, error="stale approval")
        approval = self.approval("C", "integrate", fingerprint([backup, workspace]))
        self.script("invoke-safe-merge", "-RunId", self.run_id, "-Mode", "Approved",
                    "-Approval", approval, error="Merge conflicts recorded")
        conflict = json.loads((self.run_dir / "conflicts.json").read_text())
        self.assertEqual(conflict["unresolved"], ["order.txt"])
        self.script("verify-runtime-isolation", "-RunId", self.run_id, "-SandboxConfig",
                    self.test_data / "unsafe.wsb", "-PlanOnly", error="Resolve conflicts")
        self.script("assert-safe-workspace", "-RunId", self.run_id, "-ResolveConflicts",
                    error="Missing approval")
        approval = self.approval("D", "resolve-conflicts", digest(self.run_dir / "conflicts.json"))
        self.script("assert-safe-workspace", "-RunId", self.run_id, "-ResolveConflicts",
                    "-Approval", approval)
        self.write(repo / "order.txt", "reviewed resolution\n")
        self.git(repo, "add", "order.txt")
        runtime = self.test_data / self.run_id
        runtime.mkdir(parents=True)
        config = runtime / "unsafe.wsb"
        self.write(config, "<Configuration><Networking>Enable</Networking></Configuration>")
        self.script("verify-runtime-isolation", "-RunId", self.run_id, "-SandboxConfig", config,
                    "-PlanOnly", error="Unexpected sandbox options")
        self.script("verify-original-integrity", "-RunId", self.run_id)
        report = json.loads(self.script("generate-merge-report", "-RunId", self.run_id))
        self.assertEqual(report["release_readiness"], "BLOCKED")
        self.script("rollback-integration", "-RunId", self.run_id)
        self.assertTrue(repo.exists())
        approval = self.approval("ROLLBACK", "quarantine", workspace)
        self.script("rollback-integration", "-RunId", self.run_id, "-Apply", "-Approval", approval)
        self.assertFalse(repo.exists())
        self.assertTrue((self.integration / (self.run_id + "-quarantine")).is_dir())
        self.script("verify-original-integrity", "-RunId", self.run_id)

    def resolve_conflicts(self):
        repo = self.prepare_workspace()
        self.script("invoke-safe-merge", "-RunId", self.run_id)
        approval = self.approval("C", "integrate", fingerprint([digest(self.run_dir / "backup.json"),
                                                                digest(self.run_dir / "workspace.json")]))
        self.script("invoke-safe-merge", "-RunId", self.run_id, "-Mode", "Approved",
                    "-Approval", approval, error="Merge conflicts recorded")
        approval = self.approval("D", "resolve-conflicts", digest(self.run_dir / "conflicts.json"))
        self.script("assert-safe-workspace", "-RunId", self.run_id, "-ResolveConflicts",
                    "-Approval", approval)
        self.write(repo / "order.txt", "reviewed resolution\n")
        self.git(repo, "add", "order.txt")
        return repo

    def native_evidence(self, repo, provider, tree=None):
        runtime = self.test_data / self.run_id
        runtime.mkdir(parents=True, exist_ok=True)
        keys = ["workspace", "database", "user-data", "environment", "ports", "filesystem", "network",
                "printer-mock", "payment-mock", "side-effects", "startup-scripts"]
        keys.append("effective-non-admin-account" if provider == "native-isolated-qa"
                    else "offline-guest-no-host-integration")
        checks = {}
        for key in keys:
            rel = f"artifacts/{key}.txt"
            path = runtime / rel
            path.parent.mkdir(parents=True, exist_ok=True)
            self.write(path, f"pass {key}\n")
            checks[key] = {"status": "PASS", "artifact": rel, "sha256": digest(path)}
        record = {
            "provider": provider, "run_id": self.run_id,
            "candidate_tree": tree if tree else self.git(repo, "write-tree"),
            "reviewer": "synthetic reviewer in isolated protocol fixture",
            "account_sid": "S-1-5-21-1004336348-1380448595-2341474138-1017", "checks": checks,
        }
        return self.write_json(runtime / "provider-evidence.json", record), runtime

    def test_native_isolation_evidence_gates(self):
        repo = self.resolve_conflicts()
        self.script("verify-runtime-isolation", "-RunId", self.run_id, "-Provider",
                    "native-isolated-qa", "-PlanOnly",
                    error="requires independently reviewed isolation evidence")
        evidence, runtime = self.native_evidence(repo, "native-isolated-qa", tree="0" * 40)
        self.script("verify-runtime-isolation", "-RunId", self.run_id, "-Provider",
                    "native-isolated-qa", "-ProviderEvidence", evidence, "-PlanOnly",
                    error="Wrong provider evidence")
        # The fixture host has no FloCafeQA account, so the native preflight must block.
        self.write(runtime / "provider-evidence.json", json.dumps({
            **json.loads(Path(evidence).read_text(encoding="utf-8")),
            "candidate_tree": self.git(repo, "write-tree"),
        }))
        self.script("verify-runtime-isolation", "-RunId", self.run_id, "-Provider",
                    "native-isolated-qa", "-ProviderEvidence", evidence, "-PlanOnly",
                    error="BLOCKED: native account")

    def test_provider_evidence_positive_path(self):
        repo = self.resolve_conflicts()
        evidence, runtime = self.native_evidence(repo, "virtual-machine")
        output = self.script("verify-runtime-isolation", "-RunId", self.run_id, "-Provider",
                             "virtual-machine", "-ProviderEvidence", evidence, "-PlanOnly")
        self.assertIn("evidence_hash", output)
        self.write(runtime / "artifacts" / "network.txt", "tampered\n")
        self.script("verify-runtime-isolation", "-RunId", self.run_id, "-Provider",
                    "virtual-machine", "-ProviderEvidence", evidence, "-PlanOnly",
                    error="Isolation artifact changed")
        self.write(runtime / "artifacts" / "network.txt", "pass network\n")
        record = json.loads(Path(evidence).read_text(encoding="utf-8"))
        del record["checks"]["offline-guest-no-host-integration"]
        self.write(runtime / "provider-evidence.json", json.dumps(record))
        self.script("verify-runtime-isolation", "-RunId", self.run_id, "-Provider",
                    "virtual-machine", "-ProviderEvidence", evidence, "-PlanOnly",
                    error="missing isolation evidence")

    def test_protocol_amendment_continues_run(self):
        self.prepare_backup()
        self.script("verify-original-integrity", "-RunId", self.run_id)
        docs = self.source / "docs" / "protocols"
        docs.mkdir(parents=True)
        notes = docs / "NOTES.md"
        self.write(notes, "amended protocol note\n")
        self.script("verify-original-integrity", "-RunId", self.run_id,
                    error="differs from approved baseline")
        policy_file = self.scripts.parent / "policy.json"

        def amendment(record_policy_hash):
            return self.write_json(self.run_dir / "protocol-amendment.json", {
                "run_id": self.run_id,
                "plan_hash": digest(self.run_dir / "plan.json"),
                "prior_policy_hash": self.plan["policy_hash"],
                "policy_hash": record_policy_hash,
                "user_reference": "synthetic amendment in isolated protocol fixture",
                "files": {"docs/protocols/NOTES.md": digest(notes)},
            })

        amendment(digest(policy_file))
        self.script("verify-original-integrity", "-RunId", self.run_id)
        (self.run_dir / "protocol-amendment.json").unlink()
        self.script("verify-original-integrity", "-RunId", self.run_id,
                    error="differs from approved baseline")
        policy = json.loads(policy_file.read_text(encoding="utf-8"))
        policy["forbidden_operations"].append("synthetic forbidden operation")
        self.write_json(policy_file, policy)
        self.script("verify-original-integrity", "-RunId", self.run_id, error="Stale run")
        amendment(digest(policy_file))
        self.script("verify-original-integrity", "-RunId", self.run_id)

    def test_reject_traversal_overlap_and_junction(self):
        self.script("preflight", "-RunId", "../protected", "-UpstreamSha", self.sha,
                    error="Invalid run id")
        policy_file = self.scripts.parent / "policy.json"
        policy = json.loads(policy_file.read_text())
        policy["allowed_integration_root"] = str(self.source)
        self.write_json(policy_file, policy)
        self.script("preflight", error="Policy roots overlap")
        junction = self.root / "junction"
        subprocess.run(["cmd", "/c", "mklink", "/J", str(junction), str(self.source)],
                       check=True, capture_output=True)
        self.addCleanup(junction.rmdir)
        policy["allowed_integration_root"] = str(junction)
        self.write_json(policy_file, policy)
        self.script("preflight", error="Reparse point")
        link = self.root / "symlink"
        try:
            link.symlink_to(self.source, target_is_directory=True)
        except OSError as exc:
            if getattr(exc, "winerror", None) != 1314:
                raise
        else:
            self.addCleanup(link.rmdir)
            policy["allowed_integration_root"] = str(link)
            self.write_json(policy_file, policy)
            self.script("preflight", error="Reparse point")

    def test_original_change_blocks_plan(self):
        self.prepare_backup()
        self.write(self.source / "custom.txt", "changed outside the protocol")
        self.script("verify-original-integrity", "-RunId", self.run_id,
                    error="differs from approved baseline")


if __name__ == "__main__":
    unittest.main(verbosity=2)
