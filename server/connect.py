"""Send selected local JSON Lines records or a public RSS/Atom feed to BYMYSELF Server."""
import argparse
from contextlib import closing
import getpass
import hashlib
import http.client
import ipaddress
import json
import os
from pathlib import Path
import socket
import ssl
import sqlite3
import stat
import sys
import time
from urllib.parse import urljoin, urlsplit, urlunsplit
import uuid
import xml.etree.ElementTree as ET

import store


MAX_BODY = 512 * 1024
MAX_FEED = 2 * 1024 * 1024
TIMEOUT = 20


class ConnectorError(Exception):
    """An operator action is needed before retrying."""


class TemporaryFailure(Exception):
    """A remote service or connection is temporarily unavailable."""


def literal_local_server(value):
    parsed = urlsplit(value)
    if (parsed.scheme != "http" or parsed.username is not None or parsed.password is not None
            or parsed.path not in ("", "/") or parsed.query or parsed.fragment
            or parsed.hostname not in ("127.0.0.1", "::1")):
        raise ConnectorError("Use a local HTTP server such as http://127.0.0.1:8765.")
    return parsed.hostname, parsed.port or 80


def read_token(path):
    if path:
        fd = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0))
        with os.fdopen(fd, "rb") as f:
            info = os.fstat(fd)
            if not stat.S_ISREG(info.st_mode) or info.st_size > 1024:
                raise ConnectorError("The token file must be a small regular file.")
            if os.name == "posix" and (info.st_uid != os.geteuid() or info.st_mode & 0o077):
                raise ConnectorError("The token file must be owned by this account with mode 0600 or 0400.")
            store.reject_extended_acl(fd)
            token = f.read(1025).decode("ascii").strip()
    else:
        if not sys.stdin.isatty():
            raise ConnectorError("Use --token-file when running without a terminal.")
        token = getpass.getpass("Source token: ").strip()
    if not token or len(token) > 1024 or any(not 33 <= ord(c) <= 126 for c in token):
        raise ConnectorError("Enter the token issued for this source.")
    return token


def event_fields(raw):
    if not isinstance(raw, dict):
        raise ConnectorError("Expected a JSON object with external_id and text.")
    event = {}
    for key, maximum in (("external_id", 256), ("title", 240), ("text", 65536)):
        value = raw.get(key, "" if key == "title" else None)
        if not isinstance(value, str) or (key != "title" and not value.strip()):
            raise ConnectorError(f"Invalid or missing {key}.")
        if "\0" in value:
            raise ConnectorError(f"{key} contains a null character.")
        encoded = value.encode("utf-8")
        size = len(encoded) if key == "text" else len(value)
        if key != "text":
            value = value.strip()
        if size > maximum:
            raise ConnectorError(f"{key} exceeds the Server limit.")
        if key != "title" or value:
            event[key] = value
    return event


def send_event(endpoint, source_id, token, event):
    body = json.dumps(event, ensure_ascii=False).encode("utf-8")
    conn = http.client.HTTPConnection(*endpoint, timeout=TIMEOUT)
    try:
        conn.request("POST", f"/api/ingest/{source_id}", body, {
            "Content-Type": "application/json", "Authorization": "Bearer " + token,
        })
        response = conn.getresponse()
        if response.status == 429 or response.status >= 500:
            raise TemporaryFailure(f"Server returned HTTP {response.status}.")
        if response.status not in (200, 201):
            raise ConnectorError(f"Server refused the event (HTTP {response.status}). Check the source token, event ID and permissions.")
        receipt = json.loads(response.read(4096))
        if not isinstance(receipt, dict) or type(receipt.get("id")) is not int or type(receipt.get("duplicate")) is not bool:
            raise ConnectorError("The local Server returned an invalid event receipt.")
    except (OSError, http.client.HTTPException) as exc:
        raise TemporaryFailure("Could not complete delivery to the local Server.") from exc
    finally:
        conn.close()


