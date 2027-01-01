#!/usr/bin/env python3
"""Build a local desktop candidate or an offline assembly kit. No download path."""
import argparse
import hashlib
import json
import re
from pathlib import Path
import shutil
import stat
import subprocess
import sys
from tempfile import TemporaryDirectory
from zipfile import BadZipFile, ZIP_DEFLATED, ZipFile, ZipInfo

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
APP_ROOT = "bymyself.ai"
ELECTRON_VERSION = "45.5.0"
RUNTIMES = {
    "linux": {
        "platform": "linux",
        "sha256": "36b44cd0c3d355ee74557bea2353e4539f96e1a09733a52a052bd093134a6142",
        "launcher": "electron",
        "renames": {"electron": "bymyself-runtime"},
    },
    "windows": {
        "platform": "win32",
        "sha256": "20155c8b8aa5b1f575f3757bdf21490e0bac2f19a65a26ce9ba99bcf9f2c69bd",
        "launcher": "electron.exe",
        "renames": {"electron.exe": "bymyself-runtime.exe", "electron_wer.dll": "bymyself-runtime_wer.dll"},
    },
}
REQUIRED_CHECKS = ("localInference", "networkBlocked", "encryptedExport", "inferenceOffByDefault",
               "automaticHistoriesVerified", "liveClassificationVerified", "sampleLibraryVerified",
               "libraryProjectVerified", "projectBriefVerified", "projectDiscoveryVerified", "brandingVerified",
               "continuityHomeVerified", "conversationalSearchVerified", "continuityCitationVerified",
               "suggestionReviewVerified", "reviewedHandoffVerified", "checkpointReopenVerified", "projectContinuityVerified",
               "directLaunchRejected", "offlineFilterVerified")


