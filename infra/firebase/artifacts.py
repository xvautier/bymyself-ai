"""Validate the opt-in public files before they enter a Hosting version."""

import base64
import hashlib
import io
import plistlib
import re
import stat
import subprocess
import unicodedata
from pathlib import Path, PurePosixPath
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo


VERSION = r"(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)"
SOURCE_ROOT = "BYMYSELF.ai"
PORTABLE_HTML = "BYMYSELF.ai.html"
MAC_BUNDLES = {
    "BYMYSELF.ai-macOS.zip": "BYMYSELF.ai.app",
    "bymyself.ai-macOS.zip": "bymyself.ai.app",
}
SOURCE_ZIP = "BYMYSELF.ai-source.zip"
PORTABLE_ZIP = "BYMYSELF.ai-portable.zip"
ARCHIVES = {*MAC_BUNDLES, SOURCE_ZIP, "bymyself.ai-source.zip", PORTABLE_ZIP}
RELEASE_FILENAMES = "|".join(re.escape(name) for name in sorted(ARCHIVES))
RELEASE_ROUTE = re.compile(rf"/releases/{VERSION}/(?:{RELEASE_FILENAMES})(?:\.sha256)?")

PRE_UPDATE_PUBLIC_SOURCE = {
    ".dockerignore",
    ".github/workflows/desktop.yml",
    ".gitignore",
    "Caddyfile",
    "Caddyfile.site",
    "CONTRIBUTING.md",
    "Dockerfile",
    "LICENSE",
    "Package.swift",
    "README.md",
    "Sources/BYMYSELFApp/BYMYSELFApp.swift",
    "Sources/BYMYSELFApp/DatasetModel.swift",
    "Sources/BYMYSELFApp/InferenceMapView.swift",
    "Sources/BYMYSELFApp/LibraryView.swift",
    "Sources/BYMYSELFApp/LocalInferenceViews.swift",
    "Sources/BYMYSELFApp/ProjectViews.swift",
    "Sources/BYMYSELFApp/ShareDraftView.swift",
    "Sources/BYMYSELFCore/Resources/Vault.html",
    "Sources/BYMYSELFCore/Resources/InferenceMap.html",
    "Sources/BYMYSELFCore/Resources/LocalTagger.json",
    "Sources/BYMYSELFCore/InferenceMapDocument.swift",
    "Sources/BYMYSELFCore/LocalTagger.swift",
    "Sources/BYMYSELFCore/ProjectEvidence.swift",
    "Sources/BYMYSELFCore/Scanner.swift",
    "Sources/BYMYSELFCore/ShareDraft.swift",
    "Sources/BYMYSELFCore/Vault.swift",
    "Tests/BYMYSELFCoreTests/InferenceMapTests.swift",
    "Tests/BYMYSELFCoreTests/ScannerTests.swift",
    "Tests/BYMYSELFCoreTests/LocalTaggerTests.swift",
    "Tests/BYMYSELFCoreTests/ProjectEvidenceTests.swift",
    "Tests/BYMYSELFCoreTests/ShareDraftTests.swift",
    "Tests/BYMYSELFCoreTests/VaultTests.swift",
    "compose.yaml",
    "desktop/README.md",
    "desktop/main.cjs",
    "desktop/package.json",
    "desktop/package.py",
    "desktop/preload.cjs",
    "docs/deploy-site.md",
    "docs/domain-cutover.md",
    "docs/firebase-hosting.md",
    "docs/release-app.md",
    "docs/release-transparency.md",
    "docs/releases/0.2.0.json",
    "docs/releases/0.2.1.json",
    "docs/releases/0.3.0.json",
    "docs/releases/0.3.1.json",
    "docs/releases/0.3.2.json",
    "docs/retire-legacy-gcp.md",
    "infra/edge/Caddyfile.legacy",
    "infra/edge/Caddyfile.transition",
    "infra/firebase/404.html",
    "infra/firebase/artifacts.py",
    "infra/firebase/health.txt",
    "infra/firebase/serving.json",
    "install.sh",
    "packaging/BYMYSELF.entitlements",
    "packaging/BYMYSELF.icns",
    "packaging/Info.plist",
    "scripts/build-app",
    "scripts/deploy-domain.sh",
    "scripts/deploy-hosting",
    "scripts/deploy-site.sh",
    "scripts/hosting-domains",
    "scripts/release-review",
    "scripts/verify-app",
    "portable/README.md",
    "portable/app.css",
    "portable/app.html",
    "portable/app.js",
    "portable/build.py",
    "portable/core.js",
    "portable/core.test.mjs",
    "portable/inference.js",
    "site/icon.png",
    "site/index.html",
    "site/styles.css",
    "site/app.js",
    "site/releases.json",
}
RELEASE_040_PUBLIC_SOURCE = PRE_UPDATE_PUBLIC_SOURCE | {
    "Sources/BYMYSELFApp/AppUpdateModel.swift",
    "Sources/BYMYSELFCore/LocalSourceDiscovery.swift",
    "Sources/BYMYSELFReleaseCheck/ReleaseCheckService.swift",
    "Sources/ReleaseUpdates/ReleaseUpdates.swift",
    "Tests/BYMYSELFCoreTests/ReleaseUpdateTests.swift",
    "desktop/ai-histories.cjs",
    "desktop/ai-histories.test.cjs",
    "desktop/updates.cjs",
    "desktop/updates.test.cjs",
    "docs/releases/0.4.0.json",
    "packaging/ReleaseCheck-Info.plist",
    "packaging/ReleaseCheck.entitlements",
}
RELEASE_050_PUBLIC_SOURCE = PRE_UPDATE_PUBLIC_SOURCE | {
    "site/trust.html",
    "SECURITY.md",
    ".github/dependabot.yml",
    ".github/workflows/runtime-advisories.yml",
    "docs/threat-model.md",
    "scripts/release-inventory",
    "docs/releases/0.5.0.json",
    "Sources/BYMYSELFApp/ShareReaderView.swift",
    "Sources/BYMYSELFCore/ShareTextFilter.swift",
    "Sources/BYMYSELFCore/LocalSourceDiscovery.swift",
    "desktop/linux-offline.py",
    "Sources/BYMYSELFApp/OfflineBoundary.swift",
    "desktop/ai-histories.cjs",
    "desktop/ai-histories.test.cjs",
    "docs/releases/0.4.0.json",
}