def open_state(folder, identity):
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    key = hashlib.sha256(json.dumps(identity).encode()).hexdigest()
    path = folder / (key + ".sqlite3")
    directory = os.open(folder, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        info = os.fstat(directory)
        if info.st_uid != os.geteuid() or info.st_mode & 0o077:
            raise ConnectorError("Choose an owner-only checkpoint directory (mode 0700).")
        store.reject_extended_acl(directory)
        fd = os.open(path.name, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600, dir_fd=directory)
        try:
            store.check_private(fd)
        finally:
            os.close(fd)
    finally:
        os.close(directory)
    db = sqlite3.connect(path, timeout=TIMEOUT + 5)
    with db:
        db.execute("""CREATE TABLE IF NOT EXISTS checkpoint (
            id INTEGER PRIMARY KEY CHECK (id=1), device INTEGER, inode INTEGER,
            offset INTEGER, anchor TEXT, pending BLOB, conditions TEXT NOT NULL DEFAULT '{}'
        )""")
        db.execute("INSERT OR IGNORE INTO checkpoint (id) VALUES (1)")
    return db


def anchor(file, offset):
    start = max(0, offset - 256)
    file.seek(start)
    return hashlib.sha256(file.read(offset - start)).hexdigest()


def jsonl_once(path, state, send):
    fd = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0))
    with os.fdopen(fd, "rb") as stream:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode):
            raise ConnectorError("The JSON Lines input must be a regular file.")
        dev, ino, offset, prior_anchor = state.execute(
            "SELECT device, inode, offset, anchor FROM checkpoint WHERE id=1"
        ).fetchone()
        if offset is None:
            offset = 0
        elif ((dev, ino) != (info.st_dev, info.st_ino) or offset > info.st_size
              or anchor(stream, offset) != prior_anchor):
            print("Input was replaced or rewritten. Replaying available rows by event ID.", file=sys.stderr)
            offset = 0
        stream.seek(offset)
        count = 0
        # Use the size observed on open so an active writer cannot starve the next poll.
        while stream.tell() < info.st_size:
            begin = stream.tell()
            line = stream.readline(min(MAX_BODY + 2, info.st_size - begin))
            if len(line) > MAX_BODY + 1:
                raise ConnectorError(f"JSON Lines row at byte {begin} is too large.")
            if not line.endswith(b"\n"):
                break  # The producer may still be writing this row.
            if line.strip():
                try:
                    event = event_fields(json.loads(line.decode("utf-8")))
                    send(event)
                except ConnectorError as exc:
                    raise ConnectorError(f"Row at byte {begin} was not acknowledged. {exc}") from exc
                except (ValueError, RecursionError) as exc:
                    raise ConnectorError(f"Invalid JSON or Unicode at byte {begin}.") from exc
                count += 1
            offset = stream.tell()
            with state:
                state.execute("UPDATE checkpoint SET device=?, inode=?, offset=?, anchor=? WHERE id=1",
                              (info.st_dev, info.st_ino, offset, anchor(stream, offset)))
        return count


def public_address(address):
    ip = ipaddress.ip_address(address)
    if ip.version == 6:
        if ip not in ipaddress.ip_network("2000::/3") or ip.sixtofour or ip.teredo:
            return False
    return ip.is_global and not ip.is_multicast and not ip.is_reserved


class PinnedHTTPS(http.client.HTTPSConnection):
    """Connect to an already validated DNS result while verifying TLS for the hostname."""
    def __init__(self, host, address, deadline):
        super().__init__(host, timeout=TIMEOUT, context=ssl.create_default_context())
        self.address = address
        self.deadline = deadline

    def connect(self):
        family, kind, protocol, _, sockaddr = self.address
        raw = socket.socket(family, kind, protocol)
        try:
            raw.settimeout(max(0.1, self.deadline - time.monotonic()))
            raw.connect(sockaddr)
            self.sock = self._context.wrap_socket(raw, server_hostname=self.host)
        except BaseException:
            raw.close()
            raise


