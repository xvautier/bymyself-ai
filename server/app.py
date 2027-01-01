#!/usr/bin/env python3
"""Run a self-hosted BYMYSELF context server on loopback."""
import argparse
import contextlib
from functools import cache
import hashlib
from http.cookies import SimpleCookie, CookieError
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import re
import secrets
import sqlite3
import sys
import threading
from urllib.parse import parse_qs, urlsplit

import store

MAX_BODY = 512 * 1024
PORTABLE = "bymyself.ai-portable.html"
STATIC = {
    "/" + PORTABLE: (PORTABLE, "application/octet-stream"),
    "/": ("index.html", "text/html; charset=utf-8"),
    "/index.html": ("index.html", "text/html; charset=utf-8"),
    "/continuity.js": ("continuity.js", "text/javascript; charset=utf-8"),
    "/continuity.css": ("continuity.css", "text/css; charset=utf-8"),
    "/app.js": ("app.js", "text/javascript; charset=utf-8"),
    "/styles.css": ("styles.css", "text/css; charset=utf-8"),
    "/icon.png": ("icon.png", "image/png"),
}
CSP = ("default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; "
       "connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; object-src 'none'")


@cache
def source_classifier():
    # Only a source checkout needs to build the download on demand.
    from build import portable_html
    return portable_html()


def asset(filename):
    if filename in ("continuity.js", "continuity.css") and Path(__file__).is_file():
        from build import continuity_assets
        return continuity_assets()[filename]
    if filename == PORTABLE and Path(__file__).is_file():
        return source_classifier()
    if hasattr(__loader__, "get_data"):
        try:
            return __loader__.get_data(str(Path(__file__).with_name("static") / filename))
        except OSError:
            pass
    path = Path(__file__).with_name("static") / filename
    if not path.exists() and filename == "icon.png":
        path = Path(__file__).resolve().parents[1] / "site/icon.png"
    return path.read_bytes()


def canonical_origin(value):
    url = urlsplit(value)
    if (url.scheme != "https" or not url.hostname or url.username is not None or url.password is not None
            or url.path not in ("", "/") or url.query or url.fragment or
            not re.fullmatch(r"[A-Za-z0-9.\-:\[\]]+", url.netloc)):
        raise ValueError("--origin requires a bare HTTPS origin for your TLS reverse proxy.")
    if url.port == 443:
        return "https://" + url.netloc.lower().removesuffix(":443")
    return "https://" + url.netloc.lower()


class Server(ThreadingHTTPServer):
    daemon_threads = True
    request_queue_size = 64

    def __init__(self, database, port, origin=None):
        self.database = database
        external = canonical_origin(origin) if origin else None
        self.slots = threading.BoundedSemaphore(48)
        super().__init__(("127.0.0.1", port), Handler)
        self.origin = external or f"http://127.0.0.1:{self.server_port}"
        self.host = urlsplit(self.origin).netloc
        prefix = "__Host-" if external else ""
        self.cookie_name = prefix + "bymyself-" + hashlib.sha256(self.origin.encode()).hexdigest()[:12]

    def process_request(self, request, client_address):
        if not self.slots.acquire(blocking=False):
            self.shutdown_request(request)
            return
        try:
            request.settimeout(15)
            super().process_request(request, client_address)
        except Exception:
            self.slots.release()
            raise

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self.slots.release()