def sha256(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def runtime_name(platform):
    return f"electron-v{ELECTRON_VERSION}-{RUNTIMES[platform]['platform']}-x64.zip"


def checked_runtime(platform, path):
    expected = RUNTIMES[platform]["sha256"]
    if not path or path.is_symlink() or not path.is_file():
        raise ValueError(f"Provide --runtime-zip with the existing {runtime_name(platform)} (SHA-256 {expected}). "
                         "Use --kit to prepare an offline assembly kit without the runtime.")
    if sha256(path) != expected:
        raise ValueError(f"Wrong Electron ZIP. Expected {runtime_name(platform)} with SHA-256 {expected}.")


def validate_receipt(platform, version, artifact, path):
    if not path or path.is_symlink() or not path.is_file() or path.stat().st_size > 128 * 1024:
        raise ValueError("Supply a regular packaged QA receipt.")
    report = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(report, dict) or report.get("archiveSHA256") != sha256(artifact):
        raise ValueError("QA receipt must match the exact candidate archive.")
    if report.get("platform") != RUNTIMES[platform]["platform"] or report.get("arch") != "x64":
        raise ValueError("QA receipt does not match the target OS and architecture.")
    runtime = report.get("runtimeVersions")
    if (report.get("packageVersion") != version or not isinstance(runtime, dict)
            or runtime.get("electron") != ELECTRON_VERSION
            or not re.fullmatch("[0-9a-f]{64}", str(report.get("modelSHA256")))):
        raise ValueError("Missing or incompatible package, Electron or model evidence.")
    flag = "windowsSandboxVerified" if platform == "windows" else "kernelSocketsBlocked"
    for field in (*REQUIRED_CHECKS, flag):
        if report.get(field) is not True:
            raise ValueError(f"Native acceptance did not verify {field}.")
    phases = report.get("projectPhasesVerified")
    if phases != [1, 2, 3, 4, 5] or any(type(n) is not int for n in phases):
        raise ValueError("Native acceptance requires all five project phases.")
    counts = [report.get(k) for k in ("processedRecords", "liveResultsBeforeCompletion", "inputTokens")]
    if any(type(n) is not int for n in counts) or counts[0] != 121 or not 0 < counts[1] < 121 or counts[2] < 1:
        raise ValueError("Native acceptance requires the incremental classification test.")
    return report


def file_info(name, mode=0o644):
    info = ZipInfo(f"{APP_ROOT}/{name}")
    info.create_system = 3
    info.external_attr = (stat.S_IFREG | mode) << 16
    info.compress_type = ZIP_DEFLATED
    return info


def copy_runtime(runtime, destination, settings, prefix, reserved):
    names = set()
    for entry in runtime.infolist():
        if entry.is_dir():
            continue
        original = entry.filename
        if ("\\" in original or ":" in original or any(part in {"", ".", ".."} for part in original.split("/"))
                or original.casefold().startswith("resources/app/")
                or stat.S_IFMT(entry.external_attr >> 16) not in {0, stat.S_IFREG}):
            raise ValueError(f"Unexpected runtime entry: {original}")
        name = settings["renames"].get(original, original)
        if name.casefold() in names or (prefix + name).casefold() in reserved:
            raise ValueError(f"Duplicate runtime entry: {name}")
        names.add(name.casefold())
        if original == "resources/default_app.asar":
            continue
        mode = (entry.external_attr >> 16) & 0o777 or 0o644
        if original == settings["launcher"]:
            mode |= 0o755
        with runtime.open(entry) as source, destination.open(file_info(prefix + name, mode), "w") as output:
            shutil.copyfileobj(source, output)
    required = {settings["renames"][settings["launcher"]].casefold(), "license", "licenses.chromium.html"}
    if not required <= names:
        raise ValueError("The pinned Electron ZIP is missing its launcher or license notices.")


def assets(platform):
    """Use a fixed allowlist for both source and kit builds."""
    files = {"README.md": HERE / "README.md"}
    prefix = "runtime/" if platform == "windows" else ""
    for name in ("main.cjs", "ai-histories.cjs", "preload.cjs", "package.json", "offline-boundary.cjs"):
        files[prefix + "resources/app/" + name] = HERE / name
    if (HERE / "assembly.json").is_file():
        files[prefix + "resources/app/LICENSE"] = HERE / "LICENSE"
        files[prefix + "resources/app/icon.png"] = HERE / "icon.png"
        files[prefix + "resources/app/app.html"] = HERE / "app.html"
    else:
        files[prefix + "resources/app/LICENSE"] = ROOT / "LICENSE"
        files[prefix + "resources/app/icon.png"] = ROOT / "site/icon.png"
    if platform == "windows":
        files["windows-sandbox.ps1"] = HERE / "windows-sandbox.ps1"
        files["runtime/windows-guest.ps1"] = HERE / "windows-guest.ps1"
    else:
        files["bymyself"] = HERE / "linux-offline.py"
    return files


def write_file(archive, name, source):
    if not source.is_file() or source.is_symlink():
        raise ValueError(f"Missing regular build input: {source.name}")
    mode = 0o755 if name == "bymyself" or name.endswith(".py") else 0o644
    archive.writestr(file_info(name, mode), source.read_bytes())


def build(platform, output, runtime_path=None, kit=False):
    settings = RUNTIMES[platform]
    prefix = "runtime/" if platform == "windows" else ""
    version = json.loads((HERE / "package.json").read_text(encoding="utf-8"))["version"]
    manifest = HERE / "assembly.json"
    if not kit:
        checked_runtime(platform, runtime_path)
    elif manifest.exists() or runtime_path:
        raise ValueError("Build kits from the source tree without --runtime-zip.")
    files = assets(platform)
    verifier = HERE / ("verify-linux.py" if platform == "linux" else "verify-windows.ps1")
    with TemporaryDirectory(prefix="bymyself-desktop-") as directory:
        if not manifest.exists():
            html = Path(directory) / "app.html"
            subprocess.run([sys.executable, "-B", str(ROOT / "portable/build.py"), "--desktop",
                            "--version", version, "--output", str(html)], check=True)
            files[prefix + "resources/app/app.html"] = html
        parts = {path.name: path for path in [*files.values(), verifier, HERE / "package.py"]}
        inventory = {
            "platform": platform, "version": version, "runtime": runtime_name(platform),
            "runtimeSHA256": settings["sha256"], "files": {name: sha256(path) for name, path in sorted(parts.items())},
        }
        if manifest.exists() and json.loads(manifest.read_text(encoding="utf-8")) != inventory:
            raise ValueError("Assembly kit does not match its platform or recorded file checksums.")
        output.parent.mkdir(parents=True, exist_ok=True)
        with output.open("xb") as stream:
            try:
                with ZipFile(stream, "w") as archive:
                    if kit:
                        for name, path in sorted(parts.items()):
                            write_file(archive, name, path)
                        archive.writestr(file_info("assembly.json"), json.dumps(inventory, indent=2) + "\n")
                        interpreter = "python" if platform == "windows" else "python3"
                        instructions = (
                            f"Offline {platform} x64 assembly kit for bymyself.ai {version}\n\n"
                            "This is a build input. It contains no Electron runtime or model.\n"
                            "Verify this kit's checksum and extract it into a private local directory.\n"
                            f"Supply {runtime_name(platform)} beside package.py. Required SHA-256\n{settings['sha256']}\n\n"
                            "From this directory with Python 3.11 or newer, run\n"
                            f"{interpreter} -I package.py --platform {platform} --runtime-zip {runtime_name(platform)} "
                            f"--output bymyself.ai-{platform.title()}-x64.zip\n\n"
                            f"Use {verifier.name} on the target system. See README.md for prerequisites and stop points.\n"
                            "Do not distribute the assembled desktop app without a successful target receipt.\n"
                        )
                        archive.writestr(file_info("START-HERE.txt"), instructions)
                    else:
                        with ZipFile(runtime_path) as runtime:
                            copy_runtime(runtime, archive, settings, prefix, {name.casefold() for name in files})
                        for name, path in sorted(files.items()):
                            write_file(archive, name, path)
            except BaseException:
                stream.close()
                output.unlink()
                raise
    print(f"{sha256(output)}  {output.name}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--platform", required=True, choices=RUNTIMES)
    parser.add_argument("--output", required=True, type=Path)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--runtime-zip", type=Path, help="Pre-staged pinned Electron ZIP")
    mode.add_argument("--kit", action="store_true", help="Build a runtime-free assembly kit for an offline target")
    args = parser.parse_args()
    try:
        build(args.platform, args.output, args.runtime_zip, args.kit)
    except (ValueError, OSError, BadZipFile, subprocess.CalledProcessError) as exc:
        parser.exit(1, f"Desktop packaging stopped. {exc}\n")


if __name__ == "__main__":
    main()
