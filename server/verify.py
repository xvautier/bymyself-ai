#!/usr/bin/env python3
"""Verify a packaged Server release with a temporary localhost instance and synthetic data."""
import argparse
import hashlib
import http.client
import json
from pathlib import Path
import platform
import socket
import subprocess
import sys
from tempfile import TemporaryDirectory
from zipfile import ZipFile
import time


def verify(archive, folder):
    data = folder / "data"
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    address = f"http://127.0.0.1:{port}"

    def request(method, route, body=None, token=None, expected=200):
        headers = {"Authorization": "Bearer " + token} if token else {}
        payload = None
        if body is not None:
            headers["Content-Type"] = "application/json"
            payload = json.dumps(body).encode()
        connection = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
        try:
            connection.request(method, route, payload, headers)
            response = connection.getresponse()
            content = response.read()
            if response.status != expected:
                raise RuntimeError(f"{method} {route} returned {response.status}, expected {expected}.")
            return json.loads(content) if response.getheader("Content-Type", "").startswith("application/json") else content
        finally:
            connection.close()

    def start():
        process = subprocess.Popen([sys.executable, str(archive), "--data-dir", str(data), "--port", str(port)],
                                   stdout=subprocess.DEVNULL)
        try:
            for _ in range(120):
                if process.poll() is not None:
                    raise RuntimeError("The packaged server exited during startup.")
                try:
                    if request("GET", "/health") == b"ok\n":
                        return process
                except OSError:
                    pass
                time.sleep(0.05)
            raise RuntimeError("Server startup timed out.")
        except BaseException:
            stop(process)
            raise

    def stop(process):
        process.terminate()
        try:
            process.wait(5)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()

    version = subprocess.check_output([sys.executable, str(archive), "--version"], text=True).strip()
    process = start()
    try:
        for route in ("/", "/styles.css", "/app.js", "/icon.png"):
            if not request("GET", route):
                raise RuntimeError("Missing packaged console resource " + route)
        classifier = "/bymyself.ai-portable.html"
        with ZipFile(archive) as package:
            blank = package.read("static" + classifier)
        if request("GET", classifier) != blank or b'id="classification-model"' not in blank or b'id="model-activity"' not in blank:
            raise RuntimeError("The packaged offline classifier is missing or differs from its archive.")
        owner = (data / "owner-token").read_text().strip()
        context = request("POST", "/api/contexts", {"name": "Fixture", "level": "family"}, owner, 201)["context"]
        route = "/api/contexts/" + context["id"]
        request("GET", route, expected=404)
        user = request("POST", "/api/users", {"name": "Fixture reader"}, owner, 201)
        request("POST", route + "/grants", {"user_id": user["user"]["id"], "role": "reader"}, owner)
        source = request("POST", route + "/sources", {"name": "Fixture updates", "origin": "Local test",
                         "kind": "jsonl", "authorized": True}, owner, 201)
        rows = folder / "events.jsonl"
        rows.write_text('{"external_id":"fixture-1","text":"Library opens at nine."}\n')
        token_file = folder / "source-token"
        token_file.touch(mode=0o600)
        token_file.write_text(source["token"])
        command = [sys.executable, str(archive), "connect", "jsonl", "--server", address,
                   "--source", source["source"]["id"], "--token-file", str(token_file), "--file", str(rows),
                   "--state-dir", str(folder / "cursor"), "--once"]
        for _ in range(2):
            subprocess.run(command, stdout=subprocess.DEVNULL, check=True)
        record = json.loads(request("GET", route + "/export", token=user["token"]))
        if ("From Fixture updates\nLocal test\n" not in record["content"]
                or not record["content"].endswith("\n\nLibrary opens at nine.") or record["origin"] != "Local test"):
            raise RuntimeError("Unexpected contents or provenance in the JSON Lines export.")
        request("GET", route + "/export", expected=404)
        if request("GET", classifier, token=user["token"]) != blank or owner.encode() in blank:
            raise RuntimeError("The offline classifier download must remain independent of context and credentials.")
        request("POST", route + "/entries", {"text": "Read-only test"}, user["token"], 403)
        request("PATCH", route + "/level", {"level": "open"}, owner)
        request("GET", route, expected=404)
        request("PATCH", route, {"published": True}, owner)
        request("GET", route + "/export")
        request("PATCH", route, {"published": False}, owner)
        request("GET", route, expected=404)
    finally:
        stop(process)
    process = start()
    try:
        if len(request("GET", route, token=user["token"])["entries"]) != 1:
            raise RuntimeError("The context did not survive restart or duplicate suppression failed.")
    finally:
        stop(process)
    return {"version": version, "artifactSHA256": hashlib.sha256(archive.read_bytes()).hexdigest(),
            "system": platform.system(), "architecture": platform.machine(), "python": platform.python_version(),
            "verified": ["console assets", "blank offline classifier", "private context", "named reader", "source registration",
                         "JSONL ingestion and retry", "export provenance", "read-only permissions",
                         "explicit publication", "withdrawal", "restart persistence"]}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    args = parser.parse_args()
    with TemporaryDirectory(prefix="bymyself-server-verify-") as directory:
        print(json.dumps(verify(args.archive.resolve(), Path(directory)), indent=2))
