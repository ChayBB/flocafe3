import csv
import hashlib
from pathlib import Path
from xml.etree import ElementTree as ET
from zipfile import ZipFile


ROOT = Path(__file__).resolve().parents[2]
WORKBOOK = ROOT / "FloCafe3-QA-Master-Test-Plan.xlsx"
EXPECTED_SHA256 = "d8d249fbc529b6cef9796b49e903cb0ff4c4d3dfbde03dff5adf02360e216764"
OUTPUT = ROOT / "qa/reports/QA_RUNTIME_COMPATIBILITY_MATRIX.csv"
XML = {"x": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}

WINDOWS = {
    "QA-REC-004": "Run the supported restore UI and verify the packaged desktop data path.",
    "QA-REC-005": "Exercise corruption rejection through the Windows desktop restore UI.",
    "QA-REC-006": "Check the automatic recovery copy in the isolated Windows user-data directory.",
    "QA-REC-007": "Restore and check the desktop session lifecycle with an isolated companion session.",
    "QA-REC-008": "Upgrade an older supported Windows build and verify migration and relaunch.",
    "QA-REC-009": "Verify desktop process restart across POS, KDS and Server App.",
    "QA-REC-012": "Restore onto a separate Windows installation and time the recovery.",
    "QA-SEC-008": "Verify desktop restore session rotation across companion devices.",
}
HARDWARE = {
    "QA-KDS-012": ("Physical audio; TTS", "Use an isolated speaker-equipped KDS."),
    "QA-PRINT-010": ("Physical receipt printer; Windows printer driver; print spooler", "Verify real feed and cut at the QA bench."),
    "QA-PRINT-011": ("Physical kitchen printers; Windows printer drivers; print spooler", "Use two QA-labeled printers and separate routes."),
    "QA-CASH-008": ("Physical cash drawer; physical printer; Windows printer driver", "Validate drawer pulse on isolated hardware."),
}
MANUAL = {
    "QA-WAITER-010": "Physical iPhone and Safari on a QA-only LAN.",
    "QA-QUICK-011": "Physical phone with portrait and landscape rotation.",
    "QA-QR-012": "Physical iPhone and Android camera scan on QA-only Wi-Fi.",
}
BROWSER_MODULES = {"AUTH", "MENU", "TABLE", "WAITER", "QUICK", "QR", "KDS", "SMART", "REPORT"}


def read_rows():
    with ZipFile(WORKBOOK) as archive:
        shared = ET.fromstring(archive.read("xl/sharedStrings.xml"))
        shared_values = ["".join(item.itertext()) for item in shared]
        sheet = ET.fromstring(archive.read("xl/worksheets/sheet2.xml"))
        for row in sheet.findall("./x:sheetData/x:row", XML):
            values = {}
            for cell in row.findall("x:c", XML):
                column = cell.attrib["r"].rstrip("0123456789")
                if cell.get("t") == "inlineStr":
                    values[column] = "".join(cell.find("x:is", XML).itertext())
                else:
                    value = cell.findtext("x:v", default="", namespaces=XML)
                    values[column] = shared_values[int(value)] if cell.get("t") == "s" else value
            yield values


def classify(case):
    test_id = case["A"]
    module = test_id.split("-")[1]
    scenario = case["E"].lower()
    if test_id in WINDOWS:
        needs = "Windows Electron Desktop; native Windows filesystem and lifecycle"
        if test_id == "QA-REC-008":
            needs += "; Windows installer and upgrade lifecycle"
        return "WINDOWS_VM", needs, WINDOWS[test_id]
    if test_id in HARDWARE:
        return ("HARDWARE_BENCH", *HARDWARE[test_id])
    if test_id in MANUAL:
        return "MANUAL_UAT", "Real mobile browser or camera", MANUAL[test_id]

    needs = ["Backend API or local integration"]
    if module in BROWSER_MODULES or "browser" in case["N"].lower() or "frontend/e2e/" in case["M"]:
        needs.append("Browser automation where UI is exercised")
    if module == "CLOUD" or "connector" in scenario or test_id in {"QA-SEC-006", "QA-SEC-007", "QA-SEC-012"}:
        needs.append("Isolated Cloud Connector or controlled mock")
    if module == "PRINT" or "kot" in scenario or "drawer" in scenario or "reprint" in scenario or "print z" in scenario:
        needs.append("Mock ESC/POS capture")
    if module == "KDS" and any(term in scenario for term in ("speech", "tts", "announcement", "audio")):
        needs.append("Mock or instrumented speech")
    if module == "PAY" or "promptpay" in scenario:
        needs.append("Synthetic tenders or mock payment")
    return "DOCKER", "; ".join(needs), "Primary lane uses isolated Linux services and synthetic data."


def main():
    if hashlib.sha256(WORKBOOK.read_bytes()).hexdigest() != EXPECTED_SHA256:
        raise SystemExit("Unexpected master plan fingerprint")
    header, *cases = read_rows()
    if header.get("A") != "Test ID" or header.get("D") != "Priority" or len(cases) != 204:
        raise SystemExit("Unexpected master plan structure")
    identifiers = {case["A"] for case in cases}
    if len(identifiers) != len(cases) or not WINDOWS.keys() | HARDWARE.keys() | MANUAL.keys() <= identifiers:
        raise SystemExit("Invalid classification IDs")
    rows = []
    for case in cases:
        if case["K"] != "NOT_RUN" or case["D"] not in {"P0", "P1", "P2"}:
            raise SystemExit(f"Unexpected baseline status or priority for {case['A']}")
        lane, capabilities, note = classify(case)
        rows.append((case["A"], case["B"], case["D"], case["E"], lane, capabilities, note, case["K"]))
    with OUTPUT.open("w", newline="", encoding="utf-8-sig") as stream:
        writer = csv.writer(stream)
        writer.writerow(("Test ID", "Module", "Priority", "Scenario", "Primary runtime", "Required capabilities", "Placement rationale", "Status"))
        writer.writerows(rows)
    print({lane: sum(row[4] == lane for row in rows) for lane in ("DOCKER", "WINDOWS_VM", "HARDWARE_BENCH", "MANUAL_UAT")})


if __name__ == "__main__":
    main()