RELEASE_060_PUBLIC_SOURCE = RELEASE_050_PUBLIC_SOURCE | {
    ".github/workflows/native-macos.yml",
    "Sources/BYMYSELFApp/WorkbenchTheme.swift",
    "docs/releases/0.6.0.json",
    "scripts/vault-backup",
    "server/README.md",
    "server/CONNECTORS.md",
    "server/__main__.py",
    "server/app.py",
    "server/build.py",
    "server/connect.py",
    "server/store.py",
    "server/static/index.html",
    "server/static/app.js",
    "server/static/styles.css",
    "server/test_app.py",
    "server/test_connect.py",
    "server/verify.py",
}

RELEASE_070_PUBLIC_SOURCE = RELEASE_060_PUBLIC_SOURCE | {
    "Sources/BYMYSELFApp/LibraryBrowser.swift",
    "Sources/BYMYSELFApp/SampleLibraryView.swift",
    "docs/releases/0.7.0.json",
    "Sources/BYMYSELFCore/LibrarySearch.swift",
    "Tests/BYMYSELFCoreTests/LibrarySearchTests.swift",
}


PRE_BRIEF_PUBLIC_SOURCE = RELEASE_070_PUBLIC_SOURCE | {"docs/releases/0.7.1.json"}

PRE_NARRATIVE_PUBLIC_SOURCE = PRE_BRIEF_PUBLIC_SOURCE | {
    "Sources/BYMYSELFApp/ProjectBriefView.swift",
    "Sources/BYMYSELFCore/ProjectBrief.swift",
    "Sources/BYMYSELFCore/Resources/ProjectMembership.js",
    "Sources/BYMYSELFCore/Resources/ProjectBriefEngine.js",
    "Sources/BYMYSELFCore/Resources/ProjectBrief.js",
    "Sources/BYMYSELFCore/Resources/ProjectBriefView.js",
    "Sources/BYMYSELFCore/Resources/ProjectBrief.css",
    "Tests/BYMYSELFCoreTests/ProjectBriefTests.swift",
    "portable/brief-engine.test.mjs",
    "portable/project-brief.test.mjs",
    "Sources/BYMYSELFCore/VaultReader.swift",
}


