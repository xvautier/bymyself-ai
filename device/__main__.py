"""Local-network access to a Bymyself One appliance."""
from __future__ import annotations

import argparse
from contextlib import contextmanager
import hashlib
from http.cookies import CookieError, SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import http.client
import ipaddress
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import sqlite3
import stat
import subprocess
import sys
import threading
import time
from urllib.parse import urlsplit

PAIR_LIFE = 600
SESSION_LIFE = 30 * 86400
MAX_BODY = 65_536
MAX_MODEL_BODY = 262_144
COOKIE = "__Host-bymyself-device"
CODE_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"
STATIC = Path(__file__).resolve().parent / "static"
ASSETS = {
    "/": ("index.html", "text/html; charset=utf-8"),
    "/app.js": ("app.js", "text/javascript; charset=utf-8"),
    "/styles.css": ("styles.css", "text/css; charset=utf-8"),
    "/manifest.webmanifest": ("manifest.webmanifest", "application/manifest+json"),
    "/icon-192.png": ("icon-192.png", "image/png"),
    "/icon-512.png": ("icon-512.png", "image/png"),
}
CSP = ("default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; "
       "connect-src 'self'; manifest-src 'self'; frame-ancestors 'none'; "
       "base-uri 'none'; form-action 'self'")
PRIVATE_LAN = tuple(ipaddress.ip_network(block) for block in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"))


def digest(value):
    return hashlib.sha256(value.encode("ascii")).hexdigest()


def origin_for(value):
    if not value.isascii() or any(char.isspace() or not char.isprintable() for char in value):
        raise ValueError("Enter the appliance HTTPS address as a plain URL.")
    url = urlsplit(value)
    if (url.scheme != "https" or url.username is not None or not url.hostname
            or url.path not in ("", "/") or url.query or url.fragment
            or not re.fullmatch(r"[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?", url.hostname)
            or any(not label or len(label) > 63 or label[0] == "-" or label[-1] == "-"
                   for label in url.hostname.split("."))
            or len(url.hostname) > 200):
        raise ValueError("Provide the appliance's HTTPS origin, without a path or credentials.")
    port = url.port
    if port == 0:
        raise ValueError("The appliance HTTPS port must be greater than zero.")
    return f"https://{url.hostname}" + (f":{port}" if port and port != 443 else "")


class State:
    def __init__(self, path):
        self.path = path.expanduser().absolute()

    @contextmanager
    def db(self, *, create=False):
        if create:
            self.path.parent.mkdir(parents=True, mode=0o700, exist_ok=True)
            fd = os.open(self.path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
            os.close(fd)
        metadata = self.path.lstat()
        if not stat.S_ISREG(metadata.st_mode) or metadata.st_uid != os.getuid() or metadata.st_mode & 0o077:
            raise ValueError("Device state must be a private regular file owned by the service user.")
        connection = sqlite3.connect(f"{self.path.as_uri()}?mode=rw", uri=True, timeout=5)
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA foreign_keys = ON")
        try:
            with connection:
                yield connection
        finally:
            connection.close()

    def init(self, name, profile, origin):
        name = name.strip()
        if not (1 <= len(name.encode("utf-8")) <= 50 and name.isprintable()):
            raise ValueError("Use a printable device name of 1 to 50 UTF-8 bytes.")
        if profile not in ("home", "work"):
            raise ValueError("Choose a home or work-at-home profile.")
        origin = origin_for(origin)
        with self.db(create=True) as db:
            db.executescript("""
                CREATE TABLE device (name TEXT, profile TEXT, origin TEXT, id TEXT);
                CREATE TABLE members (id TEXT PRIMARY KEY, name TEXT, name_key TEXT UNIQUE);
                CREATE TABLE codes (
                    digest TEXT PRIMARY KEY, expires INTEGER,
                    member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE
                );
                CREATE TABLE sessions (
                    digest TEXT PRIMARY KEY, id TEXT UNIQUE, created INTEGER, expires INTEGER,
                    member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE
                );
            """)
            db.execute("INSERT INTO device VALUES (?, ?, ?, ?)", (name, profile, origin, secrets.token_hex(12)))

    def details(self):
        with self.db() as db:
            return dict(db.execute("SELECT name, profile, origin, id FROM device").fetchone())

    def add_member(self, name):
        name = name.strip()
        if not 1 <= len(name) <= 64 or not name.isprintable():
            raise ValueError("Enter a printable member name of 1 to 64 characters.")
        member_id = secrets.token_hex(8)
        with self.db() as db:
            db.execute("INSERT INTO members VALUES (?, ?, ?)", (member_id, name, name.casefold()))
        return member_id

    def members(self):
        with self.db() as db:
            return [dict(row) for row in db.execute("SELECT id, name FROM members ORDER BY name_key")]

    def remove_member(self, member_id):
        with self.db() as db:
            return db.execute("DELETE FROM members WHERE id = ?", (member_id,)).rowcount == 1

    def issue(self, member_id):
        code = "".join(secrets.choice(CODE_ALPHABET) for _ in range(12))
        now = int(time.time())
        with self.db() as db:
            db.execute("DELETE FROM codes WHERE expires <= ?", (now,))
            db.execute("DELETE FROM sessions WHERE expires <= ?", (now,))
            if db.execute("SELECT 1 FROM members WHERE id = ?", (member_id,)).fetchone() is None:
                raise ValueError("No member with that ID.")
            db.execute("INSERT INTO codes VALUES (?, ?, ?)", (digest(code), now + PAIR_LIFE, member_id))
        return "-".join(code[index:index + 4] for index in range(0, len(code), 4))

    def pair(self, code, prior_token=None):
        code = code.upper().replace("-", "").replace(" ", "")
        if len(code) != 12 or any(char not in CODE_ALPHABET for char in code):
            return None
        now = int(time.time())
        token = secrets.token_urlsafe(32)
        with self.db() as db:
            member = db.execute("DELETE FROM codes WHERE digest = ? AND expires > ? RETURNING member_id",
                                (digest(code), now)).fetchone()
            if member is None:
                return None
            if prior_token:
                db.execute("DELETE FROM sessions WHERE digest = ?", (digest(prior_token),))
            db.execute("INSERT INTO sessions VALUES (?, ?, ?, ?, ?)",
                       (digest(token), secrets.token_hex(8), now, now + SESSION_LIFE, member["member_id"]))
        return token

    def member_for(self, token):
        if not token:
            return None
        with self.db() as db:
            row = db.execute("SELECT name FROM sessions JOIN members ON sessions.member_id = members.id "
                             "WHERE digest = ? AND expires > ?", (digest(token), int(time.time()))).fetchone()
            return row["name"] if row else None

    def logout(self, token):
        if token:
            with self.db() as db:
                db.execute("DELETE FROM sessions WHERE digest = ?", (digest(token),))

    def devices(self):
        with self.db() as db:
            return [dict(row) for row in db.execute(
                "SELECT sessions.id, member_id, name AS member, created, expires FROM sessions "
                "JOIN members ON sessions.member_id = members.id WHERE expires > ? ORDER BY created DESC",
                (int(time.time()),))]

    def revoke(self, device_id):
        with self.db() as db:
            return db.execute("DELETE FROM sessions WHERE id = ?", (device_id,)).rowcount == 1


class LocalModel:
    def __init__(self, model, port=11434):
        self.name = model
        self.port = port
        self.slot = threading.BoundedSemaphore(1)

    def request(self, method, path, data=None):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=115)
        try:
            conn.request(method, path, data, {"Content-Type": "application/json"})
            response = conn.getresponse()
            if response.status != 200:
                raise ValueError("Local model is unavailable.")
            body = response.read(MAX_MODEL_BODY + 1)
            if len(body) > MAX_MODEL_BODY:
                raise ValueError("Response from the local model is too large.")
            payload = json.loads(body)
            if not isinstance(payload, dict):
                raise ValueError("Invalid response from the local model.")
            return payload
        finally:
            conn.close()

    def ask(self, prompt, history):
        if not self.slot.acquire(blocking=False):
            raise BlockingIOError("Bymyself One is busy. Please try again in a moment.")
        try:
            payload = self.request("POST", "/api/chat", json.dumps({
                "model": self.name, "stream": False, "keep_alive": "2m",
                "messages": [*history, {"role": "user", "content": prompt}],
                "options": {"num_predict": 512},
            }))
            message = payload.get("message")
            answer = message.get("content") if isinstance(message, dict) else None
            if not isinstance(answer, str) or not answer.strip():
                raise ValueError("The model returned no reply.")
            return answer
        finally:
            self.slot.release()

    def verify_model(self):
        if (not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_./:-]{0,100}", self.name)
                or "cloud" in self.name.lower()):
            raise ValueError("Choose a named local model. Cloud model tags are unavailable.")
        payload = self.request("GET", "/api/tags")
        models = payload.get("models")
        if not isinstance(models, list) or not any(
            isinstance(tag, dict) and self.name in (tag.get("name"), tag.get("model")) for tag in models
        ):
            raise ValueError("The exact model tag must be installed locally before starting the service.")