class Handler(BaseHTTPRequestHandler):
    server_version = "BYMYSELF-Server/1"
    sys_version = ""

    def log_message(self, *args):
        # Paths, source identifiers, credentials and context names stay out of access logs.
        pass

    def common_headers(self):
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Security-Policy", CSP)
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")

    def respond(self, status, body, content_type="application/json; charset=utf-8", *, portable=False):
        if not isinstance(body, bytes):
            body = json.dumps(body, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.common_headers()
        if self.set_cookie:
            self.send_header("Set-Cookie", self.set_cookie)
        if portable:
            self.send_header("Content-Disposition", f'attachment; filename="{PORTABLE}"')
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def read_json(self):
        if self.headers.get_content_type() != "application/json":
            raise store.Problem(415, "Send a JSON object with Content-Type application/json.")
        sizes = self.headers.get_all("Content-Length", [])
        if self.headers.get("Transfer-Encoding") or len(sizes) != 1 or not re.fullmatch(r"[0-9]{1,9}", sizes[0]):
            raise store.Problem(400, "Send one valid Content-Length.")
        length = int(sizes[0])
        if length > MAX_BODY:
            raise store.Problem(413, "Request exceeds the local ingestion limit.")
        raw = self.rfile.read(length)
        if len(raw) != length:
            raise store.Problem(400, "Incomplete request body.")
        try:
            body = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, ValueError, RecursionError):
            raise store.Problem(400, "Invalid JSON.") from None
        if not isinstance(body, dict):
            raise store.Problem(400, "Send a JSON object.")
        return body

    def bearer(self):
        headers = self.headers.get_all("Authorization", [])
        if not headers:
            return None
        match = re.fullmatch(r"Bearer ([A-Za-z0-9_-]{43})", headers[0], re.I)
        if len(headers) != 1 or not match:
            raise store.Problem(401, "Invalid bearer credential.")
        return match[1]

    def session_token(self):
        cookies = SimpleCookie()
        try:
            cookies.load(self.headers.get("Cookie", ""))
        except CookieError:
            return ""
        cookie = cookies.get(self.server.cookie_name)
        return cookie.value if cookie and re.fullmatch("[a-zA-Z0-9_-]{43}", cookie.value) else ""

    def save_cookie(self, token):
        secure = "; Secure" if self.server.origin.startswith("https:") else ""
        age = store.SESSION_LIFETIME if token else 0
        self.set_cookie = f"{self.server.cookie_name}={token}; Path=/; HttpOnly; SameSite=Strict; Max-Age={age}{secure}"

    def authenticate(self, db, write):
        bearer = self.bearer()
        if bearer:
            user = store.user_for_token(db, bearer)
            if not user:
                raise store.Problem(401, "Invalid member credential.")
            return user, None
        token = self.session_token()
        user = store.session_user(db, token) if token else None
        if user and write:
            supplied = self.headers.get("X-CSRF-Token", "")
            if not supplied.isascii() or not secrets.compare_digest(supplied, user["csrf"]):
                raise store.Problem(403, "Refresh the page and retry with a valid session.")
        return user, user["csrf"] if user else None

    def process(self):
        self.set_cookie = None
        self.started_stream = False
        try:
            try:
                target = urlsplit(self.path)
            except ValueError:
                raise store.Problem(400, "Invalid request path.") from None
            hosts = self.headers.get_all("Host", [])
            local_ingest = (self.command == "POST" and hosts == [f"127.0.0.1:{self.server.server_port}"]
                            and re.fullmatch(r"/api/ingest/[0-9a-f-]{36}", target.path))
            if hosts != [self.server.host] and not local_ingest:
                raise store.Problem(400, "Use the Server's configured origin.")
            if target.scheme or target.netloc or target.fragment:
                raise store.Problem(400, "Use a local request path.")
            path = target.path
            method = self.command
            read = method in ("GET", "HEAD")
            origin = self.headers.get("Origin")
            if origin and origin != self.server.origin:
                raise store.Problem(403, "Cross-origin requests are disabled.")
            if read and path == "/health":
                return self.respond(200, b"ok\n", "text/plain")
            if read and path in STATIC:
                name, mime = STATIC[path]
                return self.respond(200, asset(name), mime, portable=name == PORTABLE)
            if method == "HEAD" or not path.startswith("/api/"):
                raise store.Problem(404, "Route not found.")
            if self.headers.get("Sec-Fetch-Site") == "cross-site":
                raise store.Problem(403, "Cross-site API requests are disabled.")
            fields = path.split("/")[2:]
            body = self.read_json() if method in ("POST", "PATCH") else {}
            # Use one transaction for the access decision and the corresponding data operation.
            with self.server.database.transaction(write=not read) as db:
                result = self.route(db, method, fields, body, target.query)
            if result is not None:
                self.respond(*result)
        except store.Problem as error:
            self.respond(error.status, {"error": str(error)})
        except (BrokenPipeError, ConnectionResetError, TimeoutError):
            self.close_connection = True
        except (sqlite3.Error, OSError):
            if not self.started_stream:
                self.respond(503, {"error": "Local storage is unavailable. Check space and permissions."})
            self.close_connection = True

    do_GET = do_POST = do_DELETE = do_PATCH = do_HEAD = process

    def route(self, db, method, fields, body, query):
        if (method == "POST" and fields == ["login"]):
            token = body.get("token")
            if not isinstance(token, str) or not re.fullmatch("[a-zA-Z0-9_-]{43}", token):
                raise store.Problem(401, "Invalid access credential.")
            secret, result = store.login(db, token)
            self.save_cookie(secret)
            return 200, result
        if method == "POST" and len(fields) == 2 and fields[0] == "ingest":
            result = store.ingest(db, fields[1], self.bearer() or "", body)
            return (200 if result["duplicate"] else 201), result
        user, csrf = self.authenticate(db, method != "GET")
        if method == "GET" and fields == ["me"]:
            return 200, {"user": store.public_user(user) if user else None, "csrf": csrf}
        if method == "POST" and fields == ["logout"]:
            db.execute("DELETE FROM sessions WHERE token_hash=?", (store.digest(self.session_token()),))
            self.save_cookie("")
            return 200, {"ok": True}
        if fields[0] == "users":
            store.owner_only(user)
            if fields == ["users"] and method == "GET":
                return 200, {"users": [store.public_user(r) for r in db.execute(
                    "SELECT * FROM users WHERE active=1 ORDER BY owner DESC,name COLLATE NOCASE")]}
            if fields == ["users"] and method == "POST":
                return 201, store.create_user(db, user, body)
            if len(fields) == 2 and method == "DELETE":
                store.revoke_user(db, user, fields[1])
                return 200, {"ok": True}
        if fields == ["contexts"] and method == "GET":
            return 200, {"contexts": store.contexts(db, user), "viewer_id": user["id"] if user else None}
        if fields == ["contexts"] and method == "POST":
            return 201, {"context": store.create_context(db, user, body)}
        if fields[0] != "contexts" or len(fields) < 2:
            raise store.Problem(404, "Route not found.")
        context_id = fields[1]
        context = store.context_for(db, user, context_id)
        resource = fields[2:]
        if not resource and method == "GET":
            try:
                params = parse_qs(query, keep_blank_values=True, strict_parsing=True, max_num_fields=1)
                before = int(params["before"][0]) if "before" in params else None
                if params.keys() - {"before"} or (before is not None and not 0 < before <= 2**63-1):
                    raise ValueError
            except ValueError:
                raise store.Problem(400, "Invalid entry page cursor.") from None
            return 200, {"context": context, "viewer_id": user["id"] if user else None,
                         **store.page(db, context_id, before, user)}
        if resource == ["entries"] and method == "POST":
            return 201, store.add_manual(db, user, context, body)
        if resource == ["export"] and method == "GET":
            self.send_response(200)
            self.common_headers()
            self.send_header("Content-Type", "application/x-ndjson; charset=utf-8")
            self.send_header("Content-Disposition", f'attachment; filename="context-{context["id"]}.jsonl"')
            self.end_headers()
            self.started_stream = True
            for line in store.export_lines(db, context_id):
                self.wfile.write(line)
            return None
        store.owner_only(user)
        if not resource and method == "PATCH":
            store.publication(db, user, context, body)
            return 200, {"context": store.context_for(db, user, context_id)}
        if resource == ["delete"] and method == "POST":
            store.delete_context(db, user, context, body)
            return 200, {"ok": True}
        if resource == ["level"] and method == "PATCH":
            store.change_level(db, user, context, body)
            return 200, {"context": store.context_for(db, user, context_id)}
        if resource == ["grants"] and method == "GET":
            grants = db.execute("""SELECT g.user_id,u.name,g.role FROM grants g JOIN users u ON u.id=g.user_id
                                   WHERE g.context_id=? ORDER BY u.name COLLATE NOCASE""", (context_id,))
            return 200, {"grants": [dict(r) for r in grants]}
        if resource == ["grants"] and method == "POST":
            store.grant(db, user, context_id, body)
            return 200, {"ok": True}
        if len(resource) == 2 and resource[0] == "grants" and method == "DELETE":
            db.execute("DELETE FROM grants WHERE context_id=? AND user_id=?", (context_id, resource[1]))
            store.audit(db, user, "grant-revoked", resource[1], context_id)
            return 200, {"ok": True}
        if resource == ["sources"] and method == "GET":
            rows = db.execute("SELECT id,name,kind,origin,active FROM sources WHERE context_id=? ORDER BY name COLLATE NOCASE", (context_id,))
            return 200, {"sources": [dict(r) | {"active": bool(r["active"])} for r in rows]}
        if resource == ["sources"] and method == "POST":
            return 201, store.create_source(db, user, context_id, body)
        if len(resource) == 3 and resource[0] == "sources" and resource[2] == "rotate" and method == "POST":
            return 200, store.source_action(db, user, context_id, resource[1], True)
        if len(resource) == 2 and resource[0] == "sources" and method == "DELETE":
            return 200, store.source_action(db, user, context_id, resource[1], False)
        if resource == ["audit"] and method == "GET":
            rows = db.execute("SELECT action,target,created_at FROM audit WHERE context_id=? ORDER BY id DESC LIMIT 100", (context_id,))
            return 200, {"audit": [dict(row) for row in rows]}
        raise store.Problem(404, "Route not found.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data-dir", type=Path, default=Path("~/.bymyself-server"), help="dedicated owner-only directory (default ~/.bymyself-server)")
    parser.add_argument("--port", type=int, default=8765, help="loopback port (default 8765)")
    parser.add_argument("--origin", help="external HTTPS origin when using a TLS reverse proxy")
    parser.add_argument("--rotate-owner-token", action="store_true", help="replace the owner credential, revoke owner sessions, and exit")
    args = parser.parse_args()
    if not 1 <= args.port <= 65535:
        parser.error("Use a port from 1 to 65535.")
    try:
        data_dir = args.data_dir.expanduser()
    except RuntimeError:
        parser.error("This account needs an explicit absolute --data-dir.")
    try:
        if args.origin:
            canonical_origin(args.origin)
        if args.rotate_owner_token and not (data_dir / "context.sqlite3").is_file():
            parser.error("Choose an existing Server data directory for credential rotation.")
        db = store.Database(data_dir, rotate_owner=args.rotate_owner_token)
        print(f"Owner access credential: {db.owner_file}", flush=True)
        if args.rotate_owner_token:
            print("Owner credential replaced and existing owner sessions revoked.")
            return
        with Server(db, args.port, args.origin) as server:
            print(f"BYMYSELF Server at {server.origin} (listening on 127.0.0.1:{server.server_port})", flush=True)
            with contextlib.suppress(KeyboardInterrupt):
                server.serve_forever()
    except (ValueError, OSError, sqlite3.Error) as error:
        parser.exit(1, f"Server could not start: {error}\n")


if __name__ == "__main__":
    main()
