#!/usr/bin/python3 -I
"""Verify a local, pinned Linux desktop ZIP under Xvfb without any downloads."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import runpy
import shutil
import signal
import stat
import subprocess
import sys
from tempfile import TemporaryDirectory
from zipfile import BadZipFile, ZipFile

HERE = Path(__file__).resolve().parent
REQUIRED = (
    "automaticHistoriesVerified", "localInference", "liveClassificationVerified", "inferenceOffByDefault",
    "networkBlocked", "kernelSocketsBlocked", "encryptedExport", "brandingVerified", "sampleLibraryVerified",
    "libraryProjectVerified", "projectBriefVerified", "projectDiscoveryVerified",
    "continuityHomeVerified", "conversationalSearchVerified", "continuityCitationVerified",
    "suggestionReviewVerified", "reviewedHandoffVerified", "checkpointReopenVerified", "projectContinuityVerified",
)


def digest(stream):
    result = hashlib.sha256()
    for data in iter(lambda: stream.read(1024 * 1024), b""):
        result.update(data)
    return result.hexdigest()


def verify_package(stream, expected, app, installed):
    """Extract into a private stage or verify every file at an existing install path."""
    if not re.fullmatch("[0-9a-f]{64}", expected) or digest(stream) != expected:
        raise ValueError("The archive SHA-256 does not match the reviewed build.")
    names = set()
    if installed:
        if app.is_symlink() or not app.is_dir():
            raise ValueError("--app must be the extracted bymyself.ai directory.")
        for entry in app.rglob("*"):
            if entry.is_symlink() or not (entry.is_file() or entry.is_dir()):
                raise ValueError("An installed entry is not a regular file or directory.")
    with ZipFile(stream) as package:
        for item in package.infolist():
            name = item.filename
            parts = name.split("/")
            mode = item.external_attr >> 16
            if (len(parts) < 2 or parts[0] != "bymyself.ai" or any(p in {"", ".", ".."} for p in parts)
                    or "\\" in name or not stat.S_ISREG(mode) or name in names):
                raise ValueError("Unexpected entry in the Linux ZIP.")
            names.add(name)
            path = app.joinpath(*parts[1:])
            with package.open(item) as source:
                if installed:
                    if not path.is_file() or stat.S_IMODE(path.stat().st_mode) != (mode & 0o777):
                        raise ValueError(f"Missing file or changed permissions for {name}.")
                    with path.open("rb") as current:
                        if digest(current) != digest(source):
                            raise ValueError(f"Installed bytes differ for {name}.")
                else:
                    path.parent.mkdir(parents=True, exist_ok=True)
                    with path.open("xb") as target:
                        shutil.copyfileobj(source, target)
                    path.chmod(mode & 0o777)
    if installed:
        actual = {"bymyself.ai/" + p.relative_to(app).as_posix() for p in app.rglob("*") if p.is_file()}
        if actual != names:
            raise ValueError("The installed file set differs from the Linux ZIP.")
    for binary in ("bymyself", "bymyself-runtime"):
        if not os.access(app / binary, os.X_OK):
            raise ValueError(f"Cannot execute {binary}. Check the install path and ZIP permissions.")
    if (app / "bymyself").read_bytes() != (HERE / "linux-offline.py").read_bytes():
        raise ValueError("The packaged launcher differs from this source checkout.")
    metadata = json.loads((app / "resources/app/package.json").read_text(encoding="utf-8"))
    if metadata != json.loads((HERE / "package.json").read_text(encoding="utf-8")):
        raise ValueError("The installed application metadata differs from this source checkout.")
    return metadata["version"]


def checked_report(data, version, runtime):
    if not isinstance(data, dict) or data.get("platform") != "linux" or data.get("arch") != "x64":
        raise ValueError("The verified app must run on x64 Linux.")
    versions = data.get("runtimeVersions")
    if not isinstance(versions, dict) or versions.get("electron") != runtime:
        raise ValueError("The app did not run the pinned Electron version.")
    for key in REQUIRED:
        if data.get(key) is not True:
            raise ValueError(f"The app did not verify {key}.")
    phases = data.get("projectPhasesVerified")
    if phases != [1, 2, 3, 4, 5] or any(type(n) is not int for n in phases):
        raise ValueError("The app did not verify all five project phases.")
    processed, live, tokens = (data.get(k) for k in ("processedRecords", "liveResultsBeforeCompletion", "inputTokens"))
    if any(type(n) is not int for n in (processed, live, tokens)) or processed != 121 or not 0 < live < processed or tokens <= 0:
        raise ValueError("The app did not verify the incremental offline classification fixture.")
    return {**data, "packageVersion": version}


def execute(args, folder, env, timeout):
    with subprocess.Popen(args, cwd=folder, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                          stderr=subprocess.STDOUT, start_new_session=True) as proc:
        try:
            output, _ = proc.communicate(timeout=timeout)
        except subprocess.TimeoutExpired:
            os.killpg(proc.pid, signal.SIGKILL)
            proc.wait()
            raise RuntimeError(f"The Linux check timed out after {timeout} seconds.") from None
        return proc.returncode, output.decode("utf-8", errors="replace")


def verify(args):
    if sys.platform != "linux" or os.uname().machine != "x86_64" or os.geteuid() == 0:
        raise RuntimeError("Run as an unprivileged user in a local x86_64 Linux system or full-system guest.")
    if args.output.exists() or not args.output.parent.is_dir():
        raise ValueError("Provide a new receipt filename inside an existing directory.")
    for binary in ("python3", "xvfb-run", "Xvfb", "xauth"):
        if not os.access("/usr/bin/" + binary, os.X_OK):
            raise RuntimeError(f"Missing /usr/bin/{binary}. Use a prepared offline graphical test system.")
    model = args.model
    if not model.is_absolute() or not model.is_file() or model.is_symlink():
        raise ValueError("--model must be an absolute path to a local regular GGUF file.")
    before = model.stat()
    if not 850 * 1024**2 < before.st_size < 1250 * 1024**2:
        raise ValueError("Expected the local Qwen2.5 1.5B Instruct Q4_K_M GGUF weights.")
    with model.open("rb") as source:
        if source.read(8) != b"GGUF\x03\x00\x00\x00":
            raise ValueError("--model must be a GGUF v3 file.")
        source.seek(0)
        model_hash = digest(source)
    runtime = runpy.run_path(str(HERE / "package.py"))["ELECTRON_VERSION"]
    with TemporaryDirectory(prefix="bymyself-verify-", dir="/tmp") as stage:
        folder = Path(stage)
        app = args.app.absolute() if args.app else folder / "bymyself.ai"
        with args.archive.open("rb") as archive:
            version = verify_package(archive, args.sha256, app, args.app is not None)
        launcher = app / "bymyself"
        env = {"PATH": "/usr/bin:/bin", "HOME": stage, "TMPDIR": stage, "XDG_RUNTIME_DIR": stage,
               "LANG": "C.UTF-8", "NO_AT_BRIDGE": "1"}
        # First prove the shipped launcher works alone, before adding the independent
        # QA guard. Then deny sockets even during the direct-runtime negative test.
        code, log = execute([launcher, "--verify-offline-filter"], folder, env, 30)
        if code or "Offline filter verified in the launcher and its child." not in log:
            raise RuntimeError("Packaged offline filter failed. " + log[-1500:])
        guard = runpy.run_path(str(HERE / "linux-offline.py"))
        guard["install_filter"](mark_launcher=False)
        guard["verify_socket_denial"]()

        xvfb = ["/usr/bin/xvfb-run", "-a", "-s", "-screen 0 1440x900x24 -nolisten tcp"]
        code, log = execute([*xvfb, app / "bymyself-runtime", "--verify-local-inference"], folder, env, 60)
        if code != 1 or "requires the offline launcher" not in log:
            raise RuntimeError("Direct launch did not produce the expected rejection. Check Xvfb, shared libraries "
                               "and Chromium sandbox support for this install path. " + log[-1500:])
        receipt = folder / "result.json"
        env.update(BYMYSELF_SMOKE_LOG=str(receipt), BYMYSELF_TEST_NARRATIVE_MODEL=str(model))
        code, log = execute([*xvfb, launcher, "--verify-local-inference"], folder, env, 900)
        if code or not receipt.is_file():
            raise RuntimeError("The extracted Electron app failed verification. " + log[-1500:])
        result = checked_report(json.loads(receipt.read_text(encoding="utf-8")), version, runtime)
        after = model.stat()
        if (before.st_dev, before.st_ino, before.st_size, before.st_mtime_ns) != (
                after.st_dev, after.st_ino, after.st_size, after.st_mtime_ns):
            raise RuntimeError("The model changed during verification.")
        return {**result, "archiveSHA256": args.sha256, "modelSHA256": model_hash,
                "directLaunchRejected": True, "offlineFilterVerified": True}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive", type=Path, required=True, help="Reviewed local bymyself.ai-Linux-x64.zip")
    parser.add_argument("--sha256", required=True, help="Expected lowercase SHA-256 from the reviewed build")
    parser.add_argument("--model", type=Path, required=True, help="Absolute local Qwen2.5 1.5B Instruct Q4_K_M GGUF path")
    parser.add_argument("--output", type=Path, required=True, help="New local JSON receipt, written only on success")
    parser.add_argument("--app", type=Path, help="Already extracted bymyself.ai directory, checked against the ZIP")
    args = parser.parse_args()
    result = json.dumps(verify(args), indent=2) + "\n"
    with args.output.open("x", encoding="utf-8") as target:
        target.write(result)
    print(result, end="")


if __name__ == "__main__":
    try:
        main()
    except (BadZipFile, OSError, RuntimeError, ValueError) as error:
        sys.exit(f"Linux verification stopped. {error}")