class DeviceHTTP(ThreadingHTTPServer):
    def __init__(self, address, state, model):
        self.state = state
        self.model = model
        self.device = state.details()
        self.host = urlsplit(self.device["origin"]).netloc
        super().__init__(address, Request)


class Request(BaseHTTPRequestHandler):
    def setup(self):
        self.request.settimeout(8)
        super().setup()

    def log_message(self, format, *args):
        # Request paths, prompts, session IDs, and pairing codes are never logged.
        return

    def reply(self, status, content, content_type, cookie=None):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(content)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Security-Policy", CSP)
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("X-Content-Type-Options", "nosniff")
        if cookie is not None:
            ttl = SESSION_LIFE if cookie else 0
            self.send_header("Set-Cookie", f"{COOKIE}={cookie}; Path=/; Max-Age={ttl}; Secure; HttpOnly; SameSite=Strict")
        self.end_headers()
        self.wfile.write(content)

    def json(self, status, value, cookie=None):
        self.reply(status, json.dumps(value).encode(), "application/json", cookie)

    def error(self, status, message):
        self.json(status, {"error": message})

    def correct_host(self):
        if self.headers.get_all("Host") == [self.server.host]:
            return True
        self.error(421, "Open the configured appliance address.")
        return False

    def token(self):
        cookies = SimpleCookie()
        try:
            cookies.load(self.headers.get("Cookie", ""))
        except CookieError:
            return None
        token = cookies[COOKIE].value if COOKIE in cookies else ""
        return token if re.fullmatch(r"[A-Za-z0-9_-]{43}", token) else None

    def details(self, member=None):
        result = {key: self.server.device[key] for key in ("name", "profile")}
        result["paired"] = member is not None
        if member is not None:
            result["member"] = member
        return result

    def do_GET(self):
        if not self.correct_host():
            return
        if self.path == "/api/device":
            self.json(200, self.details(self.server.state.member_for(self.token())))
        elif self.path in ASSETS:
            filename, content_type = ASSETS[self.path]
            self.reply(200, (STATIC / filename).read_bytes(), content_type)
        else:
            self.error(404, "This address is unavailable.")

    def do_POST(self):
        if not self.correct_host():
            return
        if self.headers.get_all("Origin") != [self.server.device["origin"]]:
            self.error(403, "Open the appliance directly to continue.")
            return
        requested_field = {"/api/pair": "code", "/api/ask": "prompt", "/api/logout": None}
        if self.path not in requested_field:
            self.error(404, "This address is unavailable.")
            return
        field = requested_field[self.path]
        expected = {field} if field else set()
        lengths = self.headers.get_all("Content-Length") or []
        try:
            if (self.headers.get_content_type() != "application/json"
                    or self.headers.get("Transfer-Encoding") or len(lengths) != 1
                    or not lengths[0].isdecimal() or not 1 <= int(lengths[0]) <= MAX_BODY):
                raise ValueError()
            body = json.loads(self.rfile.read(int(lengths[0])), parse_constant=reject_constant)
            if not isinstance(body, dict) or not (expected <= body.keys() <= (
                expected | {"history"} if field == "prompt" else expected
            )):
                raise ValueError()
            history = history_from(body.get("history", []))
            if field:
                value = body[field]
                if not isinstance(value, str) or not 1 <= len(value.strip()) <= (64 if field == "code" else 4000):
                    raise ValueError()
        except (ValueError, RecursionError, OSError):
            self.error(400, "The request is missing or too long.")
            return
        token = self.token()
        if field == "code":
            new_token = self.server.state.pair(value, token)
            if new_token is None:
                self.error(403, "Ask the appliance owner for a fresh pairing code.")
            else:
                self.json(200, self.details(self.server.state.member_for(new_token)), new_token)
        elif field is None:
            self.server.state.logout(token)
            self.json(200, self.details(), "")
        elif self.server.state.member_for(token) is None:
            self.error(401, "Pair this client with the appliance first.")
        else:
            try:
                answer = self.server.model.ask(value.strip(), history)
                if self.server.state.member_for(token) is None:
                    self.error(401, "Pair this client with the appliance first.")
                else:
                    self.json(200, {"answer": answer})
            except BlockingIOError as error:
                self.error(429, str(error))
            except (ValueError, OSError, http.client.HTTPException):
                self.error(503, "The local model is unavailable. Ask the appliance owner to check it.")