PRE_DISCOVERY_PUBLIC_SOURCE = PRE_NARRATIVE_PUBLIC_SOURCE | {
    "Sources/BYMYSELFApp/ProjectNarrativeView.swift",
    "Sources/BYMYSELFCore/ProjectNarrative.swift",
    "Sources/BYMYSELFCore/Resources/NarrativeKernel.wasm",
    "Sources/BYMYSELFCore/Resources/NarrativeModel.js",
    "Sources/BYMYSELFCore/Resources/ProjectNarrative.js",
    "Sources/CNarrativeKernel/NarrativeKernel.c",
    "Sources/CNarrativeKernel/NativeSIMD.h",
    "Sources/CNarrativeKernel/include/CNarrativeKernel.h",
    "scripts/build-narrative-kernel",
    "portable/narrative-model.test.mjs",
    "portable/narrative-kernel.test.mjs",
}


PRE_081_PUBLIC_SOURCE = PRE_DISCOVERY_PUBLIC_SOURCE | {
    "Sources/BYMYSELFApp/ProjectDiscoveryView.swift",
    "Sources/BYMYSELFCore/ProjectDiscovery.swift",
    "Sources/BYMYSELFCore/Resources/ProjectDiscovery.js",
    "Sources/BYMYSELFCore/Resources/ProjectDiscoveryEngine.js",
    "Sources/BYMYSELFCore/Resources/ProjectDiscoveryView.js",
    "Tests/BYMYSELFCoreTests/ProjectDiscoveryTests.swift",
    "portable/discovery-engine.test.mjs",
    "portable/project-discovery.test.mjs",
}


RELEASE_081_PUBLIC_SOURCE = PRE_081_PUBLIC_SOURCE | {
    "Sources/BYMYSELFApp/OfflineProjectCheck.swift",
    "desktop/offline-boundary.cjs",
    "desktop/offline-boundary.test.cjs",
    "desktop/test_linux_offline.py",
    "desktop/test_package.py",
    "desktop/test_release_gate.py",
    "desktop/verify-linux.py",
    "desktop/verify-windows.ps1",
    "desktop/windows-guest.ps1",
    "desktop/windows-sandbox.ps1",
    "docs/releases/0.8.1.json",
    "portable/verify-projects.cjs",
}
PRE_INSTALLER_PUBLIC_SOURCE = RELEASE_081_PUBLIC_SOURCE | {
    "Sources/BYMYSELFApp/ModelActivity.swift",
    "Sources/BYMYSELFApp/QwenSession.swift",
    "Sources/BYMYSELFCore/Resources/ModelActivity.js",
    "scripts/release-evidence",
    "scripts/test_release_evidence.py",
}
PRE_CONTINUITY_PUBLIC_SOURCE = PRE_INSTALLER_PUBLIC_SOURCE | {
    "Sources/BYMYSELFApp/ModelInstallation.swift",
    "Sources/BYMYSELFCore/OfflineModelStore.swift",
    "Tests/BYMYSELFCoreTests/OfflineModelStoreTests.swift",
}
CONTINUITY_PREVIEW_SOURCE = PRE_CONTINUITY_PUBLIC_SOURCE | {
    "Sources/BYMYSELFApp/ContinuityHome.swift",
    "Sources/BYMYSELFApp/ContinuityReview.swift",
    "Sources/BYMYSELFCore/Continuity.swift",
    "Sources/BYMYSELFCore/Resources/ContinuityEngine.js",
    "Sources/BYMYSELFCore/Resources/Continuity.js",
    "Sources/BYMYSELFCore/Resources/ContinuityView.js",
    "Sources/BYMYSELFCore/Resources/Continuity.css",
    "Tests/BYMYSELFCoreTests/ContinuityTests.swift",
    "portable/continuity.test.mjs",
    "portable/verify-continuity.cjs",
    "portable/verify-interchange.cjs",
    "desktop/verify-renderer.cjs",
    "scripts/verify-continuity-site.cjs",
    "scripts/verify-vault-downloads",
    "scripts/test_vault_downloads.py",
}
RELEASE_090_PUBLIC_SOURCE = CONTINUITY_PREVIEW_SOURCE | {"docs/releases/0.9.0.json"}
FIELD_PREVIEW_21_SOURCE = RELEASE_090_PUBLIC_SOURCE | {
    "Sources/BYMYSELFApp/ReviewWorkspace.swift",
    "Sources/BYMYSELFCore/WorkspaceCheck.swift",
    "Tests/BYMYSELFCoreTests/WorkspaceCheckTests.swift",
}
FIELD_PREVIEW_24_SOURCE = FIELD_PREVIEW_21_SOURCE | {"Sources/BYMYSELFCore/Resources/DatasetSearch.js"}
PUBLIC_SOURCE = FIELD_PREVIEW_24_SOURCE | {
    "Sources/BYMYSELFApp/ProjectMatchView.swift",
    "Sources/BYMYSELFCore/ProjectMatch.swift",
    "Sources/BYMYSELFCore/Resources/ProjectMatch.js",
    "Sources/BYMYSELFCore/Resources/ProjectMatchView.js",
    "Tests/BYMYSELFCoreTests/ProjectMatchTests.swift",
    "portable/project-match.test.mjs",
    "portable/verify-project-match.cjs",
    "scripts/prepare-continuity-site",
    "docs/releases/0.10.0.json",
}


