#!/usr/bin/env python3
"""Package bymyself.ai with a verified Electron runtime for Windows or Linux."""

import argparse
import hashlib
import json
import shutil
import stat
import subprocess
import sys
import urllib.request
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parents[1]
APP_ROOT = "bymyself.ai"
ELECTRON_VERSION = "45.5.0"
ELECTRON_RELEASE = f"https://github.com/electron/electron/releases/download/v{ELECTRON_VERSION}"
RUNTIMES = {
    "windows": {
        "platform": "win32",
        "sha256": "20155c8b8aa5b1f575f3757bdf21490e0bac2f19a65a26ce9ba99bcf9f2c69bd",
        "launcher": "electron.exe",
        "renames": {"electron.exe": "bymyself.exe", "electron_wer.dll": "bymyself_wer.dll"},
    },
    "linux": {
        "platform": "linux",
        "sha256": "36b44cd0c3d355ee74557bea2353e4539f96e1a09733a52a052bd093134a6142",
        "launcher": "electron",
        "renames": {"electron": "bymyself"},
    },
}


def sha256(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def file_info(name, mode):
    info = ZipInfo(f"{APP_ROOT}/{name}")
    info.create_system = 3
    info.external_attr = (stat.S_IFREG | mode) << 16
    info.compress_type = ZIP_DEFLATED
    return info


def copy_runtime(runtime, destination, settings):
    names = set()
    for entry in runtime.infolist():
        if entry.is_dir():
            continue
        original = entry.filename
        if ("\\" in original or any(part in {"", ".", ".."} for part in original.split("/"))
                or original.startswith("resources/app/")
                or stat.S_IFMT(entry.external_attr >> 16) not in {0, stat.S_IFREG}):
            raise ValueError(f"Unexpected runtime entry: {original}")
        name = settings["renames"].get(original, original)
        if name.casefold() in names:
            raise ValueError(f"Duplicate runtime entry: {name}")
        names.add(name.casefold())
        if original == "resources/default_app.asar":
            continue
        mode = (entry.external_attr >> 16) & 0o777
        if original == settings["launcher"]:
            mode |= 0o755
        with runtime.open(entry) as source, destination.open(file_info(name, mode or 0o644), "w") as output:
            shutil.copyfileobj(source, output)
    required = {settings["renames"][settings["launcher"]].casefold(), "license", "licenses.chromium.html"}
    if not required <= names:
        raise ValueError("The pinned Electron ZIP is missing its launcher or license notices.")


def build(platform, output, runtime_path):
    settings = RUNTIMES[platform]
    version = json.loads((ROOT / "desktop/package.json").read_text(encoding="utf-8"))["version"]
    with TemporaryDirectory(prefix="bymyself-desktop-") as directory:
        workspace = Path(directory)
        if runtime_path is None:
            filename = f"electron-v{ELECTRON_VERSION}-{settings['platform']}-x64.zip"
            runtime_path = workspace / filename
            with urllib.request.urlopen(f"{ELECTRON_RELEASE}/{filename}", timeout=90) as response:
                with runtime_path.open("xb") as runtime_file:
                    shutil.copyfileobj(response, runtime_file)
        if sha256(runtime_path) != settings["sha256"]:
            raise ValueError("Electron ZIP SHA-256 differs from the pinned release asset.")
        html = workspace / "app.html"
        subprocess.run(
            [sys.executable, str(ROOT / "portable/build.py"), "--desktop", "--version", version, "--output", str(html)],
            check=True,
        )
        files = {
            "README.md": ROOT / "desktop/README.md",
            "resources/app/LICENSE": ROOT / "LICENSE",
            "resources/app/package.json": ROOT / "desktop/package.json",
            "resources/app/ai-histories.cjs": ROOT / "desktop/ai-histories.cjs",
            "resources/app/main.cjs": ROOT / "desktop/main.cjs",
            "resources/app/preload.cjs": ROOT / "desktop/preload.cjs",
            "resources/app/updates.cjs": ROOT / "desktop/updates.cjs",
            "resources/app/icon.png": ROOT / "site/icon.png",
            "resources/app/app.html": html,
        }
        output.parent.mkdir(parents=True, exist_ok=True)
        output_file = output.open("xb")
        try:
            with output_file, ZipFile(runtime_path) as runtime, ZipFile(output_file, "w") as archive:
                copy_runtime(runtime, archive, settings)
                for name, source in files.items():
                    archive.writestr(file_info(name, 0o644), source.read_bytes())
        except BaseException:
            output.unlink()
            raise
    print(f"{sha256(output)}  {output.name}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--platform", required=True, choices=RUNTIMES)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--runtime-zip", type=Path, help="Use a previously downloaded Electron ZIP")
    args = parser.parse_args()
    build(args.platform, args.output, args.runtime_zip)


if __name__ == "__main__":
    main()