def reject_constant(value):
    raise ValueError(f"Unexpected JSON constant: {value}")


def history_from(items):
    if not isinstance(items, list) or len(items) > 8 or len(items) % 2:
        raise ValueError("Conversation history must contain up to four complete turns.")
    for index, item in enumerate(items):
        role = "user" if index % 2 == 0 else "assistant"
        if (not isinstance(item, dict) or item.keys() != {"role", "content"}
                or item["role"] != role or not isinstance(item["content"], str)
                or not 1 <= len(item["content"]) <= 1200):
            raise ValueError("Invalid conversation turn.")
    return items


def announce(details):
    port = str(urlsplit(details["origin"]).port or 443)
    records = [f"url={details['origin']}/", f"id={details['id']}"]
    if shutil.which("avahi-publish-service"):
        cmd = ["avahi-publish-service", "--", details["name"], "_bymyself._tcp", port, *records]
    elif sys.platform == "darwin" and shutil.which("dns-sd"):
        cmd = ["dns-sd", "-R", details["name"], "_bymyself._tcp", "local.", port, *records]
    else:
        raise ValueError("Install the local Avahi publisher on the appliance before enabling discovery.")
    return subprocess.call(cmd)


def proxy_config(details, args):
    address = ipaddress.IPv4Address(args.lan_address)
    subnet = ipaddress.IPv4Network(args.lan_subnet)
    if not any(subnet.subnet_of(block) for block in PRIVATE_LAN) or address not in subnet:
        raise ValueError("Choose a private IPv4 subnet and the appliance address on that subnet.")
    cert, key = (json.dumps(str(Path(value).expanduser().resolve(strict=True)))
                 for value in (args.certificate, args.key))
    return f"""{{
    admin off
    auto_https disable_redirects
}}

{details['origin']} {{
    bind {address}
    tls {cert} {key}
    @lan remote_ip {subnet}
    handle @lan {{
        reverse_proxy 127.0.0.1:{args.port}
    }}
    respond 403
}}
"""


