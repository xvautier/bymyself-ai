#!/usr/bin/env python3
"""Build the offline bymyself.ai portable app as one HTML file."""

import argparse
import base64
import hashlib
import plistlib
import re
from pathlib import Path


ROOT = Path(__file__).resolve().parent


def token(data):
    return base64.b64encode(hashlib.sha256(data.encode("utf-8")).digest()).decode("ascii")


RESOURCES = ROOT.parent / "Sources/BYMYSELFCore/Resources"


def brief_assets():
    scripts = ("ProjectMembership", "ProjectBriefEngine", "ProjectBrief", "NarrativeModel",
               "ProjectNarrative", "ProjectDiscoveryEngine", "ProjectDiscovery",
               "ModelActivity", "DatasetSearch", "ProjectBriefView", "ProjectDiscoveryView",
               "ContinuityEngine", "Continuity", "ContinuityView", "ProjectMatch", "ProjectMatchView")
    js = "\n".join((RESOURCES / (name + ".js")).read_text(encoding="utf-8") for name in scripts)
    marker = "{{NARRATIVE_KERNEL}}"
    kernel = (RESOURCES / "NarrativeKernel.wasm").read_bytes()
    if js.count(marker) != 1 or not kernel.startswith(b"\x00asm"):
        raise ValueError("Invalid embedded inference module.")
    css = "\n".join((RESOURCES / f"{name}.css").read_text(encoding="utf-8")
                    for name in ("ProjectBrief","Continuity"))
    return js.replace(marker, base64.b64encode(kernel).decode("ascii")), css


def reader_document():
    reader = (RESOURCES / "Vault.html").read_text(encoding="utf-8")
    js, css = brief_assets()
    for tag, slot, content in (("script", "PROJECT_BRIEF", js), ("style", "PROJECT_BRIEF_STYLE", css)):
        marker = "/* {{" + slot + "}} */"
        hash_slot = "{{VAULT_" + tag.upper() + "_HASH}}"
        if reader.count(marker) != 1 or reader.count(hash_slot) != 1 or "</" + tag in content.lower():
            raise ValueError("The offline vault reader template is invalid.")
        reader = reader.replace(marker, content)
        assets = re.findall(rf"<{tag}>(.*?)</{tag}>", reader, re.DOTALL)
        if len(assets) != 1:
            raise ValueError(f"The offline vault reader must have one inline {tag}.")
        reader = reader.replace(hash_slot, token(assets[0]))
    return reader


def build(version=None, desktop=False):
    if version is None:
        with (ROOT.parent / "packaging/Info.plist").open("rb") as metadata:
            version = plistlib.load(metadata)["CFBundleShortVersionString"]
    if not isinstance(version, str) or not re.fullmatch(r"[0-9]+(?:\.[0-9]+){2}", version):
        raise ValueError("The app version must contain three numeric parts.")
    resources = RESOURCES
    brief_js, brief_css = brief_assets()
    reader = reader_document().encode("utf-8")
    inference = (ROOT / "inference.js").read_text(encoding="utf-8").replace(
        "{{TAGGER_MODEL}}", base64.b64encode((resources / "LocalTagger.json").read_bytes()).decode("ascii")
    )
    core = (ROOT / "core.js").read_text(encoding="utf-8")
    app = (ROOT / "app.js").read_text(encoding="utf-8")
    css = (ROOT / "app.css").read_text(encoding="utf-8")
    shell = (ROOT / "app.html").read_text(encoding="utf-8")
    script = "\n" + core + "\n" + brief_js + "\n" + inference + "\n" + app.replace(
        "{{READER}}", base64.b64encode(reader).decode("ascii")
    )
    style = "\n" + css + "\n" + brief_css
    if "</script" in script.lower() or "</style" in style.lower():
        raise ValueError("Inline assets contain an unexpected closing tag.")
    app_name = "bymyself.ai" if desktop else "bymyself.ai portable"
    unsupported = (
        "bymyself.ai could not open its local workspace."
        if desktop else
        "Save this app to your device, then open the file in a browser with local Web Crypto support."
    )
    footer = (
        "bymyself.ai runs locally. Your operating system controls screen sharing and folder access."
        if desktop else
        "This app runs from a local file. Your browser and operating system have their own network and screen-sharing settings."
    )
    return (shell.replace("{{SCRIPT_HASH}}", token(script))
            .replace("{{STYLE_HASH}}", token(style))
            .replace("{{VERSION}}", version)
            .replace("{{APP_NAME}}", app_name)
            .replace("{{UNSUPPORTED_MESSAGE}}", unsupported)
            .replace("{{OFFLINE_FOOTER}}", footer)
            .replace("{{SCRIPT}}", script)
            .replace("{{STYLE}}", style))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", required=True, type=Path, help="New path for bymyself.ai.html")
    parser.add_argument("--version", help="Override the displayed version when packaging a desktop release")
    parser.add_argument("--desktop", action="store_true", help="Use the standalone desktop app labels")
    args = parser.parse_args()
    document = build(args.version, args.desktop)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with args.output.open("x", encoding="utf-8", newline="\n") as output:
        output.write(document)
    print(args.output)


if __name__ == "__main__":
    main()