def checked_file(path, repo=None):
    if repo and path.resolve() != path:
        raise ValueError(f"Public input cannot resolve through a symbolic link: {path.relative_to(repo)}")
    if path.is_symlink() or not path.is_file():
        raise ValueError(f"Expected a regular file at {path}")
    return path.read_bytes()


def archive_entries(blob):
    with ZipFile(io.BytesIO(blob)) as archive:
        entries = archive.infolist()
        names = {unicodedata.normalize("NFC", entry.filename.rstrip("/")).casefold() for entry in entries}
        if len(names) != len(entries):
            raise ValueError("Duplicate ZIP paths.")
        for entry in entries:
            name = entry.filename.rstrip("/")
            mode = stat.S_IFMT(entry.external_attr >> 16)
            expected_mode = stat.S_IFDIR if entry.is_dir() else stat.S_IFREG
            if (
                any(segment in {"", ".", ".."} for segment in name.split("/"))
                or "\\" in name
                or entry.filename != entry.orig_filename
                or mode not in {0, expected_mode}
            ):
                raise ValueError("ZIP contains an unsafe path or non-regular file.")
        if archive.testzip() is not None:
            raise ValueError("ZIP integrity verification failed.")
        return entries


def verify_source(blob, *, allow_legacy=False):
    entries = archive_entries(blob)
    files = {entry.filename for entry in entries if not entry.is_dir()}
    permitted = {f"{SOURCE_ROOT}/{name}" for name in PUBLIC_SOURCE}
    if allow_legacy:
        for layout in (
            PRE_UPDATE_PUBLIC_SOURCE, RELEASE_040_PUBLIC_SOURCE, RELEASE_050_PUBLIC_SOURCE, RELEASE_060_PUBLIC_SOURCE,
            RELEASE_070_PUBLIC_SOURCE, PRE_BRIEF_PUBLIC_SOURCE, PRE_NARRATIVE_PUBLIC_SOURCE, PRE_DISCOVERY_PUBLIC_SOURCE, PRE_081_PUBLIC_SOURCE, RELEASE_081_PUBLIC_SOURCE, PRE_INSTALLER_PUBLIC_SOURCE, PRE_CONTINUITY_PUBLIC_SOURCE, CONTINUITY_PREVIEW_SOURCE, RELEASE_090_PUBLIC_SOURCE, FIELD_PREVIEW_21_SOURCE, FIELD_PREVIEW_24_SOURCE,
            RELEASE_040_PUBLIC_SOURCE | {"site/trust.html", "SECURITY.md"},
        ):
            if files == {f"{SOURCE_ROOT}/{name}" for name in layout}:
                permitted = files
                break
    folders = {entry.filename.rstrip("/") for entry in entries if entry.is_dir()}
    parents = {str(parent) for name in permitted for parent in PurePosixPath(name).parents}
    if files != permitted or not folders <= parents:
        raise ValueError("Public source ZIP must contain exactly the reviewed BYMYSELF.ai source allowlist.")


