"""Offline desktop assembly tests. No runtime binaries are executed or downloaded.

The Windows checks inspect the shipped files and Sandbox configuration. Actual
guest isolation and rejection of a host launch still need verify-windows.ps1.
"""
import hashlib
import importlib.util
import io
import json
import re
import stat
import subprocess
import sys
import unittest
import xml.etree.ElementTree as ET
from contextlib import redirect_stdout
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from zipfile import ZipFile, ZipInfo


HERE = Path(__file__).resolve().parent
PLATFORMS = ("linux", "windows")


def load_builder(directory=HERE):
    # A fresh, unregistered module keeps fixture pins private to each test.
    spec = importlib.util.spec_from_file_location("fixture_builder", directory / "package.py")
    builder = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(builder)
    return builder


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def synthetic_runtime(platform, path, extra=None):
    names = ["LICENSE", "LICENSES.chromium.html", "resources/default_app.asar", "locales/en-US.pak"]
    if platform == "windows":
        names.extend(["electron.exe", "electron_wer.dll"])
    else:
        names.extend(["electron", "chrome-sandbox"])
    with ZipFile(path, "x") as archive:
        for name in names:
            info = ZipInfo(name)
            info.external_attr = (stat.S_IFREG | (0o755 if name == "chrome-sandbox" else 0o644)) << 16
            archive.writestr(info, ("Synthetic " + name).encode())
        if extra:
            archive.writestr(extra, b"fixture")
    return path


class PackageTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory(prefix="desktop assembly ")
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.builder = load_builder()
        self.runtime = {os: synthetic_runtime(os, self.root / self.builder.runtime_name(os)) for os in PLATFORMS}

    def build(self, platform, output, *, kit=False, builder=None, runtime=None):
        builder = builder or self.builder
        runtime = runtime or self.runtime[platform]
        # Never change the source, kit, CLI, or environment to accept test runtimes.
        with patch.dict(builder.RUNTIMES[platform], sha256=digest(runtime)), redirect_stdout(io.StringIO()):
            builder.build(platform, output, None if kit else runtime, kit=kit)
        return output

    def test_missing_local_inputs_and_wrong_platform_hashes_stop_before_assembly(self):
        target = self.root / "candidate.zip"
        for os, other in (("linux", "windows"), ("windows", "linux")):
            with self.subTest(platform=os):
                for missing in (None, self.root / "missing.zip"):
                    with self.assertRaisesRegex(ValueError, "--runtime-zip"):
                        self.builder.build(os, target, missing)
                with self.assertRaisesRegex(ValueError, "Wrong Electron ZIP"):
                    self.builder.build(os, target, self.runtime[os])
                with patch.dict(self.builder.RUNTIMES[os], sha256=digest(self.runtime[os])):
                    with self.assertRaisesRegex(ValueError, "Wrong Electron ZIP"):
                        self.builder.build(os, target, self.runtime[other])
                self.assertFalse(target.exists())

    def test_cli_requires_exactly_one_offline_input_mode(self):
        target = self.root / "candidate.zip"
        command = [sys.executable, "-I", "-B", str(HERE / "package.py"), "--platform", "linux",
                   "--output", str(target)]
        for args in ([], ["--kit", "--runtime-zip", str(self.runtime["linux"])]):
            result = subprocess.run(command + args, capture_output=True, text=True, timeout=15)
            self.assertEqual(result.returncode, 2, result.stderr)
            self.assertIn("--runtime-zip", result.stderr)
            self.assertIn("--kit", result.stderr)
            self.assertFalse(target.exists())

    def test_candidate_and_kit_never_overwrite(self):
        output = self.root / "prior.zip"
        output.write_bytes(b"existing")
        for kit in (True, False):
            with self.assertRaises(FileExistsError):
                self.build("linux", output, kit=kit)
            self.assertEqual(output.read_bytes(), b"existing")

    def test_malformed_runtime_does_not_leave_a_partial_output(self):
        link = ZipInfo("linked")
        link.external_attr = (stat.S_IFLNK | 0o777) << 16
        cases = ["../other", "C:/other", r"sub\other", "resources/App/file.js", "BYMYSELF-RUNTIME", "bymyself", link]
        for n, extra in enumerate(cases):
            with self.subTest(entry=extra):
                runtime = synthetic_runtime("linux", self.root / f"invalid-{n}.zip", extra)
                output = self.root / "candidate.zip"
                with self.assertRaisesRegex(ValueError, "runtime entry"):
                    self.build("linux", output, runtime=runtime)
                self.assertFalse(output.exists())

    def extract_kit(self, platform):
        kit = self.build(platform, self.root / (platform + "-kit.zip"), kit=True)
        folder = self.root / (platform + " extracted")
        with ZipFile(kit) as archive:
            archive.extractall(folder)
        return kit, folder / "bymyself.ai"

    def test_source_and_extracted_kit_produce_identical_archives(self):
        for os in PLATFORMS:
            with self.subTest(platform=os):
                kit, folder = self.extract_kit(os)
                second = self.build(os, self.root / (os + "-kit-2.zip"), kit=True)
                self.assertEqual(kit.read_bytes(), second.read_bytes())
                inventory = json.loads((folder / "assembly.json").read_text(encoding="utf8"))
                self.assertEqual(inventory["platform"], os)
                self.assertEqual(inventory["runtime"], self.runtime[os].name)
                self.assertEqual(inventory["runtimeSHA256"], digest(self.runtime[os]))
                self.assertEqual((folder / "package.py").read_bytes(), (HERE / "package.py").read_bytes())
                required = {"app.html", "icon.png", "LICENSE", "README.md", "main.cjs", "preload.cjs",
                            "package.json", "package.py", "offline-boundary.cjs", "ai-histories.cjs"}
                required.update({"linux-offline.py", "verify-linux.py"} if os == "linux" else
                                {"windows-sandbox.ps1", "windows-guest.ps1", "verify-windows.ps1"})
                self.assertEqual(set(inventory["files"]), required)
                self.assertEqual({p.name for p in folder.iterdir()}, required | {"assembly.json", "START-HERE.txt"})
                for name, expected in inventory["files"].items():
                    self.assertEqual(digest(folder / name), expected)

                builder = load_builder(folder)
                source = self.build(os, self.root / (os + "-source.zip"))
                rebuilt = self.build(os, self.root / (os + "-rebuilt.zip"), builder=builder)
                self.assertEqual(source.read_bytes(), rebuilt.read_bytes())
                self.assert_layout(os, rebuilt)

    def assert_layout(self, platform, candidate):
        windows = platform == "windows"
        prefix = "runtime/" if windows else ""
        app = prefix + "resources/app/"
        with ZipFile(candidate) as archive:
            self.assertIsNone(archive.testzip())
            members = {entry.filename.removeprefix("bymyself.ai/"): entry for entry in archive.infolist()}
            self.assertEqual(len(members), len(archive.infolist()))
            for entry in members.values():
                self.assertTrue(entry.filename.startswith("bymyself.ai/"))
                self.assertTrue(stat.S_ISREG(entry.external_attr >> 16))
            for name in ("LICENSE", "LICENSES.chromium.html", "locales/en-US.pak"):
                self.assertIn(prefix + name, members)
            self.assertNotIn(prefix + "resources/default_app.asar", members)
            self.assertNotIn(prefix + ("electron.exe" if windows else "electron"), members)
            self.assertIn(b"ProjectDiscoveryView", archive.read(members[app + "app.html"]))
            for name in ("offline-boundary.cjs", "main.cjs", "preload.cjs", "package.json"):
                self.assertEqual(archive.read(members[app + name]), (HERE / name).read_bytes())
            if windows:
                self.assertEqual({name for name in members if "/" not in name}, {"README.md", "windows-sandbox.ps1"})
                self.assertIn("runtime/bymyself-runtime.exe", members)
                self.assertIn("runtime/bymyself-runtime_wer.dll", members)
                self.assertNotIn("runtime/electron_wer.dll", members)
                for name in ("windows-sandbox.ps1", "runtime/windows-guest.ps1"):
                    self.assertEqual(archive.read(members[name]), (HERE / Path(name).name).read_bytes())
            else:
                self.assertEqual(archive.read(members["bymyself"]), (HERE / "linux-offline.py").read_bytes())
                for name in ("bymyself", "bymyself-runtime", "chrome-sandbox"):
                    self.assertTrue((members[name].external_attr >> 16) & stat.S_IXUSR)

    def test_extracted_kit_rejects_changed_inputs_and_platform_manifest(self):
        for os in PLATFORMS:
            _, folder = self.extract_kit(os)
            builder = load_builder(folder)
            target = self.root / "changed.zip"
            verifier = "verify-linux.py" if os == "linux" else "verify-windows.ps1"
            for name in ("app.html", "main.cjs", "offline-boundary.cjs", verifier, "assembly.json"):
                with self.subTest(platform=os, name=name):
                    source = folder / name
                    original = source.read_bytes()
                    if name == "assembly.json":
                        altered = json.loads(original)
                        altered["platform"] = "other"
                        source.write_text(json.dumps(altered), encoding="utf8")
                    else:
                        source.write_bytes(original + b"\nchanged\n")
                    with self.assertRaisesRegex(ValueError, "Assembly kit"):
                        self.build(os, target, builder=builder)
                    self.assertFalse(target.exists())
                    source.write_bytes(original)


