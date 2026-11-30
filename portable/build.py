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


def build(version=None, desktop=False):
    if version is None:
        with (ROOT.parent / "packaging/Info.plist").open("rb") as metadata:
            version = plistlib.load(metadata)["CFBundleShortVersionString"]
    if not isinstance(version, str) or not re.fullmatch(r"[0-9]+(?:\.[0-9]+){2}", version):
        raise ValueError("The app version must contain three numeric parts.")
    resources = ROOT.parent / "Sources/BYMYSELFCore/Resources"
    reader = (resources / "Vault.html").read_bytes()
    map_document = (resources / "InferenceMap.html").read_text(encoding="utf-8")
    map_assets = {}
    for tag in ("script", "style"):
        assets = re.findall(rf"<{tag}>(.*?)</{tag}>", map_document, re.DOTALL)
        if len(assets) != 1:
            raise ValueError(f"The offline map must have one inline {tag}.")
        map_assets[tag] = token(assets[0])
    inference = (ROOT / "inference.js").read_text(encoding="utf-8").replace(
        "{{TAGGER_MODEL}}", base64.b64encode((resources / "LocalTagger.json").read_bytes()).decode("ascii")
    ).replace("{{MAP_DOCUMENT}}", base64.b64encode(map_document.encode("utf-8")).decode("ascii"))
    core = (ROOT / "core.js").read_text(encoding="utf-8")
    app = (ROOT / "app.js").read_text(encoding="utf-8")
    css = (ROOT / "app.css").read_text(encoding="utf-8")
    shell = (ROOT / "app.html").read_text(encoding="utf-8")
    script = "\n" + core + "\n" + inference + "\n" + app.replace(
        "{{READER}}", base64.b64encode(reader).decode("ascii")
    )
    style = "\n" + css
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
    desktop_actions = (
        '\n      <div id="update-notice" hidden>'
        '\n        <span id="update-version" role="status"></span>'
        '\n        <button id="update-app" class="primary" type="button">Update app</button>'
        '\n      </div>'
        '\n      <button id="donation" type="button" hidden disabled>Donate</button>'
        if desktop else ""
    )
    return (shell.replace("{{SCRIPT_HASH}}", token(script))
            .replace("{{STYLE_HASH}}", token(style))
            .replace("{{MAP_SCRIPT_HASH}}", map_assets["script"])
            .replace("{{MAP_STYLE_HASH}}", map_assets["style"])
            .replace("{{VERSION}}", version)
            .replace("{{APP_NAME}}", app_name)
            .replace("{{UNSUPPORTED_MESSAGE}}", unsupported)
            .replace("{{OFFLINE_FOOTER}}", footer)
            .replace("{{DESKTOP_ACTIONS}}", desktop_actions)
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