def source_archive(repo):
    files = [(name, checked_file(repo / name, repo)) for name in sorted(PUBLIC_SOURCE)]
    output = io.BytesIO()
    with ZipFile(output, "w", compression=ZIP_DEFLATED) as archive:
        for name, data in files:
            info = ZipInfo(f"{SOURCE_ROOT}/{name}")
            info.create_system = 3
            permissions = 0o755 if name == "install.sh" or name.startswith("scripts/") else 0o644
            info.external_attr = (stat.S_IFREG | permissions) << 16
            archive.writestr(info, data, compress_type=ZIP_DEFLATED)
    blob = output.getvalue()
    verify_source(blob)
    return blob


def write_source(output, repo):
    blob = source_archive(repo)
    with output.open("xb") as file:
        file.write(blob)


def verify_app(blob, version, repo, filename):
    entries = archive_entries(blob)
    bundle = MAC_BUNDLES[filename]
    allowed_roots = (bundle, f"__MACOSX/{bundle}")
    for entry in entries:
        name = entry.filename.rstrip("/")
        if name == "__MACOSX" and entry.is_dir():
            continue
        if not any(name == root or name.startswith(f"{root}/") for root in allowed_roots):
            raise ValueError(f"App ZIP must contain just {bundle} and its AppleDouble metadata.")

    with TemporaryDirectory(prefix="bymyself-notary-") as directory:
        root = Path(directory)
        archive = root / filename
        archive.write_bytes(blob)
        subprocess.run(["ditto", "-x", "-k", str(archive), str(root)], check=True)
        app = root / bundle
        with (app / "Contents/Info.plist").open("rb") as info:
            if plistlib.load(info).get("CFBundleShortVersionString") != version:
                raise ValueError("App bundle version does not match its release folder.")
        subprocess.run([str(repo / "scripts/verify-app"), "--allow-legacy", str(app)], check=True)
        subprocess.run(["xcrun", "stapler", "validate", str(app)], check=True)
        subprocess.run(["spctl", "--assess", "--type", "execute", str(app)], check=True)


def verify_portable(blob):
    entries = archive_entries(blob)
    names = {entry.filename for entry in entries}
    if PORTABLE_HTML not in names or not names <= {
        PORTABLE_HTML, "LICENSE", "README.md", "README.txt", f"{PORTABLE_HTML}.sha256"
    }:
        raise ValueError("Unexpected file in the portable release ZIP.")
    with ZipFile(io.BytesIO(blob)) as archive:
        document = archive.read(PORTABLE_HTML).decode("utf-8")
    for tag in ("script", "style"):
        assets = re.findall(rf"<{tag}>(.*?)</{tag}>", document, re.DOTALL | re.IGNORECASE)
        if len(assets) != 1:
            raise ValueError(f"Expected exactly one embedded portable {tag}.")
        digest = base64.b64encode(hashlib.sha256(assets[0].encode("utf-8")).digest()).decode("ascii")
        if f"{tag}-src 'sha256-{digest}'" not in document:
            raise ValueError(f"Portable {tag} does not match its content security policy.")
    if "connect-src 'none'" not in document or "default-src 'none'" not in document:
        raise ValueError("The portable edition must deny network requests in its content security policy.")


def release_assets(directory, repo):
    if directory.is_symlink() or not directory.is_dir():
        raise ValueError("Expected a regular releases directory.")
    files = {}
    for folder in sorted(directory.iterdir()):
        version = folder.name
        if folder.is_symlink() or not folder.is_dir() or not re.fullmatch(VERSION, version):
            raise ValueError(f"Expected a numbered release folder, found {folder.name}.")
        names = {entry.name for entry in folder.iterdir()}
        if not names or not names <= ARCHIVES:
            raise ValueError(f"Unexpected or missing archive for release {version}.")

        for name in sorted(names):
            artifact = folder / name
            if artifact.stat().st_size > 2_000_000_000:
                raise ValueError(f"Firebase Hosting limits individual files to 2 GB: {artifact}.")
            blob = checked_file(artifact)
            if name in MAC_BUNDLES:
                verify_app(blob, version, repo, name)
            elif name == PORTABLE_ZIP:
                verify_portable(blob)
            else:
                verify_source(blob, allow_legacy=tuple(map(int, version.split("."))) <= (0, 5, 0))
            files[f"/releases/{version}/{name}"] = blob
            files[f"/releases/{version}/{name}.sha256"] = f"{hashlib.sha256(blob).hexdigest()}  {name}\n".encode("ascii")
    if not files:
        raise ValueError("No release archives found.")
    return files
