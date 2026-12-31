"""Local fail-closed checks for publication gates, using only synthetic records."""
import hashlib
import json
from pathlib import Path
import runpy
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
DESKTOP = runpy.run_path(str(ROOT / "desktop/package.py"))
GATE = runpy.run_path(str(ROOT / "scripts/release-review"))
INVENTORY = runpy.run_path(str(ROOT / "scripts/release-inventory"))
VERSION = json.loads((ROOT / "desktop/package.json").read_text())["version"]
GITHUB = "https://github.com/xvautier/bymyself-ai"


class ReleaseTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory(prefix="release-gate-")
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)

    def fixture(self, platform):
        file = self.root / f"bymyself.ai-{platform.title()}-x64.zip"
        prefix = "bymyself.ai/" + ("runtime/" if platform == "windows" else "")
        with ZipFile(file, "x") as archive:
            archive.writestr(prefix + "resources/app/package.json", json.dumps({"version": VERSION}))
            archive.writestr(prefix + "resources/app/app.html", "synthetic HTML")
        record = {key: True for key in DESKTOP["REQUIRED_CHECKS"]}
        record["kernelSocketsBlocked" if platform == "linux" else "windowsSandboxVerified"] = True
        record.update(platform=DESKTOP["RUNTIMES"][platform]["platform"], arch="x64",
                      archiveSHA256=hashlib.sha256(file.read_bytes()).hexdigest(),
                      packageVersion=VERSION, runtimeVersions={"electron": DESKTOP["ELECTRON_VERSION"]},
                      projectPhasesVerified=[1, 2, 3, 4, 5], processedRecords=121, liveResultsBeforeCompletion=24,
                      inputTokens=1031, modelSHA256="b" * 64)
        receipt = self.root / (platform + ".json")
        receipt.write_text(json.dumps(record))
        return file, record, receipt

    def test_never_accept_an_old_or_partial_receipt(self):
        for platform in ("linux", "windows"):
            archive, report, receipt = self.fixture(platform)
            validate = DESKTOP["validate_receipt"]
            self.assertEqual(validate(platform, VERSION, archive, receipt), report)
            mandatory = [field for field in report if report[field] is True]
            invalid = [{field: False} for field in mandatory] + [
                {"packageVersion": "0.7.1"}, {"platform": "darwin"}, {"arch": "arm64"},
                {"archiveSHA256": "0" * 64}, {"modelSHA256": ""}, {"projectPhasesVerified": [1, 2, 3, 5]},
                {"projectPhasesVerified": [True, 2, 3, 4, 5]}, {"runtimeVersions": {"electron": "wrong"}},
                {"processedRecords": 1}, {"inputTokens": 0}, {"liveResultsBeforeCompletion": 121},
            ]
            for change in invalid:
                with self.subTest(platform=platform, change=change):
                    receipt.write_text(json.dumps({**report, **change}))
                    with self.assertRaises(ValueError):
                        validate(platform, VERSION, archive, receipt)

    def test_full_rebuild_and_receipt_required_before_a_download_is_offered(self):
        for platform in ("linux", "windows"):
            archive, report, receipt = self.fixture(platform)
            assets = [(platform, archive, f"{GITHUB}/releases/download/v{VERSION}/{archive.name}")]
            generate = GATE["downloads_from"]
            runtime = self.root / "wrong.zip"
            runtime.write_bytes(b"wrong runtime")
            inputs = {platform + "_runtime": runtime, platform + "_smoke": receipt}
            with self.assertRaisesRegex(ValueError, "--desktop"):
                generate(assets, set(), set(), ROOT, VERSION, GITHUB)
            with self.assertRaisesRegex(ValueError, "smoke"):
                generate(assets, set(), {platform}, ROOT, VERSION, GITHUB)
            with self.assertRaisesRegex(ValueError, "Wrong Electron ZIP"):
                generate(assets, set(), {platform}, ROOT, VERSION, GITHUB, **inputs)

            def rebuild(command, **_):
                target = Path(command[command.index("--output") + 1])
                target.write_bytes(archive.read_bytes())

            mock = {**DESKTOP, "checked_runtime": lambda *_: None}
            with patch("runpy.run_path", return_value=mock), patch("subprocess.run", side_effect=rebuild):
                approved = generate(assets, set(), {platform}, ROOT, VERSION, GITHUB, **inputs)
                self.assertEqual(approved[platform]["isolation"], "windows-sandbox" if platform == "windows" else "seccomp")

            def changed(command, **_):
                with ZipFile(Path(command[command.index("--output") + 1]), "x") as altered:
                    altered.writestr("different", "different")
            with patch("runpy.run_path", return_value=mock), patch("subprocess.run", side_effect=changed):
                with self.assertRaisesRegex(ValueError, "ZIP contents"):
                    generate(assets, set(), {platform}, ROOT, VERSION, GITHUB, **inputs)

    def test_inventory_requires_the_right_os_evidence(self):
        for platform in ("linux", "windows"):
            archive, report, receipt = self.fixture(platform)
            inputs = {"linux_smoke": None, "windows_smoke": None, platform + "_smoke": receipt}
            inventory = INVENTORY["inventory"]
            product = inventory(archive, "a" * 40, **inputs)
            self.assertEqual(product["metadata"]["component"]["version"], VERSION)
            receipt.write_text(json.dumps({**report, "offlineFilterVerified": False}))
            with self.assertRaises(ValueError):
                inventory(archive, "a" * 40, **inputs)


if __name__ == "__main__":
    unittest.main()