class WindowsLauncherContract(unittest.TestCase):
    def test_protected_sandbox_mappings_and_guest_entry_point(self):
        host = (HERE / "windows-sandbox.ps1").read_text(encoding="utf8")
        guest = (HERE / "windows-guest.ps1").read_text(encoding="utf8")
        xml = ET.fromstring(re.search(r"<Configuration>.*?</Configuration>", host, re.S)[0])
        for option in ("Networking", "vGPU", "AudioInput", "VideoInput", "PrinterRedirection", "ClipboardRedirection"):
            self.assertEqual(xml.findtext(option), "Disable")
        self.assertEqual(xml.findtext("ProtectedClient"), "Enable")
        mappings = [tuple(row.findtext(key) for key in ("HostFolder", "SandboxFolder", "ReadOnly"))
                    for row in xml.findall("MappedFolders/MappedFolder")]
        self.assertEqual(mappings, [("runtime", r"C:\Bymyself\App", "true"), ("input", r"C:\Bymyself\Input", "true"),
                                    ("output", r"C:\Bymyself\Output", "false")])
        self.assertIn("$folders = @($runtime, $imports, $exports)", host)
        self.assertIn("$maps[$i].HostFolder = $folders[$i]", host)
        self.assertIn("[IO.DriveType]::Fixed", host)
        self.assertIn("[IO.Path]::GetFullPath", host)
        self.assertIn("0x441400", host)
        self.assertIn("Assert-BymyselfLocalTree $imports", host)
        self.assertIn("GetFileSystemEntries($exports).Length -ne 0", host)
        self.assertIn("Start-Process -FilePath $sandbox", host)
        self.assertEqual(xml.findtext("LogonCommand/Command"),
                         r"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe -NoLogo -NoProfile "
                         r"-NonInteractive -File C:\Bymyself\App\windows-guest.ps1")
        for key, (_, destination, _) in zip(("runtime", "imports", "exports"), mappings):
            self.assertIn(f"${key} = '{destination}'", guest)
        self.assertIn("WDAGUtilityAccount", guest)
        self.assertIn("Get-NetRoute", guest)
        self.assertLess(guest.index("\n    Assert-BymyselfLoopbackOnly"), guest.index("[Diagnostics.Process]::Start("))

    def test_direct_host_launch_rejected_before_profile_or_window_creation(self):
        main = (HERE / "main.cjs").read_text(encoding="utf8")
        boundary = (HERE / "offline-boundary.cjs").read_text(encoding="utf8")
        verifier = (HERE / "verify-windows.ps1").read_text(encoding="utf8")
        check = main.index("if (!verifyBoundary())")
        exit_guard = main.index("process.exit(73)", check)
        for start in ("app.getPath(", "new BrowserWindow(", "app.whenReady()"):
            self.assertLess(exit_guard, main.index(start))
        self.assertIn('path.win32.join(guest.runtime, "bymyself-runtime.exe")', boundary)
        self.assertIn('"windows-guest.ps1"), "-CheckOnly"', boundary)
        self.assertIn('check.stdout?.trim() === "BYMYSELF_SANDBOX_OK"', boundary)
        self.assertIn("--verify-windows-guard", verifier)
        self.assertLess(verifier.index("$probe.ExitCode -ne 73"), verifier.index("-Verify -InputDirectory"))


if __name__ == "__main__":
    unittest.main()
