import hashlib
import json
import runpy
from collections import Counter
from pathlib import Path

root = Path(__file__).resolve().parents[2]
plan = root / "FloCafe3-QA-Master-Test-Plan.xlsx"
fingerprint = hashlib.sha256(plan.read_bytes()).hexdigest()
expected = "d8d249fbc529b6cef9796b49e903cb0ff4c4d3dfbde03dff5adf02360e216764"
if fingerprint != expected:
    raise SystemExit("Master plan changed; review case mapping before recording results")
reader = runpy.run_path(str(root / "qa/scripts/runtime-matrix.py"))["read_rows"]
rows = list(reader())[1:]
if len(rows) != 204 or len({row["A"] for row in rows}) != 204:
    raise SystemExit("Unexpected master case catalog")
batch_path = root / "qa/reports/QA_BROWSER_AUTH_RESULTS.json"
batch = json.loads(batch_path.read_text(encoding="utf-8-sig"))
actuals = {case["id"]: case for case in batch["cases"]}
if len(actuals) != len(batch["cases"]) or not actuals.keys() <= {row["A"] for row in rows}:
    raise SystemExit("Unknown or duplicate executed case IDs")
if any(case["status"] not in {"PASS", "FAIL", "BLOCKED"} for case in actuals.values()):
    raise SystemExit("Unexpected case result")
cases = []
for row in rows:
    entry = {"id": row["A"], "module": row["B"], "priority": row["D"],
             "scenario": row["E"], "expected": row["I"], "status": "NOT_RUN"}
    if row["A"] in actuals:
        entry.update(actuals[row["A"]])
        entry["evidence"] = "qa/reports/QA_BROWSER_AUTH_RESULTS.json"
        entry["runtimeDatabase"] = batch["runtimeDatabase"]
    cases.append(entry)
result = {"planSha256": fingerprint, "planModified": False,
          "counts": dict(Counter(case["status"] for case in cases)), "cases": cases}
(root / "qa/reports/QA_EXECUTION_RESULTS.json").write_text(
    json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
print(json.dumps(result["counts"]))
