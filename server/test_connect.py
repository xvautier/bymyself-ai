from contextlib import closing
import json
from pathlib import Path
import socket
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import MagicMock, patch

import connect


def item(item_id, title, text):
    return f"<item><guid>{item_id}</guid><title>{title}</title><description>{text}</description></item>"


def rss(*entries):
    return ("<rss version='2.0'><channel>" + "".join(entries) + "</channel></rss>").encode()


class ConnectorTests(unittest.TestCase):
    def setUp(self):
        self.tmp = TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.folder = Path(self.tmp.name)
        self.state_dir = self.folder / "state"
        self.state = connect.open_state(self.state_dir, ["fixture"])
        self.addCleanup(self.state.close)

    def test_append_restart_and_partial_lines(self):
        path = self.folder / "records"
        first = {"external_id": "one", "text": "  first\n", "title": "Log"}
        second = {"external_id": "two", "text": "second"}
        path.write_bytes((json.dumps(first) + "\n" + json.dumps(second)).encode())
        captured = []
        self.assertEqual(1, connect.jsonl_once(path, self.state, captured.append))
        with path.open("ab") as file:
            file.write(b"\n")
        with closing(connect.open_state(self.state_dir, ["fixture"])) as resumed:
            self.assertEqual(1, connect.jsonl_once(path, resumed, captured.append))
            self.assertEqual(0, connect.jsonl_once(path, resumed, captured.append))
        self.assertEqual([first, second], captured)

    def test_jsonl_retries_unacknowledged_line_and_replays_replacement(self):
        path = self.folder / "records"
        first = b'{"external_id":"one","text":"first"}\n'
        second = b'{"external_id":"two","text":"second"}\n'
        path.write_bytes(first + second)
        seen = []

        def unstable_send(event):
            if event["external_id"] == "two":
                raise connect.TemporaryFailure("busy")
            seen.append(event["external_id"])

        with self.assertRaises(connect.TemporaryFailure):
            connect.jsonl_once(path, self.state, unstable_send)
        self.assertEqual(len(first), self.state.execute("SELECT offset FROM checkpoint").fetchone()[0])
        connect.jsonl_once(path, self.state, lambda event: seen.append(event["external_id"]))
        self.assertEqual(["one", "two"], seen)
        replacement = self.folder / "replacement"
        replacement.write_bytes(b'{"external_id":"three","text":"new file"}\n')
        replacement.replace(path)
        connect.jsonl_once(path, self.state, lambda event: seen.append(event["external_id"]))
        self.assertEqual("three", seen[-1])

    def test_invalid_input_stops_at_last_receipt(self):
        path = self.folder / "invalid.jsonl"
        first = b'{"external_id":"a","text":"accepted"}\n'
        path.write_bytes(first + b'{"external_id":"bad"}\n' + first)
        seen = []
        with self.assertRaisesRegex(connect.ConnectorError, "Row at byte"):
            connect.jsonl_once(path, self.state, seen.append)
        self.assertEqual(1, len(seen))
        self.assertEqual(len(first), self.state.execute("SELECT offset FROM checkpoint").fetchone()[0])

    def test_feed_spool_survives_restart_and_source_changes(self):
        address = "https://bulletin.example/feed.xml?key=private"
        xml = rss(item("a", "Roads", "Open"), item("b", "Park", "Closes at five"))
        fetch = MagicMock(return_value=(xml, {"If-None-Match": '"1"'}))
        seen = {}

        def partial_send(event):
            if event["title"] == "Park":
                raise connect.TemporaryFailure("retry")
            seen[event["external_id"]] = event

        with self.assertRaises(connect.TemporaryFailure):
            connect.rss_once(address, self.state, partial_send, fetch)
        with closing(connect.open_state(self.state_dir, ["fixture"])) as resumed:
            collect = lambda event: seen.update({event["external_id"]: event})
            self.assertEqual(2, connect.rss_once(address, resumed, collect, fetch))
            fetch.assert_called_once_with(address, {})
            self.assertEqual(2, len(seen))
            self.assertNotIn("private", str(list(seen.values())))
            # A provider correction to the same GUID is an immutable new revision.
            fetch.return_value = (rss(item("a", "Roads", "Closed")), {"If-None-Match": '"2"'})
            self.assertEqual(1, connect.rss_once(address, resumed, collect, fetch))
            self.assertEqual(3, len(seen))
            fetch.return_value = (None, {"If-None-Match": '"2"'})
            self.assertEqual(0, connect.rss_once(address, resumed, collect, fetch))
            fetch.assert_called_with(address, {"If-None-Match": '"2"'})

    def test_atom_and_restricted_xml(self):
        xml = b'<feed xmlns="http://www.w3.org/2005/Atom"><entry><id>e</id><title>Notice</title><summary>A river survey.</summary></entry></feed>'
        events = list(connect.feed_events(xml, "https://river.example/feed"))
        self.assertEqual("A river survey.\n\nFeed host: river.example", events[0]["text"])
        self.assertEqual(events, list(connect.feed_events(xml, "https://river.example/feed")))
        for bad in (b"not xml", b"<data/>", b"<!DOCTYPE rss><rss><channel/></rss>",
                    rss(item("x", "A" * 241, "Exceeds title limit"))):
            with self.subTest(bad=bad[:12]), self.assertRaises(connect.ConnectorError):
                list(connect.feed_events(bad, "https://river.example/feed"))

    def test_feed_preserves_item_links_and_publisher_dates_as_text(self):
        address = "https://bulletin.example/updates/feed.xml?key=private"
        document = rss("<item><guid>x</guid><title>Schedules</title><link>week-12</link>"
                       "<pubDate>Mon, 30 Nov 2026 10:00:00 GMT</pubDate></item>")
        event = next(connect.feed_events(document, address))
        self.assertIn("Original: https://bulletin.example/updates/week-12", event["text"])
        self.assertIn("Published: Mon, 30 Nov 2026 10:00:00 GMT", event["text"])
        self.assertNotIn("private", event["text"])
        atom = b"""<feed xmlns="http://www.w3.org/2005/Atom" xml:base="/posts/">
          <entry><id>e</id><title>News</title><link rel="self" href="api/1"/>
          <link rel="alternate" href="read/1" type="text/html"/>
          <published>2026-11-29</published><updated>2026-11-30</updated></entry></feed>"""
        event = next(connect.feed_events(atom, address))
        self.assertIn("Original: https://bulletin.example/posts/read/1", event["text"])
        self.assertNotIn("api/1", event["text"])
        self.assertIn("Published: 2026-11-29", event["text"])
        self.assertIn("Updated: 2026-11-30", event["text"])
        revised = next(connect.feed_events(atom.replace(b"2026-11-30", b"2026-12-01"), address))
        self.assertNotEqual(event["external_id"], revised["external_id"])

    def test_feed_public_https_only_and_direct_endpoint(self):
        candidate = "https://calendar.example/feed.xml"
        approved = (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.215.14", 443))
        loopback = (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("127.0.0.1", 443))
        for address in ("127.0.0.1", "::1", "fe80::1", "10.0.0.5", "239.0.0.1", "64:ff9b::1"):
            self.assertFalse(connect.public_address(address))
        with patch.object(connect.socket, "getaddrinfo", return_value=[approved, loopback]), \
                patch.object(connect, "PinnedHTTPS") as transport:
            with self.assertRaises(connect.ConnectorError):
                connect.fetch_feed(candidate, {})
            transport.assert_not_called()
        for url in ("http://calendar.example/feed", "https://user@calendar.example/feed", "https://calendar.example:8765/feed"):
            with self.subTest(url=url), self.assertRaises(connect.ConnectorError):
                connect.fetch_feed(url, {})
        with patch.object(connect.socket, "getaddrinfo", return_value=[approved]) as dns, \
                patch.object(connect, "PinnedHTTPS") as transport:
            response = transport.return_value.getresponse.return_value
            response.status = 302
            with self.assertRaisesRegex(connect.ConnectorError, "direct"):
                connect.fetch_feed(candidate, {})
            dns.assert_called_once()
            self.assertEqual(("calendar.example", approved), transport.call_args.args[:2])
            args = transport.return_value.request.call_args
            self.assertNotIn("Authorization", args.kwargs["headers"])

    @unittest.skipUnless(sys.platform == "darwin", "Darwin extended ACL semantics")
    def test_rejects_extended_acls_on_tokens_spool_and_directory(self):
        token = self.folder / "fixture.token"
        token.write_text("synthetic-token")
        token.chmod(0o600)
        checkpoint = next(self.state_dir.glob("*.sqlite3"))
        for path, permission, access in (
            (token, "read", lambda: connect.read_token(token)),
            (checkpoint, "read", lambda: connect.open_state(self.state_dir, ["fixture"])),
            (self.state_dir, "list,search", lambda: connect.open_state(self.state_dir, ["fixture"])),
        ):
            with self.subTest(path=path.name):
                subprocess.run(["chmod", "+a", "everyone allow " + permission, str(path)], check=True)
                try:
                    with self.assertRaisesRegex(ValueError, "extended ACLs"):
                        access()
                finally:
                    subprocess.run(["chmod", "-N", str(path)], check=True)

    def test_token_file_and_loopback_delivery_scope(self):
        path = self.folder / "source-token"
        path.write_text("synthetic-key\n")
        path.chmod(0o600)
        self.assertEqual("synthetic-key", connect.read_token(path))
        if connect.os.name == "posix":
            path.chmod(0o644)
            with self.assertRaises(connect.ConnectorError):
                connect.read_token(path)
        self.assertEqual(("::1", 8765), connect.literal_local_server("http://[::1]:8765"))
        with self.assertRaises(connect.ConnectorError):
            connect.literal_local_server("https://remote.example")
        receipt = MagicMock()
        receipt.status = 200
        receipt.read.return_value = b'{"duplicate":true,"id":17}'
        with patch.object(connect.http.client, "HTTPConnection") as transport:
            transport.return_value.getresponse.return_value = receipt
            connect.send_event(("127.0.0.1", 8765), "source-id", "synthetic-key",
                               {"external_id":"a", "text":"entry"})
            method, path, body, headers = transport.return_value.request.call_args.args
            self.assertEqual(("POST", "/api/ingest/source-id"), (method, path))
            self.assertEqual("Bearer synthetic-key", headers["Authorization"])
            self.assertNotIn(b"synthetic-key", body)
            receipt.status = 409
            with self.assertRaisesRegex(connect.ConnectorError, "409"):
                connect.send_event(("127.0.0.1", 8765), "source-id", "synthetic-key", {})


if __name__ == "__main__":
    unittest.main()
