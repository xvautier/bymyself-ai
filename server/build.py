#!/usr/bin/env python3
"""Build the portable Python executable from an explicit, public file list."""
import argparse
import os
from pathlib import Path
import runpy
import stat
from zipfile import ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parent
FILES = {
    "__main__.py": ROOT / "__main__.py",
    "app.py": ROOT / "app.py",
    "store.py": ROOT / "store.py",
    "connect.py": ROOT / "connect.py",
    "static/index.html": ROOT / "static/index.html",
    "static/app.js": ROOT / "static/app.js",
    "static/styles.css": ROOT / "static/styles.css",
    "static/icon.png": ROOT.parent / "site/icon.png",
    "README.md": ROOT / "README.md",
    "CONNECTORS.md": ROOT / "CONNECTORS.md",
    "LICENSE": ROOT.parent / "LICENSE",
}


def continuity_assets():
    # Only the shared retrieval and review code belongs in the console. No
    # weights, model runtime, vault payload, account credentials or context data.
    resources = ROOT.parent / "Sources/BYMYSELFCore/Resources"
    modules = ("ProjectMembership", "ProjectBriefEngine", "ContinuityEngine", "Continuity", "ContinuityView")
    return {
        "continuity.js": b"\n".join((resources / (name + ".js")).read_bytes() for name in modules),
        "continuity.css": (resources / "Continuity.css").read_bytes(),
    }


def portable_html():
    # Build the same empty, self-contained HTML used by the standalone edition.
    builder = runpy.run_path(str(ROOT.parent / "portable/build.py"))
    return builder["build"]().encode("utf-8")


def build(output):
    with output.open("xb") as stream:
        try:
            stream.write(b"#!/usr/bin/env python3\n")
            assets = {name: path.read_bytes() for name, path in FILES.items()}
            assets["static/bymyself.ai-portable.html"] = portable_html()
            assets.update({"static/" + name: data for name, data in continuity_assets().items()})
            with ZipFile(stream, "w") as archive:
                for name, data in sorted(assets.items()):
                    info = ZipInfo(name)
                    info.create_system = 3
                    info.external_attr = (stat.S_IFREG | 0o644) << 16
                    archive.writestr(info, data)
            os.fchmod(stream.fileno(), 0o755)
        except BaseException:
            output.unlink()
            raise


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    build(parser.parse_args().output)
