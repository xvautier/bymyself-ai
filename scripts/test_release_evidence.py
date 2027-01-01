#!/usr/bin/env python3
"""Check evidence assembly without opening any app, using a local, synthetic verification result."""

import hashlib
import json
from pathlib import Path
import runpy
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
ASSEMBLY = runpy.run_path(str(ROOT / "scripts/release-evidence"))
TOOLS = runpy.run_path(str(ROOT / "infra/firebase/artifacts.py"))
HEAD = "a" * 40
VERSION = json.loads((ROOT / "desktop/package.json").read_text())["version"]
PASS = "PASS portable and encrypted reader, offline. Real narrative model verified."


class EvidenceTests(unittest.TestCase):
    def setUp(self):
        private = TemporaryDirectory()
        self.addCleanup(private.cleanup)
        self.stage = Path(private.name)
        self.html = self.stage / "portable.html"
        self.html.write_bytes(runpy.run_path(str(ROOT / "portable/build.py"))["build"]().encode())
        self.log = self.stage / "result.log"
        self.log.write_text(PASS)

    def export(self):
        # Use the real release allowlist and its archive/rebuild path even when testing outside a Git clone.
        class Listing:
            stdout = "\0".join(TOOLS["PUBLIC_SOURCE"])

        with patch.dict(ASSEMBLY["REVIEW"], git=lambda *_: Listing()):
            return ASSEMBLY["source_and_portable"](ROOT, HEAD, self.stage, self.html, self.log, TOOLS)

    def test_portable_reproduces_and_matches_inventory(self):
        source, portable = self.export()
        self.assertEqual(source.read_bytes(), TOOLS["source_archive"](ROOT))
        with ZipFile(portable) as archive:
            self.assertEqual(archive.read("BYMYSELF.ai.html"), self.html.read_bytes())
            self.assertEqual(set(archive.namelist()), {"LICENSE", "BYMYSELF.ai.html", "README.md"})
        inventory = ASSEMBLY["INVENTORY"]["inventory"]
        item = inventory(portable, HEAD, None)["metadata"]["component"]
        self.assertEqual(item["version"], VERSION)
        self.assertEqual(item["hashes"][0]["content"], hashlib.sha256(portable.read_bytes()).hexdigest())
        with self.assertRaisesRegex(ValueError, "Unexpected desktop receipt"):
            inventory(portable, HEAD, self.log)

    def test_continuity_requires_the_tested_html_and_complete_evidence(self):
        validate = ASSEMBLY["check_continuity"]
        self.log.write_text(PASS)
        with self.assertRaisesRegex(ValueError, "matching HTML"):
            validate(self.log, self.html)
        self.log.write_text(ASSEMBLY["digest"](self.html) + "  portable.html\n" + PASS)
        with self.assertRaisesRegex(ValueError, "Incomplete Home"):
            validate(self.log, self.html)

    def test_matching_requires_both_renderers_and_a_real_model(self):
        check = ASSEMBLY["check_project_matching"]
        desktop = runpy.run_path(str(ROOT / "portable/build.py"))["build"](desktop=True).encode()
        lines = [f"{ASSEMBLY['digest'](self.html)}  portable.html", f"{hashlib.sha256(desktop).hexdigest()}  desktop.html"]
        for edition in ("portable", "desktop"):
            lines.extend([f"PASS {edition} project matching, encrypted reopen and session-only reader.",
                          f"PASS {edition} local Qwen project prompts, decisions and stop."])
        self.log.write_text("\n".join(lines))
        check(self.log, self.html, ROOT)
        for index, line in enumerate(lines):
            with self.subTest(missing=line):
                self.log.write_text("\n".join(lines[:index] + lines[index + 1:]))
                with self.assertRaises(ValueError):
                    check(self.log, self.html, ROOT)

    def test_refuse_changed_html(self):
        self.html.write_text("different")
        with self.assertRaisesRegex(ValueError, "differs"):
            self.export()

    def test_refuse_skipped_model(self):
        self.log.write_text(PASS.replace("verified", "skipped"))
        with self.assertRaisesRegex(ValueError, "real model weights"):
            self.export()

    def test_windows_browser_coverage_requires_matching_html(self):
        verify = ASSEMBLY["check_windows_browser"]
        self.log.write_text(f"{'0' * 64}  portable.html\n{PASS}")
        with self.assertRaisesRegex(ValueError, "HTML digest"):
            verify(self.log, self.html)
        self.log.write_text(f"{ASSEMBLY['digest'](self.html)}  portable.html\n{PASS}")
        verify(self.log, self.html)
        notes = ASSEMBLY["notes_for"](ROOT, VERSION, {"macos", "linux"}, self.log)
        self.assertIn("no native download for Windows", notes["installation"]["requirements"])
        self.assertIn("browser edition only", " ".join(notes["verification"]))
        self.assertIn("Physical Intel hardware remains untested", " ".join(notes["verification"]))

    def test_refuse_unaccepted_notarization_or_missing_mac_qa(self):
        submission = self.stage / "apple.json"
        for status, message in (("Invalid", "notarization"), ("Accepted", "five-phase")):
            submission.write_text(json.dumps({"status": status, "id": "01234567-abcd-1234-abcd-012345678901"}))
            with self.assertRaisesRegex(ValueError, message):
                ASSEMBLY["verify_mac"](ROOT, self.stage / "fake.zip", submission, self.log, TOOLS)


if __name__ == "__main__":
    unittest.main()
