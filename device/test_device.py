import argparse
from concurrent.futures import ThreadPoolExecutor
import http.client
import json
from pathlib import Path
import tempfile
import threading
import time
import unittest
from unittest.mock import patch

from device.__main__ import COOKIE, DeviceHTTP, LocalModel, State, announce, isolation_check, origin_for, proxy_config


ORIGIN = "https://family.bymyself.test"


class Model:
    def __init__(self):
        self.requests = []

    def ask(self, prompt, history):
        self.requests.append((prompt, history))
        return "Local answer."


class DeviceTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.state = State(Path(self.directory.name) / "data" / "state.sqlite3")
        self.state.init("Bymyself Home", "home", ORIGIN)
        self.member = self.state.add_member("Casey")
        self.other_member = self.state.add_member("Morgan")
        self.model = Model()
        self.server = DeviceHTTP(("127.0.0.1", 0), self.state, self.model)
        self.worker = threading.Thread(target=self.server.serve_forever)
        self.worker.start()
        self.addCleanup(self.worker.join)
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)

    def fetch(self, path, payload=None, cookie=None, host="family.bymyself.test", origin=ORIGIN):
        headers = {"Host": host}
        if payload is not None:
            headers.update({"Origin": origin, "Content-Type": "application/json"})
        if cookie:
            headers["Cookie"] = cookie
        connection = http.client.HTTPConnection(*self.server.server_address, timeout=5)
        try:
            connection.request("GET" if payload is None else "POST", path,
                               json.dumps(payload) if payload is not None else None, headers)
            response = connection.getresponse()
            data = response.read()
            if response.headers.get_content_type() == "application/json":
                data = json.loads(data)
            return response.status, response.headers, data
        finally:
            connection.close()

    def enroll(self, code=None, *, member_id=None, name="Casey"):
        code = code or self.state.issue(member_id or self.member)
        status, headers, body = self.fetch("/api/pair", {"code": code})
        self.assertEqual(status, 200)
        self.assertEqual(body, {"name": "Bymyself Home", "profile": "home", "paired": True, "member": name})
        cookie = headers["Set-Cookie"]
        for attribute in ("Path=/", "Secure", "HttpOnly", "SameSite=Strict"):
            self.assertIn(attribute, cookie)
        self.assertTrue(cookie.startswith(f"{COOKIE}="))
        return cookie.split(";", 1)[0]

    def test_enrollment_and_follow_up_with_independent_devices(self):
        self.assertEqual(self.fetch("/api/device")[2],
                         {"name": "Bymyself Home", "profile": "home", "paired": False})
        code = self.state.issue(self.member)
        one = self.enroll(code)
        self.assertEqual(self.fetch("/api/pair", {"code": code})[0], 403)
        two = self.enroll(member_id=self.other_member, name="Morgan")
        self.assertNotEqual(one, two)
        self.assertEqual(len(self.state.devices()), 2)
        self.assertEqual(self.fetch("/api/ask", {"prompt": "Hello"}, one)[2], {"answer": "Local answer."})
        history = [{"role": "user", "content": "Hello"}, {"role": "assistant", "content": "Local answer."}]
        self.assertEqual(self.fetch("/api/ask", {"prompt": "Tell me more", "history": history}, one)[0], 200)
        self.assertEqual(self.model.requests, [("Hello", []), ("Tell me more", history)])
        self.assertEqual(self.fetch("/api/logout", {}, one)[1]["Set-Cookie"].split("; ")[2], "Max-Age=0")
        self.assertEqual(self.fetch("/api/ask", {"prompt": "Hello"}, one)[0], 401)
        self.assertTrue(self.fetch("/api/device", cookie=two)[2]["paired"])
        self.assertEqual(self.fetch("/api/device", cookie=two)[2]["member"], "Morgan")
        self.assertTrue(self.state.revoke(self.state.devices()[0]["id"]))
        self.assertFalse(self.fetch("/api/device", cookie=two)[2]["paired"])
        self.assertEqual(self.state.path.stat().st_mode & 0o777, 0o600)

    def test_replacement_pairing_revokes_the_existing_cookie(self):
        one = self.enroll()
        status, headers, _ = self.fetch("/api/pair", {"code": self.state.issue(self.member)}, one)
        self.assertEqual(status, 200)
        self.assertNotEqual(headers["Set-Cookie"].split(";", 1)[0], one)
        self.assertEqual(len(self.state.devices()), 1)
        self.assertFalse(self.fetch("/api/device", cookie=one)[2]["paired"])

    def test_owner_code_is_single_use_across_concurrent_requests(self):
        code = self.state.issue(self.member)
        with ThreadPoolExecutor(max_workers=4) as pool:
            results = list(pool.map(lambda _: self.fetch("/api/pair", {"code": code})[0], range(4)))
        self.assertCountEqual(results, [200, 403, 403, 403])

    def test_expired_codes_and_sessions(self):
        code = self.state.issue(self.member)
        cookie = self.enroll()
        with self.state.db() as connection:
            expired = int(time.time()) - 5
            connection.execute("UPDATE codes SET expires = ?", (expired,))
            connection.execute("UPDATE sessions SET expires = ?", (expired,))
        self.assertEqual(self.fetch("/api/pair", {"code": code})[0], 403)
        self.assertFalse(self.fetch("/api/device", cookie=cookie)[2]["paired"])

    def test_removing_member_revokes_their_invitations_and_client_sessions(self):
        unused_code = self.state.issue(self.member)
        one = self.enroll()
        two = self.enroll(member_id=self.other_member, name="Morgan")
        self.assertTrue(self.state.remove_member(self.member))
        self.assertEqual(self.fetch("/api/pair", {"code": unused_code})[0], 403)
        self.assertEqual(self.fetch("/api/ask", {"prompt": "Hello"}, one)[0], 401)
        self.assertEqual(self.fetch("/api/device", cookie=two)[2]["member"], "Morgan")

    def test_revoked_client_receives_no_in_flight_reply(self):
        cookie = self.enroll()

        def answer_after_revocation(prompt, history):
            self.state.remove_member(self.member)
            return "This reply must stay private."

        with patch.object(self.model, "ask", side_effect=answer_after_revocation):
            status, _, payload = self.fetch("/api/ask", {"prompt": "Hello"}, cookie)
        self.assertEqual(status, 401)
        self.assertNotIn("answer", payload)

    def test_host_origin_and_payload_limits(self):
        self.assertEqual(self.fetch("/api/device", host="wrong.example")[0], 421)
        code = self.state.issue(self.member)
        self.assertEqual(self.fetch("/api/pair", {"code": code}, origin="https://wrong.example")[0], 403)
        self.assertEqual(self.fetch("/api/pair", {"code": code, "extra": "unrecognized"})[0], 400)
        cookie = self.enroll(code)
        self.assertEqual(self.fetch("/api/ask", {"prompt": "x" * 4001}, cookie)[0], 400)
        self.assertEqual(self.fetch("/api/ask", {"prompt": "x", "history": None}, cookie)[0], 400)
        invalid_history = [{"role": "system", "content": "x"}, {"role": "assistant", "content": "y"}]
        self.assertEqual(self.fetch("/api/ask", {"prompt": "x", "history": invalid_history}, cookie)[0], 400)
        self.assertEqual(self.model.requests, [])

    def test_installable_client_is_served_with_same_origin_policy(self):
        status, headers, manifest = self.fetch("/manifest.webmanifest")
        self.assertEqual(status, 200)
        self.assertEqual(headers.get_content_type(), "application/manifest+json")
        self.assertEqual(headers["Cache-Control"], "no-store")
        self.assertIn("manifest-src 'self'", headers["Content-Security-Policy"])
        self.assertEqual(json.loads(manifest)["start_url"], "/")
        self.assertIn(b"Bymyself", self.fetch("/")[2])
        self.assertEqual(self.fetch("/api/ask")[0], 404)

    def test_dns_sd_advertisement_and_lan_proxy_use_the_same_address(self):
        details = self.state.details()
        with patch("device.__main__.shutil.which", return_value="/bin/avahi-publish-service"):
            with patch("device.__main__.subprocess.call", return_value=0) as launch:
                self.assertEqual(announce(details), 0)
                launch.assert_called_once_with([
                    "avahi-publish-service", "--", "Bymyself Home", "_bymyself._tcp", "443",
                    f"url={ORIGIN}/", f"id={details['id']}",
                ])
        cert = self.state.path.parent / "certificate.pem"
        key = self.state.path.parent / "key.pem"
        cert.touch()
        key.touch()
        args = argparse.Namespace(lan_address="192.168.4.8", lan_subnet="192.168.4.0/24",
                                  certificate=str(cert), key=str(key), port=8976)
        config = proxy_config(details, args)
        self.assertIn(ORIGIN, config)
        self.assertIn("bind 192.168.4.8", config)
        self.assertIn("remote_ip 192.168.4.0/24", config)
        self.assertIn("reverse_proxy 127.0.0.1:8976", config)
        args.lan_address = "8.8.8.8"
        with self.assertRaises(ValueError):
            proxy_config(details, args)
        for invalid in ("http://family.local", "https://host/user", "https://user@host", "https://host:0"):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                origin_for(invalid)