def fetch_feed(url, conditions):
    parsed = urlsplit(url)
    if (parsed.scheme != "https" or not parsed.hostname or parsed.port not in (443, None)
            or parsed.username is not None or parsed.password is not None or parsed.fragment
            or any(ord(c) < 33 or ord(c) > 126 for c in url)):
        raise ConnectorError("Use the public feed's direct HTTPS URL on port 443.")
    deadline = time.monotonic() + TIMEOUT
    host = parsed.hostname
    try:
        answers = socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)
    except OSError as exc:
        raise TemporaryFailure("Feed hostname could not be resolved.") from exc
    if not answers or any(not public_address(answer[4][0]) for answer in answers):
        raise ConnectorError("The feed hostname must resolve only to publicly routable addresses.")
    target = urlunsplit(("", "", parsed.path or "/", parsed.query, ""))
    for address in answers[:8]:
        if time.monotonic() >= deadline:
            break
        conn = PinnedHTTPS(host, address, deadline)
        try:
            conn.request("GET", target, headers={"User-Agent": "BYMYSELF-Server-Feed/1", **conditions})
            response = conn.getresponse()
            if response.status == 304 and conditions:
                return None, conditions
            if response.status == 429 or response.status >= 500:
                raise TemporaryFailure(f"Feed returned HTTP {response.status}.")
            if response.status != 200:
                raise ConnectorError(f"Feed returned HTTP {response.status}. Configure its direct public URL.")
            if response.getheader("Content-Encoding", "identity").lower() != "identity":
                raise ConnectorError("The feed must support uncompressed XML.")
            data = bytearray()
            while len(data) <= MAX_FEED:
                if time.monotonic() >= deadline:
                    raise TemporaryFailure("Feed read timed out.")
                chunk = response.read1(min(65536, MAX_FEED + 1 - len(data)))
                if not chunk:
                    break
                data.extend(chunk)
            if len(data) > MAX_FEED:
                raise ConnectorError("Feed exceeds 2 MiB.")
            next_conditions = {}
            for header, condition in (("ETag", "If-None-Match"), ("Last-Modified", "If-Modified-Since")):
                value = response.getheader(header)
                if value and len(value) <= 1024 and all(32 <= ord(c) < 127 for c in value):
                    next_conditions[condition] = value
            return bytes(data), next_conditions
        except ssl.SSLCertVerificationError as exc:
            raise ConnectorError("Feed TLS certificate verification failed.") from exc
        except (OSError, http.client.HTTPException):
            continue
        finally:
            conn.close()
    raise TemporaryFailure("Could not complete the HTTPS feed request.")


class FeedTree(ET.TreeBuilder):
    def doctype(self, name, pubid, system):
        raise ConnectorError("Feed XML must not contain a document type declaration.")


ATOM = "{http://www.w3.org/2005/Atom}"


def node_text(node, *names):
    for name in names:
        value = node.find(name)
        if value is not None:
            text = "".join(value.itertext()).strip()
            if text:
                return text
    return ""


def item_url(entry, prefix, base):
    if prefix:
        links = [link for link in entry.findall(ATOM + "link")
                 if link.get("rel", "alternate") == "alternate" and link.get("href")]
        preferred = next((link for link in links if link.get("type", "text/html") == "text/html"), None)
        link = preferred if preferred is not None else next(iter(links), None)
        candidate = link.get("href") if link is not None else ""
        if link is not None:
            base = urljoin(base, link.get(XML_BASE, ""))
    else:
        candidate = node_text(entry, "link")
        guid = entry.find("guid")
        if not candidate and guid is not None and guid.get("isPermaLink", "true") != "false":
            value = (guid.text or "").strip()
            if value.startswith(("http://", "https://")):
                candidate = value
    if not candidate or len(candidate) > 4096 or any(ord(c) < 32 for c in candidate):
        return ""
    try:
        resolved = urljoin(base, candidate)
        parts = urlsplit(resolved)
        if parts.scheme in ("http", "https") and parts.hostname and parts.username is None and parts.password is None:
            return resolved
    except ValueError:
        pass
    return ""


XML_BASE = "{http://www.w3.org/XML/1998/namespace}base"


def feed_events(data, url):
    try:
        root = ET.fromstring(data, parser=ET.XMLParser(target=FeedTree()))
    except ET.ParseError as exc:
        raise ConnectorError("The feed is not well-formed XML.") from exc
    if root.tag == "rss" and root.find("channel") is not None:
        entries = root.findall("channel/item")
        prefix = ""
    elif root.tag == ATOM + "feed":
        entries = root.findall(ATOM + "entry")
        prefix = ATOM
    else:
        raise ConnectorError("Expected an RSS 2.0 channel or an Atom 1.0 feed.")
    if len(entries) > 1000:
        raise ConnectorError("Feed exceeds 1,000 entries per poll.")
    parsed_url = urlsplit(url)
    public_origin = parsed_url.hostname
    # Only an item link from the document is displayed. Keep the configured feed's
    # query string out of the base used to resolve relative item references.
    base = urljoin(urlunsplit((parsed_url.scheme, parsed_url.netloc, parsed_url.path, "", "")),
                   root.get(XML_BASE, ""))
    for entry in entries:
        title = node_text(entry, prefix + "title")
        content = node_text(entry, prefix + "summary", prefix + "description", prefix + "content",
                            "{http://purl.org/rss/1.0/modules/content/}encoded") or title
        if not content:
            raise ConnectorError("Feed entry is missing both title and text.")
        link = item_url(entry, prefix, urljoin(base, entry.get(XML_BASE, "")))
        identity = node_text(entry, prefix + "id", "guid") or link
        published = node_text(entry, ATOM + "published", "pubDate", "{http://purl.org/dc/elements/1.1/}date")
        updated = node_text(entry, ATOM + "updated")
        provenance = [f"Feed host: {public_origin}"]
        for label, value in (("Original", link), ("Published", published), ("Updated", updated)):
            if value:
                provenance.append(f"{label}: {value}")
        text = content + "\n\n" + "\n".join(provenance)
        digest = hashlib.sha256(json.dumps([url, identity, title, text], ensure_ascii=False).encode()).hexdigest()
        yield event_fields({"external_id": "feed-" + digest, "title": title, "text": text})



