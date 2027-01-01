import concurrent.futures
import contextlib
import http.client
import json
import runpy
from pathlib import Path
from zipfile import ZipFile
import stat
import subprocess
import sys
import tempfile
import threading
import unittest

import app
import store


class ServerTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.directory = Path(self.tmp.name) / "server"
        self.database = store.Database(self.directory)
        self.owner = self.database.owner_file.read_text().strip()
        self.service = app.Server(self.database, 0)
        self.thread = threading.Thread(target=self.service.serve_forever, kwargs={"poll_interval": 0.01})
        self.thread.start()
        self.addCleanup(self.stop)

    def stop(self):
        self.service.shutdown()
        self.service.server_close()
        self.thread.join()

    def call(self, method, path, body=None, *, token=None, headers=None):
        incoming = dict(headers or {})
        if token:
            incoming["Authorization"] = "Bearer " + token
        if body is not None:
            incoming["Content-Type"] = "application/json"
        with contextlib.closing(http.client.HTTPConnection("127.0.0.1", self.service.server_port, timeout=5)) as conn:
            conn.request(method, path, json.dumps(body) if body is not None else None, incoming)
            response = conn.getresponse()
            raw = response.read()
            data = json.loads(raw) if response.getheader("Content-Type", "").startswith("application/json;") else raw
            return response.status, data, dict(response.getheaders())

    def api(self, method, path, body=None, *, token=None, status=200):
        code, data, _ = self.call(method, "/api/" + path, body, token=token)
        self.assertEqual(code, status, data)
        return data

    def make_context(self, level="family"):
        result = self.api("POST", "contexts", {"name": "Example", "level": level}, token=self.owner, status=201)
        return "contexts/" + result["context"]["id"]

    def member(self, name):
        return self.api("POST", "users", {"name": name}, token=self.owner, status=201)

    def make_source(self, context, name="Archive"):
        return self.api("POST", context + "/sources",
                        {"name": name, "kind": "jsonl", "origin": "Town archives", "authorized": True},
                        token=self.owner, status=201)

    @unittest.skipUnless(sys.platform == "darwin", "Darwin ACL semantics")
    def test_rejects_extended_grants_on_data_directory(self):
        path = Path(self.tmp.name) / "acl"
        path.mkdir(mode=0o700)
        subprocess.run(["chmod", "+a", "everyone allow list,search", str(path)], check=True)
        try:
            with self.assertRaisesRegex(ValueError, "extended ACLs"):
                store.Database(path)
            self.assertFalse((path / "context.sqlite3").exists())
        finally:
            subprocess.run(["chmod", "-N", str(path)], check=True)

    def test_storage_and_owner_recovery(self):
        self.assertEqual(stat.S_IMODE(self.directory.stat().st_mode), 0o700)
        for file in (self.database.owner_file, self.database.path):
            self.assertEqual(stat.S_IMODE(file.stat().st_mode), 0o600)
        self.assertEqual(store.Database(self.directory).owner_file.read_text().strip(), self.owner)
        context = self.make_context()
        self.database.owner_file.unlink()
        with self.assertRaisesRegex(ValueError, "Owner credential missing"):
            store.Database(self.directory)
        rotated = store.Database(self.directory, rotate_owner=True).owner_file.read_text().strip()
        self.api("GET", "contexts", token=self.owner, status=401)
        result = self.api("GET", context, token=rotated)
        self.assertEqual(result["context"]["role"], "owner")

    def test_classifier_is_the_blank_portable_app_and_export_stays_private(self):
        route = "/bymyself.ai-portable.html"
        context = self.make_context()
        note = "Private test note for the context only"
        self.api("POST", context + "/entries", {"text": note}, token=self.owner, status=201)
        self.api("GET", context + "/export", status=404)
        self.assertIn(note.encode(), self.api("GET", context + "/export", token=self.owner))
        code, html, headers = self.call("GET", route)
        self.assertEqual(code, 200)
        self.assertEqual(headers["Content-Type"], "application/octet-stream")
        self.assertEqual(headers["Content-Disposition"], 'attachment; filename="bymyself.ai-portable.html"')
        self.assertEqual(headers["Content-Security-Policy"], app.CSP)
        self.assertEqual(headers["Cache-Control"], "no-store")
        self.assertNotIn("Set-Cookie", headers)
        self.assertNotIn(note.encode(), html)
        self.assertNotIn(self.owner.encode(), html)
        self.assertIn(b'id="model-activity"', html)
        self.assertIn(b'id="classification-model"', html)
        self.assertIn(b"const ModelActivity =", html)
        self.assertIn(b"ProjectNarrative.classifier(", html)
        self.assertIn(b"const ProjectMatch =", html)
        self.assertIn(b"Find related chats", html)
        self.assertIn(b'href="/bymyself.ai-portable.html" download', self.call("GET", "/")[1])
        self.assertEqual(self.call("GET", route, token=self.owner)[1], html)
        head, empty, meta = self.call("HEAD", route)
        self.assertEqual((head, empty, meta["Content-Length"]), (200, b"", str(len(html))))
        self.assertEqual(self.call("POST", route, {})[0], 404)
        self.assertEqual(self.call("GET", route, headers={"Origin": "https://other.example"})[0], 403)

        root = Path(__file__).resolve().parent
        standalone = runpy.run_path(str(root.parent / "portable/build.py"))["build"]()
        self.assertEqual(html, standalone.encode("utf-8"))
        archive = Path(self.tmp.name) / "server.pyz"
        runpy.run_path(str(root / "build.py"))["build"](archive)
        with ZipFile(archive) as package:
            self.assertEqual(package.read("static" + route), html)
            self.assertFalse(any(name.lower().endswith(".gguf") for name in package.namelist()))

    def test_context_home_packages_only_the_reviewed_assets(self):
        context = self.make_context()
        note = "Private home sample for the owner"
        self.api("POST", context + "/entries", {"text": note}, token=self.owner, status=201)
        root = Path(__file__).resolve().parent
        builder = runpy.run_path(str(root / "build.py"))
        expected = builder["continuity_assets"]()
        console = self.call("GET", "/")[1]
        self.assertIn(b'data-view="home"', console)
        self.assertIn(b'id="context-home"', console)
        self.assertLess(console.index(b'/continuity.js'), console.index(b'/app.js'))
        self.assertEqual(set(expected), {"continuity.js", "continuity.css"})
        self.assertIn(b"function ContinuityView", expected["continuity.js"])
        self.assertIn(b"const ContinuityEngine", expected["continuity.js"])
        self.assertNotIn(b"fetch(", expected["continuity.js"])
        self.assertNotIn(b"XMLHttpRequest", expected["continuity.js"])
        self.assertNotIn(b"localStorage", expected["continuity.js"])
        self.assertNotIn(b"wasm-unsafe-eval", app.CSP.encode())
        archive = Path(self.tmp.name) / "home.pyz"
        builder["build"](archive)
        with ZipFile(archive) as package:
            for name, data in expected.items():
                path = "/" + name
                status, content, headers = self.call("GET", path)
                self.assertEqual(status, 200)
                self.assertEqual(content, data)
                self.assertEqual(package.read("static/" + name), data)
                self.assertEqual(headers["Content-Security-Policy"], app.CSP)
                self.assertEqual(headers["Cache-Control"], "no-store")
                self.assertNotIn(note.encode(), content)
                self.assertNotIn(self.owner.encode(), content)
                self.assertEqual(self.call("POST", path, {})[0], 404)
                self.assertEqual(self.call("GET", path, headers={"Origin": "https://other.example"})[0], 403)
        self.assertEqual(self.call("GET", "/ContinuityEngine.js")[0], 404)
        self.assertEqual(self.call("GET", "/static/continuity.js")[0], 404)

    def test_home_checks_manual_authorship_before_attributing_decisions(self):
        ctx = self.make_context("open")
        reader = self.member("Visitor")
        self.api("POST", ctx + "/grants", {"user_id": reader["user"]["id"], "role": "contributor"}, token=self.owner)
        source = self.make_source(ctx, "Visitor")
        note = "We decided to publish the mobile app."
        self.api("POST", ctx + "/entries", {"text": note}, token=self.owner, status=201)
        self.api("POST", ctx + "/entries", {"text": note}, token=reader["token"], status=201)
        self.api("POST", "ingest/" + source["source"]["id"], {"text": note, "external_id": "1"},
                 token=source["token"], status=201)
        self.api("PATCH", ctx, {"published": True}, token=self.owner)
        for token, flags in ((self.owner, [0,0,1]), (reader["token"], [0,1,0]), (None, [0,0,0])):
            detail = self.api("GET", ctx, token=token)
            entries = detail["entries"]
            listing = self.api("GET", "contexts", token=token)
            self.assertEqual(listing["viewer_id"], detail["viewer_id"])
            self.assertEqual(listing["viewer_id"] is None, token is None)
            self.assertEqual([e["authored"] for e in entries], flags)
            self.assertTrue(all("actor_id" not in entry and "source_id" not in entry for entry in entries))
        self.assertNotIn(b'"authored"', self.api("GET", ctx + "/export", token=self.owner))

    def test_session_lifecycle_and_http_origin(self):
        code, data, headers = self.call("POST", "/api/login", {"token": self.owner})
        self.assertEqual(code, 200)
        self.assertIn("HttpOnly", headers["Set-Cookie"])
        cookie = headers["Set-Cookie"].split(";")[0]
        session = {"Cookie": cookie, "X-CSRF-Token": data["csrf"]}
        self.assertTrue(self.call("GET", "/api/me", headers=session)[1]["user"]["owner"])
        self.assertEqual(self.call("POST", "/api/contexts", {}, headers={"Cookie": cookie})[0], 403)
        self.assertEqual(self.call("POST", "/api/contexts", {}, headers=session | {"Origin": "https://elsewhere.example"})[0], 403)
        self.assertEqual(self.call("GET", "/api/me", headers={"Host": "outside.example"})[0], 400)
        self.assertEqual(self.call("POST", "/api/logout", {}, headers=session)[0], 200)
        self.assertIsNone(self.call("GET", "/api/me", headers=session)[1]["user"])
        self.assertEqual(self.call("GET", "/health")[1], b"ok\n")

    def test_permissions_revocation_and_publication(self):
        personal = self.make_context("personal")
        location = self.make_context("open")
        member = self.member("Morgan")
        membership = {"user_id": member["user"]["id"], "role": "reader"}
        token = member["token"]
        self.assertEqual(self.api("GET", "contexts")["contexts"], [])
        self.api("PATCH", personal, {"published": True}, token=self.owner, status=400)
        self.api("GET", location, token=token, status=404)
        self.api("GET", location + "/export", token=token, status=404)
        self.api("POST", location + "/grants", membership, token=self.owner)
        self.assertEqual(self.api("GET", location, token=token)["context"]["role"], "reader")
        self.api("POST", location + "/entries", {"text": "Note"}, token=token, status=403)
        self.api("GET", location + "/sources", token=token, status=403)
        self.api("POST", location + "/grants", membership | {"role": "contributor"}, token=self.owner)
        self.api("POST", location + "/entries", {"text": "Note"}, token=token, status=201)
        self.api("PATCH", location, {"published": True}, token=token, status=403)
        self.api("DELETE", location + "/grants/" + member["user"]["id"], token=self.owner)
        self.api("GET", location, token=token, status=404)
        self.api("PATCH", location, {"published": True}, token=self.owner)
        self.assertEqual(self.api("GET", location)["entries"][0]["text"], "Note")
        self.assertTrue(json.loads(self.api("GET", location + "/export"))["content"].endswith("\n\nNote"))
        self.api("POST", location + "/entries", {"text": "Note"}, status=401)
        self.api("PATCH", location, {"published": False}, token=self.owner)
        self.api("GET", location, status=404)
        self.api("GET", location + "/export", status=404)
        self.api("GET", personal, token=token, status=404)

    def test_source_scoping_provenance_and_retry(self):
        one = self.make_context("city")
        two = self.make_context("city")
        self.api("POST", one + "/sources", {"name": "No consent", "kind": "webhook", "origin": "A"},
                 token=self.owner, status=400)
        first = self.make_source(one)
        second = self.make_source(two)
        ingest = "ingest/" + first["source"]["id"]
        source = first["token"]
        event = {"external_id": "minutes-01", "text": "Approved synthetic minutes.", "title": "Meeting"}
        self.api("POST", ingest, event, token=self.owner, status=401)
        self.api("POST", ingest, event, token=second["token"], status=401)
        self.api("GET", one, token=source, status=401)
        with concurrent.futures.ThreadPoolExecutor(max_workers=5) as pool:
            results = list(pool.map(lambda _: self.call("POST", "/api/" + ingest, event, token=source), range(5)))
        self.assertEqual(sorted(code for code, _, _ in results), [200, 200, 200, 200, 201])
        self.assertEqual(len({data["id"] for _, data, _ in results}), 1)
        self.api("POST", ingest, event | {"text": "different"}, token=source, status=409)
        self.api("POST", ingest, event | {"text": "x" * 65537}, token=source, status=400)
        row, = self.api("GET", one, token=self.owner)["entries"]
        self.assertEqual([row[f] for f in ("source","source_kind","origin","external_id")],
                         ["Archive","jsonl","Town archives","minutes-01"])
        path = one + "/sources/" + first["source"]["id"]
        rotated = self.api("POST", path + "/rotate", {}, token=self.owner)["token"]
        self.api("POST", ingest, event, token=source, status=401)
        self.assertTrue(self.api("POST", ingest, event, token=rotated)["duplicate"])
        self.api("DELETE", path, token=self.owner)
        self.api("POST", ingest, event, token=rotated, status=401)
        self.assertEqual(self.api("GET", one, token=self.owner)["context"]["entry_count"], 1)
        self.assertEqual(self.api("GET", two, token=self.owner)["context"]["entry_count"], 0)
        self.assertEqual(self.api("GET", one + "/audit", token=self.owner)["audit"][0]["action"], "source-revoked")

    def test_change_level_preserves_grants_and_requires_fresh_publication(self):
        location = self.make_context("personal")
        member = self.member("Taylor")
        self.api("POST", location + "/grants", {"user_id": member["user"]["id"], "role": "reader"}, token=self.owner)
        url = location + "/level"
        self.api("PATCH", url, {"level": "open"}, token=member["token"], status=403)
        self.api("PATCH", url, {"level": "open", "published": True}, token=self.owner, status=400)
        self.api("PATCH", url, {"level": "open"}, token=self.owner)
        self.api("GET", location, status=404)
        self.api("PATCH", location, {"published": True}, token=self.owner)
        self.assertEqual(self.api("GET", location)["context"]["level"], "open")
        changed = self.api("PATCH", url, {"level": "family"}, token=self.owner)["context"]
        self.assertFalse(changed["published"])
        self.api("GET", location, status=404)
        self.api("GET", location + "/export", status=404)
        self.assertEqual(self.api("GET", location, token=member["token"])["context"]["role"], "reader")
        self.api("PATCH", url, {"level": "open"}, token=self.owner)
        self.api("GET", location, status=404)

    def test_external_origin_preserves_only_local_ingestion(self):
        # The reverse proxy sets its public Host. The host connector still uses loopback.
        with app.Server(self.database, 0, "https://contexts.example") as proxied:
            t = threading.Thread(target=proxied.serve_forever, kwargs={"poll_interval": 0.01})
            t.start()
            try:
                context = self.make_context()
                src = self.make_source(context)
                path = "/api/ingest/" + src["source"]["id"]
                def request(method, path, body=None, **headers):
                    with contextlib.closing(http.client.HTTPConnection("127.0.0.1", proxied.server_port, timeout=5)) as conn:
                        conn.request(method, path, json.dumps(body) if body else None,
                                     headers={"Content-Type": "application/json", **headers})
                        res = conn.getresponse()
                        res.read()
                        return res.status, res.getheader("Set-Cookie", "")
                good = {"Host": "contexts.example"}
                status, cookie = request("POST", "/api/login", {"token": self.owner}, **good)
                self.assertEqual(status, 200)
                self.assertIn("Secure", cookie)
                self.assertEqual(request("GET", "/api/me")[0], 400)
                self.assertEqual(request("GET", "/api/me", **good)[0], 200)
                event = {"external_id":"r1","text":"Synthetic entry"}
                self.assertEqual(request("POST", path, event)[0], 401)
                self.assertEqual(request("POST", path, event, Authorization="Bearer "+src["token"])[0], 201)
                self.assertEqual(request("POST", path, event, Authorization="Bearer "+src["token"], **good)[0], 200)
            finally:
                proxied.shutdown()
                t.join()

    def test_owner_removal_withdraws_context_and_invalidates_source(self):
        keep = self.make_context("personal")
        location = self.make_context("open")
        source = self.make_source(location)["source"]["id"]
        # Capture another credential to verify revocation with a valid previously issued secret.
        writer = self.make_source(location)
        member = self.member("Sam")
        self.api("POST", location + "/grants", {"user_id": member["user"]["id"], "role": "contributor"}, token=self.owner)
        self.api("POST", location + "/entries", {"text":"Archived record"}, token=member["token"], status=201)
        self.api("PATCH", location, {"published":True}, token=self.owner)
        self.api("POST", location + "/delete", {"confirm_name":"Example"}, token=member["token"], status=403)
        self.api("POST", location + "/delete", {"confirm_name":"Wrong"}, token=self.owner, status=400)
        self.assertEqual(self.api("GET", location)["context"]["entry_count"], 1)
        self.api("POST", location + "/delete", {"confirm_name":"Example"}, token=self.owner)
        self.api("GET", location, status=404)
        self.api("GET", location + "/export", token=member["token"], status=404)
        self.api("POST", "ingest/" + writer["source"]["id"], {"text":"No","external_id":"e"}, token=writer["token"], status=401)
        self.assertEqual(self.api("GET", keep, token=self.owner)["context"]["id"], keep.split("/")[1])
        with self.database.transaction() as db:
            for table in ("entries", "sources", "grants", "audit"):
                self.assertEqual(db.execute(f"SELECT count(*) FROM {table} WHERE context_id=?", (location.split("/")[1],)).fetchone()[0], 0)
            self.assertIsNone(db.execute("SELECT 1 FROM sources WHERE id=?", (source,)).fetchone())

    def test_member_revocation_invalidates_browser_and_bearer(self):
        context = self.make_context()
        member = self.member("Avery")
        self.api("POST", context + "/grants", {"user_id": member["user"]["id"], "role": "reader"}, token=self.owner)
        _, _, headers = self.call("POST", "/api/login", {"token": member["token"]})
        session = {"Cookie": headers["Set-Cookie"].split(";")[0]}
        self.assertEqual(self.call("GET", "/api/" + context, headers=session)[0], 200)
        self.api("DELETE", "users/" + member["user"]["id"], token=self.owner)
        self.assertIsNone(self.call("GET", "/api/me", headers=session)[1]["user"])
        self.api("GET", context, token=member["token"], status=401)
        self.assertEqual(self.api("GET", context + "/grants", token=self.owner)["grants"], [])

    def test_entry_pagination_and_semantics(self):
        context = self.make_context("international")
        for n in range(51):
            self.api("POST", context + "/entries", {"text": str(n)}, token=self.owner, status=201)
        first = self.api("GET", context, token=self.owner)
        second = self.api("GET", context + "?before=" + str(first["next_before"]), token=self.owner)
        self.assertEqual(len(first["entries"]), 50)
        self.assertEqual([r["text"] for r in second["entries"]], ["0"])
        self.assertIsNone(second["next_before"])
        self.api("GET", context + "?before=bad", token=self.owner, status=400)
        rows = [json.loads(s) for s in self.api("GET", context + "/export", token=self.owner).splitlines()]
        self.assertEqual([int(r["content"].rsplit("\n\n", 1)[1]) for r in rows], list(range(51)))
        self.assertTrue(all(r["role"] == "user" for r in rows))
        self.assertTrue(all(r["bymyself_entry"] == 1 for r in rows))
        self.assertEqual(len({r["id"] for r in rows}), 51)


if __name__ == "__main__":
    unittest.main()
