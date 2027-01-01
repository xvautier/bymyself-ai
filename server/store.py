"""Local storage and authorization for a single BYMYSELF Server instance."""
import contextlib
import ctypes
import errno
import hashlib
import json
import os
from pathlib import Path
import secrets
import sqlite3
import stat
import sys
import tempfile
import time
import uuid

LEVELS = ("personal", "family", "community", "city", "country", "international", "open")
ENTRY_PAGE = 50
SESSION_LIFETIME = 8 * 60 * 60


class Problem(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


def digest(token):
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def key():
    return str(uuid.uuid4())


def string(data, field, limit, *, optional=False, byte_limit=False):
    value = data.get(field, "" if optional else None)
    if not isinstance(value, str):
        raise Problem(400, f"{field} must be text.")
    try:
        encoded = value.encode("utf-8")
    except UnicodeEncodeError:
        raise Problem(400, f"{field} must be valid Unicode.") from None
    size = len(encoded) if byte_limit else len(value)
    if "\x00" in value or size > limit or (not optional and not value.strip()):
        raise Problem(400, f"Invalid {field}. Maximum length is {limit}.")
    return value if field == "text" else value.strip()


def choice(data, field, allowed):
    value = data.get(field)
    if value not in allowed:
        raise Problem(400, f"Choose a valid {field}.")
    return value


def public_user(row):
    return {"id": row["id"], "name": row["name"], "owner": bool(row["owner"])}


SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, owner INTEGER NOT NULL DEFAULT 0,
    token_hash TEXT NOT NULL UNIQUE, active INTEGER NOT NULL DEFAULT 1);
CREATE UNIQUE INDEX IF NOT EXISTS one_owner ON users(owner) WHERE owner = 1;
CREATE UNIQUE INDEX IF NOT EXISTS active_names ON users(name COLLATE NOCASE) WHERE active = 1;
CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users, csrf TEXT NOT NULL, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS contexts (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, level TEXT NOT NULL, description TEXT NOT NULL,
    published INTEGER NOT NULL DEFAULT 0 CHECK (published = 0 OR level = 'open'));
CREATE TABLE IF NOT EXISTS grants (
    context_id TEXT NOT NULL REFERENCES contexts, user_id TEXT NOT NULL REFERENCES users,
    role TEXT NOT NULL CHECK(role IN ('reader','contributor')), PRIMARY KEY(context_id,user_id));
CREATE TABLE IF NOT EXISTS sources (
    id TEXT PRIMARY KEY, context_id TEXT NOT NULL REFERENCES contexts, name TEXT NOT NULL,
    kind TEXT NOT NULL, origin TEXT NOT NULL, token_hash TEXT UNIQUE, active INTEGER NOT NULL DEFAULT 1);
CREATE INDEX IF NOT EXISTS source_context ON sources(context_id);
CREATE TABLE IF NOT EXISTS entries (
    id INTEGER PRIMARY KEY, context_id TEXT NOT NULL REFERENCES contexts,
    title TEXT NOT NULL, text TEXT NOT NULL, source TEXT NOT NULL, source_kind TEXT NOT NULL,
    origin TEXT NOT NULL, source_id TEXT REFERENCES sources, actor_id TEXT REFERENCES users, external_id TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    UNIQUE(source_id,external_id));