def rss_once(url, state, send, fetch=fetch_feed):
    # Persist the complete snapshot before its first delivery. Restarts drain it even
    # if the upstream feed has changed or disappeared. Stable IDs cover a lost receipt.
    with state:
        state.execute("BEGIN IMMEDIATE")
        pending, validators = state.execute("SELECT pending, conditions FROM checkpoint WHERE id=1").fetchone()
        if pending is None:
            pending, conditions = fetch(url, json.loads(validators))
            if pending is None:
                return 0
            events = list(feed_events(pending, url))
            state.execute("UPDATE checkpoint SET pending=?, conditions=? WHERE id=1",
                          (pending, json.dumps(conditions)))
        else:
            events = list(feed_events(pending, url))
    for event in events:
        send(event)
    with state:
        state.execute("UPDATE checkpoint SET pending=NULL WHERE id=1 AND pending=?", (pending,))
    return len(events)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_subparsers(dest="mode", required=True)
    for name in ("jsonl", "rss"):
        mode = modes.add_parser(name)
        if name == "jsonl":
            mode.add_argument("--file", required=True, type=Path, help="Append-only UTF-8 JSON Lines file.")
        else:
            mode.add_argument("--url", required=True, help="Direct public HTTPS RSS or Atom URL.")
        mode.add_argument("--state-dir", type=Path, default=Path("~/.bymyself-connect"),
                          help="Private checkpoint and feed spool directory (default ~/.bymyself-connect).")
        mode.add_argument("--source", required=True, type=uuid.UUID, help="Registered source UUID.")
        mode.add_argument("--server", default="http://127.0.0.1:8765", help="Server on this machine.")
        mode.add_argument("--token-file", type=Path, help="Read the source token from a private file.")
        mode.add_argument("--once", action="store_true", help="Process the current input and exit.")
        mode.add_argument("--interval", type=int, default=5 if name == "jsonl" else 300, help="Seconds between polls.")
    args = parser.parse_args(argv)
    try:
        state_dir = args.state_dir.expanduser()
    except RuntimeError:
        parser.error("This account needs an explicit absolute --state-dir.")
    try:
        if not 1 <= args.interval <= 86400:
            raise ConnectorError("--interval must be between 1 and 86400 seconds.")
        endpoint = literal_local_server(args.server)
        token = read_token(args.token_file)
        source = str(args.source)
        def send(event):
            send_event(endpoint, source, token, event)
        location = str(args.file.absolute()) if args.mode == "jsonl" else args.url
        with closing(open_state(state_dir, [endpoint, source, args.mode, location])) as state:
            retry = 1
            while True:
                try:
                    if args.mode == "jsonl":
                        count = jsonl_once(args.file, state, send)
                    else:
                        count = rss_once(args.url, state, send)
                    if count or args.once:
                        print(f"Acknowledged {count} event(s).", flush=True)
                    if args.once:
                        return 0
                    retry = 1
                    time.sleep(args.interval)
                except TemporaryFailure as exc:
                    if args.once:
                        raise
                    print(f"{exc} Retrying in {retry}s.", file=sys.stderr, flush=True)
                    time.sleep(retry)
                    retry = min(retry * 2, 300)
    except KeyboardInterrupt:
        return 0
    except (ConnectorError, TemporaryFailure, OSError, ValueError, EOFError, sqlite3.Error) as exc:
        print(f"Connector stopped: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