class ModelTests(unittest.TestCase):
    def test_chat_uses_local_model_and_bounded_messages(self):
        model = LocalModel("qwen2.5-coder:1.5b")
        tags = {"models": [{"name": model.name}]}
        response = {"message": {"content": "A local reply."}}
        with patch.object(model, "request", side_effect=[tags, response]) as request:
            model.verify_model()
            self.assertEqual(model.ask("Explain this", []), "A local reply.")
        self.assertEqual(request.call_args_list[0].args, ("GET", "/api/tags"))
        method, path, payload = request.call_args_list[1].args
        self.assertEqual((method, path), ("POST", "/api/chat"))
        self.assertEqual(json.loads(payload)["messages"], [{"role": "user", "content": "Explain this"}])
        self.assertEqual(json.loads(payload)["options"]["num_predict"], 512)

    def test_offline_route_check_rejects_a_default_route(self):
        with patch("device.__main__.subprocess.check_output", return_value='[{"dst":"default"}]'):
            with self.assertRaisesRegex(ValueError, "default route"):
                isolation_check("eth0", "192.168.4.8")
        with patch("device.__main__.subprocess.check_output", side_effect=[
            '[{"dst":"192.168.4.0/24"}]', '[]', '[{"addr_info":[{"local":"192.168.4.8"}]}]',
        ]):
            isolation_check("eth0", "192.168.4.8")


if __name__ == "__main__":
    unittest.main()