def isolation_check(interface, address):
    """Check the IP configuration. Physical isolation still needs inspection."""
    if not re.fullmatch(r"[a-zA-Z0-9_.:-]{1,15}", interface):
        raise ValueError("Enter the dedicated Linux network interface name.")
    address = str(ipaddress.IPv4Address(address))
    if not any(ipaddress.IPv4Address(address) in subnet for subnet in PRIVATE_LAN):
        raise ValueError("Use a private address on the dedicated offline network.")
    for network in ("-4", "-6"):
        routes = json.loads(subprocess.check_output(["ip", "-j", network, "route", "show", "table", "all"]))
        if any(route.get("dst") in {"default", "0.0.0.0/0", "::/0"}
               and route.get("type") not in {"unreachable", "blackhole", "prohibit"} for route in routes):
            raise ValueError("Remove every IPv4 and IPv6 default route before enabling offline sharing.")
    interfaces = json.loads(subprocess.check_output(["ip", "-j", "-4", "address", "show", "dev", interface]))
    if not any(binding.get("local") == address for entry in interfaces for binding in entry.get("addr_info", [])):
        raise ValueError("The appliance address is missing from the dedicated interface.")


def service_port(raw):
    port = int(raw)
    if not 1024 <= port <= 65535:
        raise argparse.ArgumentTypeError("Use a port between 1024 and 65535.")
    return port


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--state", type=Path, default=Path.home() / ".bymyself-device" / "state.sqlite3")
    sub = parser.add_subparsers(dest="action", required=True)
    init = sub.add_parser("init")
    init.add_argument("--name", required=True)
    init.add_argument("--profile", choices=("home", "work"), required=True)
    init.add_argument("--origin", required=True)
    add_member = sub.add_parser("member-add")
    add_member.add_argument("name")
    sub.add_parser("members")
    remove_member = sub.add_parser("member-remove")
    remove_member.add_argument("member_id")
    pair_code = sub.add_parser("pair-code")
    pair_code.add_argument("--member", required=True)
    sub.add_parser("devices")
    revoke = sub.add_parser("revoke")
    revoke.add_argument("device_id")
    sub.add_parser("advertise")
    serve = sub.add_parser("serve")
    serve.add_argument("--model", required=True)
    serve.add_argument("--port", type=service_port, default=8976)
    serve.add_argument("--model-port", type=service_port, default=11434)
    proxy = sub.add_parser("proxy-config")
    proxy.add_argument("--lan-address", required=True)
    proxy.add_argument("--lan-subnet", required=True)
    proxy.add_argument("--certificate", required=True)
    proxy.add_argument("--key", required=True)
    proxy.add_argument("--port", type=service_port, default=8976)
    check = sub.add_parser("check-isolation")
    check.add_argument("--interface", required=True)
    check.add_argument("--lan-address", required=True)
    args = parser.parse_args()
    state = State(args.state)
    try:
        if args.action == "init":
            state.init(args.name, args.profile, args.origin)
            print("Device settings saved. Local sharing starts only when the owner runs the service.")
        elif args.action == "pair-code":
            print(state.issue(args.member))
        elif args.action == "member-add":
            print(state.add_member(args.name))
        elif args.action == "members":
            print(json.dumps(state.members(), indent=2))
        elif args.action == "member-remove":
            if not state.remove_member(args.member_id):
                raise ValueError("No member with that ID.")
        elif args.action == "devices":
            print(json.dumps(state.devices(), indent=2))
        elif args.action == "revoke":
            if not state.revoke(args.device_id):
                raise ValueError("No client with that device ID.")
        elif args.action == "proxy-config":
            print(proxy_config(state.details(), args), end="")
        elif args.action == "check-isolation":
            isolation_check(args.interface, args.lan_address)
            print("Dedicated interface address found and no default routes. Verify physical isolation separately.")
        elif args.action == "advertise":
            return announce(state.details())
        else:
            if not all((STATIC / filename).is_file() for filename, _ in ASSETS.values()):
                raise ValueError("The companion web app assets are missing from this installation.")
            model = LocalModel(args.model, args.model_port)
            model.verify_model()
            with DeviceHTTP(("127.0.0.1", args.port), state, model) as service:
                print(f"Shared client service ready on 127.0.0.1:{args.port}.", flush=True)
                service.serve_forever()
    except KeyboardInterrupt:
        return 0
    except (OSError, ValueError, sqlite3.Error, http.client.HTTPException, subprocess.CalledProcessError) as error:
        print(f"Bymyself Device: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