CREATE INDEX IF NOT EXISTS entry_context ON entries(context_id,id);
CREATE TABLE IF NOT EXISTS audit (
    id INTEGER PRIMARY KEY, actor_id TEXT NOT NULL REFERENCES users, context_id TEXT REFERENCES contexts,
    action TEXT NOT NULL, target TEXT, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')));
"""


class Database:
    def __init__(self, directory, *, rotate_owner=False):
        # SQLite, its journals, and bearer credentials belong to this OS account.
        if os.name != "posix":
            raise ValueError("This Server build requires a POSIX host with private file permissions.")
        import fcntl
        self.directory = Path(directory).expanduser().absolute()
        self.directory.mkdir(mode=0o700, parents=True, exist_ok=True)
        folder = os.open(self.directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            info = os.fstat(folder)
            if info.st_uid != os.getuid() or info.st_mode & 0o077:
                raise ValueError("Use a dedicated data directory owned by this account with mode 0700.")
            reject_extended_acl(folder)
        finally:
            os.close(folder)
        self.path = self.directory / "context.sqlite3"
        self.owner_file = self.directory / "owner-token"
        lock = os.open(self.directory / ".init.lock", os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
        try:
            fcntl.flock(lock, fcntl.LOCK_EX)
            fd = os.open(self.path, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
            try:
                check_private(fd)
            finally:
                os.close(fd)
            with contextlib.closing(self.connect()) as db:
                version = db.execute("PRAGMA user_version").fetchone()[0]
                if version not in (0, 1):
                    raise ValueError("Unsupported Server database version. Use a matching release.")
                db.execute("PRAGMA journal_mode=WAL")
                db.executescript(SCHEMA)
                db.execute("BEGIN IMMEDIATE")
                owner = db.execute("SELECT * FROM users WHERE owner=1").fetchone()
                credential = self._owner_credential(bool(owner), rotate_owner)
                if owner is None:
                    db.execute("INSERT INTO users (id,name,owner,token_hash) VALUES (?, 'Owner',1,?)",
                               (key(), digest(credential)))
                elif rotate_owner:
                    db.execute("UPDATE users SET token_hash=? WHERE id=?", (digest(credential), owner["id"]))
                    db.execute("DELETE FROM sessions WHERE user_id=?", (owner["id"],))
                elif digest(credential) != owner["token_hash"]:
                    raise ValueError("Owner credential mismatch. Restore owner-token or use --rotate-owner-token.")
                db.execute("PRAGMA user_version=1")
                db.commit()
        finally:
            os.close(lock)

    def _owner_credential(self, has_owner, rotate):
        if not rotate:
            try:
                fd = os.open(self.owner_file, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
            except FileNotFoundError:
                if has_owner:
                    raise ValueError("Owner credential missing. Restore owner-token or use --rotate-owner-token.") from None
            else:
                with os.fdopen(fd, "r", encoding="ascii") as stream:
                    check_private(fd)
                    token = stream.read(128).strip()
                    if len(token) != 43:
                        raise ValueError("Invalid owner-token. Restore it or use --rotate-owner-token.")
                    return token
        token = secrets.token_urlsafe(32)
        fd, name = tempfile.mkstemp(prefix=".owner-", dir=self.directory)
        try:
            with os.fdopen(fd, "w", encoding="ascii") as out:
                out.write(token + "\n")
                out.flush()
                os.fsync(out.fileno())
            os.replace(name, self.owner_file)
        finally:
            Path(name).unlink(missing_ok=True)
        return token

    def connect(self):
        db = sqlite3.connect(self.path, timeout=5, isolation_level=None)
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA foreign_keys=ON")
        return db

    @contextlib.contextmanager
    def transaction(self, write=False):
        with contextlib.closing(self.connect()) as db:
            db.execute("BEGIN IMMEDIATE" if write else "BEGIN")
            yield db
            db.commit()


def reject_extended_acl(fd):
    if sys.platform != "darwin":
        return
    # Match the native vault's ACL check. Darwin grants can exceed the POSIX mode.
    libc = ctypes.CDLL(None, use_errno=True)
    libc.acl_get_fd_np.argtypes = [ctypes.c_int, ctypes.c_int]
    libc.acl_get_fd_np.restype = ctypes.c_void_p
    acl = libc.acl_get_fd_np(fd, 0x100)  # ACL_TYPE_EXTENDED
    if acl:
        libc.acl_free(ctypes.c_void_p(acl))
        raise ValueError("Use a private data directory and files without extended ACLs.")
    if ctypes.get_errno() not in (errno.ENOENT, errno.ENOTSUP):
        raise ValueError("Could not verify the data file ACL.")


def check_private(fd):
    info = os.fstat(fd)
    if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise ValueError("Server data files must be private regular files owned by this account.")
    reject_extended_acl(fd)


def user_for_token(db, token):
    return db.execute("SELECT * FROM users WHERE active=1 AND token_hash=?", (digest(token),)).fetchone()


def login(db, token):
    user = user_for_token(db, token)
    if user is None:
        raise Problem(401, "Invalid access credential.")
    secret = secrets.token_urlsafe(32)
    csrf = secrets.token_urlsafe(24)
    now = int(time.time())
    db.execute("DELETE FROM sessions WHERE expires <= ?", (now,))
    db.execute("INSERT INTO sessions VALUES (?,?,?,?)", (digest(secret), user["id"], csrf, now + SESSION_LIFETIME))
    return secret, {"user": public_user(user), "csrf": csrf}


def session_user(db, token):
    return db.execute("""SELECT users.*, sessions.csrf FROM sessions JOIN users ON users.id=sessions.user_id
                         WHERE sessions.token_hash=? AND sessions.expires>? AND users.active=1""",
                      (digest(token), int(time.time()))).fetchone()


def owner_only(user):
    if not user or not user["owner"]:
        raise Problem(403 if user else 401, "Owner access required.")


def audit(db, actor, action, target=None, context=None):
    db.execute("INSERT INTO audit(actor_id, context_id, action, target) VALUES (?,?,?,?)",
               (actor["id"], context, action, target))


def create_user(db, user, data):
    owner_only(user)
    name = string(data, "name", 120)
    token = secrets.token_urlsafe(32)
    subject = {"id": key(), "name": name, "owner": False}
    try:
        db.execute("INSERT INTO users(id,name,token_hash) VALUES(?,?,?)", (subject["id"], name, digest(token)))
    except sqlite3.IntegrityError:
        raise Problem(409, "An active member already has that name.") from None
    audit(db, user, "member-created", subject["id"])
    return {"user": subject, "token": token}


def revoke_user(db, actor, user_id):
    owner_only(actor)
    changed = db.execute("UPDATE users SET active=0 WHERE id=? AND active=1 AND owner=0", (user_id,))
    if not changed.rowcount:
        raise Problem(404, "Active member not found.")
    db.execute("DELETE FROM sessions WHERE user_id=?", (user_id,))
    db.execute("DELETE FROM grants WHERE user_id=?", (user_id,))
    audit(db, actor, "member-revoked", user_id)


CONTEXTS = """SELECT c.*, CASE WHEN :owner THEN 'owner' WHEN g.role IS NOT NULL THEN g.role
                WHEN c.published=1 AND c.level='open' THEN 'reader' END AS role,
                (SELECT count(*) FROM entries e WHERE e.context_id=c.id) AS entry_count
                FROM contexts c LEFT JOIN grants g ON g.context_id=c.id AND g.user_id=:user
                WHERE (:owner OR g.role IS NOT NULL OR (c.published=1 AND c.level='open'))"""


def context_params(user):
    return {"owner": bool(user and user["owner"]), "user": user["id"] if user else None}


def context_object(row):
    return dict(row) | {"published": bool(row["published"])}


def contexts(db, user):
    return [context_object(r) for r in db.execute(CONTEXTS + " ORDER BY c.name COLLATE NOCASE,c.id", context_params(user))]


def context_for(db, user, context_id):
    row = db.execute(CONTEXTS + " AND c.id=:id", context_params(user) | {"id": context_id}).fetchone()
    if row is None:
        raise Problem(404, "Context not found.")
    return context_object(row)


def create_context(db, user, data):
    owner_only(user)
    name = string(data, "name", 160)
    description = string(data, "description", 2000, optional=True)
    level = choice(data, "level", LEVELS)
    context_id = key()
    db.execute("INSERT INTO contexts(id,name,level,description) VALUES(?,?,?,?)", (context_id, name, level, description))
    audit(db, user, "context-created", context=context_id)
    return context_for(db, user, context_id)


def publication(db, user, context, data):
    owner_only(user)
    published = data.get("published")
    if set(data) != {"published"} or type(published) is not bool or (published and context["level"] != "open"):
        raise Problem(400, "Only an open context can be explicitly published.")
    db.execute("UPDATE contexts SET published=? WHERE id=?", (published, context["id"]))
    audit(db, user, "published" if published else "unpublished", context=context["id"])


def change_level(db, user, context, data):
    owner_only(user)
    if set(data) != {"level"}:
        raise Problem(400, "Change the level separately from publishing.")
    level = choice(data, "level", LEVELS)
    if level != context["level"]:
        db.execute("UPDATE contexts SET level=?,published=0 WHERE id=?", (level, context["id"]))
        audit(db, user, "level-changed", level, context["id"])
        if context["published"]:
            audit(db, user, "unpublished", context=context["id"])


def delete_context(db, user, context, data):
    owner_only(user)
    if data.get("confirm_name") != context["name"]:
        raise Problem(400, "Enter the complete context name to confirm removal.")
    context_id = context["id"]
    db.execute("DELETE FROM entries WHERE context_id=?", (context_id,))
    db.execute("DELETE FROM sources WHERE context_id=?", (context_id,))
    db.execute("DELETE FROM grants WHERE context_id=?", (context_id,))
    db.execute("DELETE FROM audit WHERE context_id=?", (context_id,))
    db.execute("DELETE FROM contexts WHERE id=?", (context_id,))


def grant(db, user, context_id, data):
    owner_only(user)
    target = string(data, "user_id", 36)
    role = choice(data, "role", ("reader", "contributor"))
    if not db.execute("SELECT 1 FROM users WHERE id=? AND active=1 AND owner=0", (target,)).fetchone():
        raise Problem(404, "Active member not found.")
    db.execute("""INSERT INTO grants VALUES (?,?,?) ON CONFLICT(context_id,user_id)
                  DO UPDATE SET role=excluded.role""", (context_id, target, role))
    audit(db, user, "grant-" + role, target, context_id)


def create_source(db, user, context_id, data):
    owner_only(user)
    if data.get("authorized") is not True:
        raise Problem(400, "Confirm permission to collect this source in this context.")
    name = string(data, "name", 160)
    kind = choice(data, "kind", ("jsonl", "rss", "connector", "webhook"))
    origin = string(data, "origin", 500)
    token = secrets.token_urlsafe(32)
    source = {"id": key(), "name": name, "kind": kind, "origin": origin, "active": True}
    db.execute("INSERT INTO sources(id,context_id,name,kind,origin,token_hash) VALUES (?,?,?,?,?,?)",
               (source["id"], context_id, name, kind, origin, digest(token)))
    audit(db, user, "source-authorized", source["id"], context_id)
    return {"source": source, "token": token}


def source_action(db, user, context_id, source_id, rotate):
    owner_only(user)
    token = secrets.token_urlsafe(32) if rotate else None
    changed = db.execute("UPDATE sources SET token_hash=?,active=? WHERE id=? AND context_id=? AND active=1",
                         (digest(token) if token else None, bool(token), source_id, context_id))
    if not changed.rowcount:
        raise Problem(404, "Active source not found.")
    audit(db, user, "source-rotated" if rotate else "source-revoked", source_id, context_id)
    return {"token": token} if rotate else {"ok": True}


def entry_fields(data):
    return string(data, "title", 240, optional=True), string(data, "text", 65536, byte_limit=True)


def ingest(db, source_id, token, data):
    row = db.execute("SELECT * FROM sources WHERE id=? AND token_hash=? AND active=1",
                     (source_id, digest(token))).fetchone()
    if row is None:
        raise Problem(401, "Invalid source credential.")
    external_id = string(data, "external_id", 256)
    title, text = entry_fields(data)
    prior = db.execute("SELECT id,title,text FROM entries WHERE source_id=? AND external_id=?", (source_id, external_id)).fetchone()
    if prior:
        if (prior["title"], prior["text"]) != (title, text):
            raise Problem(409, "This event ID already identifies different content.")
        return {"id": prior["id"], "duplicate": True}
    changed = db.execute("""INSERT INTO entries(context_id,title,text,source,source_kind,origin,source_id,external_id)
                            VALUES(?,?,?,?,?,?,?,?)""", (row["context_id"], title, text, row["name"], row["kind"], row["origin"], source_id, external_id))
    return {"id": changed.lastrowid, "duplicate": False}


def add_manual(db, user, context, data):
    if not user or context["role"] not in ("owner", "contributor"):
        raise Problem(403 if user else 401, "Contributor access required.")
    title, text = entry_fields(data)
    cur = db.execute("INSERT INTO entries(context_id,title,text,source,source_kind,origin,actor_id) VALUES(?,?,?,?,?,?,?)",
                     (context["id"], title, text, user["name"], "manual", user["name"], user["id"]))
    return {"id": cur.lastrowid}


FIELDS = "id,title,text,source,source_kind,origin,external_id,created_at"


def page(db, context_id, before, user=None):
    # A matching display name is not proof of authorship. Only the signed-in
    # writer's own manual entries can be treated as their decisions in Home.
    sql = ("SELECT " + FIELDS + ", (actor_id=? AND source_kind='manual') IS TRUE AS authored "
           "FROM entries WHERE context_id=? AND (? IS NULL OR id<?) ORDER BY id DESC LIMIT ?")
    rows = [dict(r) for r in db.execute(sql, (user["id"] if user else None, context_id, before, before, ENTRY_PAGE + 1))]
    return {"entries": rows[:ENTRY_PAGE], "next_before": rows[ENTRY_PAGE - 1]["id"] if len(rows) > ENTRY_PAGE else None}


def export_lines(db, context_id):
    for row in db.execute("SELECT " + FIELDS + " FROM entries WHERE context_id=? ORDER BY id", (context_id,)):
        # Older vault importers keep message content but drop separate provenance fields.
        header = "\n".join(value for value in (
            row["title"], f"From {row['source']}", row["origin"], f"Received {row['created_at']}"
        ) if value)
        record = {"bymyself_entry": 1, "role": "user", "content": header + "\n\n" + row["text"], "timestamp": row["created_at"],
                  "title": row["title"], "source": row["source"], "source_kind": row["source_kind"],
                  "origin": row["origin"], "external_id": row["external_id"], "id": str(row["id"])}
        yield (json.dumps(record, ensure_ascii=False) + "\n").encode("utf-8")
