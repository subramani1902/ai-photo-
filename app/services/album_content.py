"""Native private flipbooks; isolated SQLite metadata and approved Firestore showcase."""

from contextlib import contextmanager
from copy import deepcopy
from datetime import date, datetime, time as daytime, timedelta, timezone
import hashlib
import hmac
import json
import secrets
import sqlite3
import time
from uuid import uuid4
from zoneinfo import ZoneInfo

from argon2 import PasswordHasher
from argon2.exceptions import VerificationError

from app.core.firebase import get_firestore_client
from app.services.album_media import AlbumError, AlbumMedia, AlbumTokens, identifier
from app.services.homepage_content import has_website_permission

MAX_ALBUMS, MAX_PAGES = 200, 500
CATEGORIES = {"traditional", "wedding", "reception", "engagement", "celebration", "other"}
SETTINGS = ("title", "customer_names", "event_name", "event_id", "category", "event_date", "description", "display_mode", "source_layout", "private", "allow_download", "expires_on", "customer_uid")
PASSWORDS = PasswordHasher()


def clean_settings(value):
    result = {}
    for key, maximum, required in (("title", 100, True), ("customer_names", 150, False), ("event_name", 150, True), ("description", 400, False)):
        field = value.get(key, "")
        if (not isinstance(field, str) or len(field) > maximum or (required and not field.strip())
                or any(ord(c) < 32 and c not in "\n\r\t" for c in field)):
            raise AlbumError("Check the album title, customer names, event and description limits.")
        result[key] = field.strip()
    for key, default, choices in (("category", "traditional", CATEGORIES), ("display_mode", "auto", {"auto", "single", "double"}), ("source_layout", "spreads", {"spreads", "pages"})):
        result[key] = value.get(key, default)
        if not isinstance(result[key], str) or result[key] not in choices:
            raise AlbumError("Choose one of the displayed album layout options.")
    for key in ("event_date", "expires_on"):
        result[key] = value.get(key, "")
        try:
            if not isinstance(result[key], str) or len(result[key]) not in {0, 10}:
                raise ValueError()
            if result[key] and date.fromisoformat(result[key]).isoformat() != result[key]:
                raise ValueError()
            if key == "expires_on" and result[key] and date.fromisoformat(result[key]).year > 2199:
                raise ValueError()
        except ValueError:
            raise AlbumError("Choose a valid event or expiry date.") from None
    for key, default in (("private", True), ("allow_download", False)):
        result[key] = value.get(key, default)
        if type(result[key]) is not bool:
            raise AlbumError("Choose valid album privacy and download settings.")
    customer_uid = value.get("customer_uid", "")
    if (not isinstance(customer_uid, str) or len(customer_uid) > 128 or customer_uid != customer_uid.strip()
            or any(ord(char) < 32 or ord(char) == 127 for char in customer_uid)):
        raise AlbumError("Enter a valid customer Firebase account ID.")
    result["customer_uid"] = customer_uid
    if customer_uid and not result["private"]:
        raise AlbumError("Albums assigned to a customer must remain private.")
    event_id = value.get("event_id")
    if event_id is not None and (type(event_id) is not int or event_id < 1):
        raise AlbumError("Choose a valid existing wedding event.")
    result["event_id"] = event_id
    if customer_uid and result["expires_on"]:
        raise AlbumError("Assigned wedding albums stay available until they are archived or removed.")
    return result


def expired(settings, now=None):
    if not settings.get("expires_on"):
        return False
    end = datetime.combine(date.fromisoformat(settings["expires_on"]) + timedelta(days=1), daytime.min, ZoneInfo("Asia/Kolkata"))
    return (now or datetime.now(timezone.utc)) >= end


def safe_page(page):
    return {key: page[key] for key in ("id", "width", "height", "name")}


def admin_album(doc):
    draft = doc["draft"]
    return {"id": doc["id"], "revision": doc["revision"], "settings": {key: draft[key] for key in SETTINGS},
            "password_protected": bool(draft.get("password_hash")), "pages": [safe_page(page) for page in draft["pages"]],
            "cover": safe_page(draft["cover"]) if draft.get("cover") else None, "has_pdf": bool(draft.get("pdf_id")),
            "published": doc.get("published") is not None, "has_changes": draft != doc.get("published"),
            "share_active": bool(doc.get("share_hash")), "deleted": bool(doc.get("deleted_at")),
            "public_sync_pending": doc.get("public_sync_pending", False)}


class AlbumStore:
    def __init__(self, client=None, media=None, tokens=None):
        self.client = client
        self.media = media or AlbumMedia()
        self.tokens = tokens or AlbumTokens()
        self.database = self.media.root / "catalogue.sqlite3"
        with self.connection() as connection:
            connection.execute("CREATE TABLE IF NOT EXISTS native_albums (id TEXT PRIMARY KEY, document TEXT NOT NULL)")
            connection.execute("""CREATE TABLE IF NOT EXISTS album_reviews (
                review_id TEXT PRIMARY KEY, album_id TEXT NOT NULL, access_version INTEGER NOT NULL,
                customer_uid TEXT NOT NULL, page_id TEXT NOT NULL, page_name TEXT NOT NULL,
                kind TEXT NOT NULL, message TEXT NOT NULL, created_at INTEGER NOT NULL,
                resolved_at INTEGER)""")
            connection.execute("CREATE INDEX IF NOT EXISTS album_reviews_pending ON album_reviews (album_id, access_version, resolved_at)")
            connection.execute("""CREATE TABLE IF NOT EXISTS album_approvals (
                album_id TEXT PRIMARY KEY, access_version INTEGER NOT NULL,
                customer_uid TEXT NOT NULL, approved_at INTEGER NOT NULL)""")

    def firestore(self):
        if self.client is None:
            self.client = get_firestore_client()
        return self.client

    def authorize(self, principal):
        if not has_website_permission(self.firestore(), principal, "website_album_admins", "manage_albums"):
            raise AlbumError("This account cannot manage the studio albums.", 403)

    def reply(self, doc, **extra):
        result = {"album": admin_album(doc), **extra}
        if not doc.get("deleted_at") and doc["draft"]["pages"]:
            result["preview_session"] = self.manifest(doc, preview=True)["session"]
        return result

    @contextmanager
    def connection(self):
        connection = sqlite3.connect(self.database, timeout=15, isolation_level=None)
        try:
            connection.execute("PRAGMA journal_mode=WAL")
            yield connection
        finally:
            connection.close()

    def read(self, album_id, *, include_deleted=False, connection=None):
        identifier(album_id)
        if connection is None:
            with self.connection() as current:
                return self.read(album_id, include_deleted=include_deleted, connection=current)
        row = connection.execute("SELECT document FROM native_albums WHERE id = ?", (album_id,)).fetchone()
        if row is None:
            raise AlbumError("Album unavailable.", 404)
        doc = json.loads(row[0])
        doc["draft"].setdefault("customer_uid", "")
        doc["draft"].setdefault("event_id", None)
        if doc.get("published"):
            doc["published"].setdefault("customer_uid", "")
            doc["published"].setdefault("event_id", None)
        if doc.get("deleted_at") and not include_deleted:
            raise AlbumError("Album unavailable.", 404)
        return doc

    def list(self):
        with self.connection() as connection:
            records = [json.loads(row[0]) for row in connection.execute("SELECT document FROM native_albums")]
            pending = {doc["id"]: connection.execute(
                "SELECT count(*) FROM album_reviews WHERE album_id = ? AND resolved_at IS NULL",
                (doc["id"],)).fetchone()[0] for doc in records}
        return {"albums": [{"id": doc["id"], "revision": doc["revision"], "title": doc["draft"]["title"],
                            "event_name": doc["draft"]["event_name"], "page_count": len(doc["draft"]["pages"]),
                            "published": doc.get("published") is not None, "private": doc["draft"]["private"],
                            "deleted": bool(doc.get("deleted_at")), "pending_review_count": pending[doc["id"]]}
                           for doc in records],
                "limits": {"albums": MAX_ALBUMS, "pages": MAX_PAGES, "image_mb": 40, "pdf_mb": 80},
                "public_sync_pending": any(doc.get("public_sync_pending") for doc in records)}

    def mutate(self, album_id, revision, action, *, include_deleted=False):
        with self.connection() as connection:
            connection.execute("BEGIN IMMEDIATE")
            try:
                doc = self.read(album_id, include_deleted=include_deleted, connection=connection)
                if type(revision) is not int or revision != doc["revision"]:
                    raise AlbumError("This album changed in another tab. Check status before trying again.", 409)
                action(doc)
                doc["revision"] += 1
                doc["updated_at"] = int(time.time())
                connection.execute("UPDATE native_albums SET document = ? WHERE id = ?", (json.dumps(doc), album_id))
                connection.execute("COMMIT")
            except Exception:
                connection.execute("ROLLBACK")
                raise
        return doc

    def save(self, fields, revision=0, album_id=None, *, password_action="keep", password=""):
        settings = clean_settings(fields)
        if password_action not in {"keep", "set", "remove"}:
            raise AlbumError("Choose a password action.")
        if password_action == "set" and (not isinstance(password, str) or not 8 <= len(password) <= 128):
            raise AlbumError("Choose an album password between 8 and 128 characters.")
        password_hash = PASSWORDS.hash(password) if password_action == "set" else None
        if album_id is None:
            if revision != 0:
                raise AlbumError("Check status before creating the album.", 409)
            album_id = uuid4().hex
            draft = {**settings, "pages": [], "cover": None, "pdf_id": None, "password_hash": password_hash}
            doc = {"id": album_id, "revision": 1, "access_version": 1, "draft": draft, "published": None,
                   "share_hash": None, "deleted_at": None, "created_at": int(time.time()), "updated_at": int(time.time())}
            with self.connection() as connection:
                connection.execute("BEGIN IMMEDIATE")
                try:
                    if connection.execute("SELECT count(*) FROM native_albums").fetchone()[0] >= MAX_ALBUMS:
                        raise AlbumError("The album collection has reached its 200-album limit.")
                    connection.execute("INSERT INTO native_albums VALUES (?, ?)", (album_id, json.dumps(doc)))
                    connection.execute("COMMIT")
                except Exception:
                    connection.execute("ROLLBACK")
                    raise
        else:
            def action(doc):
                doc["draft"].update(settings)
                if password_action != "keep":
                    doc["draft"]["password_hash"] = password_hash
            doc = self.mutate(album_id, revision, action)
        return self.reply(doc)

    def upload_image(self, album_id, revision, data, filename, *, cover=False):
        before = self.read(album_id)
        if before["revision"] != revision:
            raise AlbumError("Check status before uploading again.", 409)
        pages, created = self.media.image(album_id, data, filename, split=not cover and before["draft"]["source_layout"] == "spreads")
        try:
            def action(doc):
                if cover:
                    doc["draft"]["cover"] = pages[0]
                else:
                    if len(doc["draft"]["pages"]) + len(pages) > MAX_PAGES:
                        raise AlbumError("An album can contain up to 500 physical pages.")
                    doc["draft"]["pages"].extend(pages)
            doc = self.mutate(album_id, revision, action)
        except Exception:
            self.media.discard(created); raise
        return self.reply(doc)

    def upload_pdf(self, album_id, revision, data):
        self.read(album_id)
        asset_id, created = self.media.pdf(album_id, data)
        try:
            doc = self.mutate(album_id, revision, lambda doc: doc["draft"].update(pdf_id=asset_id))
        except Exception:
            self.media.discard(created); raise
        return self.reply(doc)

    def replace_image(self, album_id, revision, page_id, data, filename):
        before = self.read(album_id)
        if before["revision"] != revision:
            raise AlbumError("Check status before replacing this page.", 409)
        if not any(page["id"] == page_id for page in before["draft"]["pages"]):
            raise AlbumError("Unknown album page.", 404)
        pages, created = self.media.image(album_id, data, filename)
        try:
            def action(doc):
                position = next((index for index, page in enumerate(doc["draft"]["pages"])
                                 if page["id"] == page_id), None)
                if position is None:
                    raise AlbumError("This page changed before it could be replaced.", 409)
                doc["draft"]["pages"][position] = pages[0]
            doc = self.mutate(album_id, revision, action)
        except Exception:
            self.media.discard(created)
            raise
        return self.reply(doc)

    def order(self, album_id, revision, page_ids):
        def action(doc):
            current = {page["id"]: page for page in doc["draft"]["pages"]}
            if len(page_ids) != len(current) or len(set(page_ids)) != len(current) or set(page_ids) != set(current):
                raise AlbumError("The page order must include each of this album’s pages exactly once.")
            doc["draft"]["pages"] = [current[page_id] for page_id in page_ids]
        return self.reply(self.mutate(album_id, revision, action))

    def remove_page(self, album_id, revision, page_id):
        def action(doc):
            if page_id == "cover":
                doc["draft"]["cover"] = None
            elif any(page["id"] == page_id for page in doc["draft"]["pages"]):
                doc["draft"]["pages"] = [page for page in doc["draft"]["pages"] if page["id"] != page_id]
            else:
                raise AlbumError("Unknown album page.", 404)
        return self.reply(self.mutate(album_id, revision, action))

    def sync_public(self):
        with self.connection() as connection:
            records = [json.loads(row[0]) for row in connection.execute("SELECT document FROM native_albums")]
        entries = []
        for doc in records:
            live = doc.get("published")
            if not doc.get("deleted_at") and live and not live["private"] and not expired(live):
                entries.append({"id": doc["id"], **{key: live[key] for key in ("title", "event_name", "category", "event_date", "description")}, "has_cover": bool(live.get("cover")) and not live.get("password_hash")})
        self.firestore().document("website_public/albums").set({"schema_version": 2, "albums": entries,
            "updated_at": datetime.now(timezone.utc), "revision": max([doc["updated_at"] for doc in records] or [1])}, timeout=15)
        with self.connection() as connection:
            connection.execute("BEGIN IMMEDIATE")
            try:
                for row in connection.execute("SELECT id, document FROM native_albums").fetchall():
                    doc = json.loads(row[1]); doc["public_sync_pending"] = False
                    connection.execute("UPDATE native_albums SET document = ? WHERE id = ?", (json.dumps(doc), row[0]))
                connection.execute("COMMIT")
            except Exception:
                connection.execute("ROLLBACK"); raise

    def publication(self, album_id, revision, *, publish, confirmed=False):
        def action(doc):
            draft = doc["draft"]
            if publish:
                if not draft["pages"]:
                    raise AlbumError("Upload album pages before publishing.")
                if not draft["private"] and confirmed is not True:
                    raise AlbumError("Confirm that you have permission to share this album publicly.")
                if expired(draft):
                    raise AlbumError("Choose an expiry date in the future before publishing.")
                if draft["allow_download"] and not draft.get("pdf_id"):
                    raise AlbumError("Upload the source PDF before enabling PDF downloads.")
                for page in draft["pages"] + ([draft["cover"]] if draft.get("cover") else []):
                    if not self.media.path(album_id, page["id"], "preview").is_file():
                        raise AlbumError("An album page is unavailable on the studio computer.", 503)
            doc["published"] = deepcopy(draft) if publish else None
            doc["access_version"] += 1
            doc["public_sync_pending"] = True
        doc = self.mutate(album_id, revision, action)
        try:
            self.sync_public()
            doc = self.read(album_id)
        except Exception:
            # Current server access checks already enforce publication/revocation.
            # A stale public listing can never grant access to an unpublished album.
            pass
        return self.reply(doc)

    def share(self, album_id, revision):
        token = secrets.token_urlsafe(32)
        def action(doc):
            doc["share_hash"] = hashlib.sha256(token.encode()).hexdigest()
            doc["access_version"] += 1
        doc = self.mutate(album_id, revision, action)
        return self.reply(doc, share_token=token)

    def delete(self, album_id, revision, *, restore=False):
        def action(doc):
            doc["deleted_at"] = None if restore else int(time.time())
            doc["published"] = None; doc["share_hash"] = None
            if restore:
                doc["draft"]["private"] = True
                doc["draft"]["allow_download"] = False
            doc["access_version"] += 1; doc["public_sync_pending"] = True
        doc = self.mutate(album_id, revision, action, include_deleted=restore)
        try:
            self.sync_public()
        except Exception:
            pass
        return self.reply(doc)

    def manifest(self, doc, *, preview=False, customer_uid=None):
        settings = doc["draft"] if preview else doc["published"]
        claims = {"a": doc["id"], "v": doc["access_version"], "r": doc["revision"], "mode": "draft" if preview else "published", "kind": "session"}
        seconds = 21600 if customer_uid else 720
        if customer_uid:
            claims["customer_uid"] = customer_uid
        return {"session": self.tokens.issue(claims, seconds=seconds), "expires_in": seconds,
                "album": {"id": doc["id"], **{key: settings[key] for key in SETTINGS if key not in {"private", "expires_on", "source_layout", "customer_uid", "event_id"}},
                          "pages": [safe_page(page) for page in settings["pages"]],
                          "cover": safe_page(settings["cover"]) if settings.get("cover") else None,
                          "has_pdf": bool(settings.get("pdf_id")), "preview": preview}}

    @staticmethod
    def customer_settings(doc, uid):
        live = doc.get("published")
        if (doc.get("deleted_at") or not live or not live["private"] or expired(live)
                or live.get("customer_uid") != uid):
            raise AlbumError("This album is not assigned to your account.", 404)
        return live

    def customer_albums(self, uid):
        with self.connection() as connection:
            records = [json.loads(row[0]) for row in connection.execute("SELECT document FROM native_albums")]
        albums = []
        for doc in records:
            try:
                live = self.customer_settings(doc, uid)
            except AlbumError:
                continue
            albums.append({"id": doc["id"], "title": live["title"], "event_name": live["event_name"],
                           "event_date": live["event_date"], "page_count": len(live["pages"]),
                           "has_cover": bool(live.get("cover"))})
        albums.sort(key=lambda album: (album["event_date"], album["title"]), reverse=True)
        return {"albums": albums}

    def open_customer_album(self, album_id, uid):
        doc = self.read(album_id)
        self.customer_settings(doc, uid)
        return self.manifest(doc, customer_uid=uid)

    def customer_reviews(self, album_id, uid):
        with self.connection() as connection:
            doc = self.read(album_id, connection=connection)
            self.customer_settings(doc, uid)
            version = doc["access_version"]
            rows = connection.execute(
                """SELECT review_id, page_id, page_name, kind, message, created_at, resolved_at
                   FROM album_reviews WHERE album_id = ? AND access_version = ? AND customer_uid = ?
                   ORDER BY created_at, review_id""", (album_id, version, uid)).fetchall()
            approval = connection.execute(
                """SELECT approved_at FROM album_approvals
                   WHERE album_id = ? AND access_version = ? AND customer_uid = ?""",
                (album_id, version, uid)).fetchone()
        return {"reviews": [{"id": row[0], "page_id": row[1], "page_name": row[2],
                             "kind": row[3], "message": row[4], "created_at": row[5],
                             "resolved": row[6] is not None} for row in rows],
                "approved": approval is not None, "approved_at": approval[0] if approval else None}

    def add_customer_review(self, album_id, uid, page_id, kind, message):
        if (kind not in {"comment", "correction"} or not isinstance(message, str)
                or not message.strip() or len(message.strip()) > 2000
                or any(ord(char) < 32 and char not in "\n\r\t" for char in message)):
            raise AlbumError("Enter a comment or correction request up to 2,000 characters.")
        review_id = uuid4().hex
        with self.connection() as connection:
            connection.execute("BEGIN IMMEDIATE")
            try:
                doc = self.read(album_id, connection=connection)
                live = self.customer_settings(doc, uid)
                page = next((item for item in live["pages"] if item["id"] == page_id), None)
                if page is None:
                    raise AlbumError("Choose a page from this album.", 404)
                count = connection.execute(
                    "SELECT count(*) FROM album_reviews WHERE album_id = ? AND customer_uid = ?",
                    (album_id, uid)).fetchone()[0]
                if count >= 1000:
                    raise AlbumError("This album has reached its review-comment limit.", 429)
                connection.execute(
                    """INSERT INTO album_reviews
                       (review_id, album_id, access_version, customer_uid, page_id, page_name, kind, message, created_at)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                    (review_id, album_id, doc["access_version"], uid, page_id, page["name"],
                     kind, message.strip(), int(time.time())))
                connection.execute("COMMIT")
            except Exception:
                connection.execute("ROLLBACK")
                raise
        return {"id": review_id}

    def approve_customer_album(self, album_id, uid):
        with self.connection() as connection:
            connection.execute("BEGIN IMMEDIATE")
            try:
                doc = self.read(album_id, connection=connection)
                live = self.customer_settings(doc, uid)
                if not live["pages"]:
                    raise AlbumError("This album has no pages to approve.", 409)
                approved_at = int(time.time())
                connection.execute(
                    """INSERT OR REPLACE INTO album_approvals
                       (album_id, access_version, customer_uid, approved_at) VALUES (?, ?, ?, ?)""",
                    (album_id, doc["access_version"], uid, approved_at))
                connection.execute("COMMIT")
            except Exception:
                connection.execute("ROLLBACK")
                raise
        return {"approved": True, "approved_at": approved_at}

    def admin_reviews(self, album_id):
        with self.connection() as connection:
            doc = self.read(album_id, connection=connection, include_deleted=True)
            version = doc["access_version"]
            rows = connection.execute(
                """SELECT review_id, access_version, customer_uid, page_id, page_name, kind, message, created_at, resolved_at
                   FROM album_reviews WHERE album_id = ?
                   ORDER BY created_at, review_id""", (album_id,)).fetchall()
            approval = connection.execute(
                """SELECT customer_uid, approved_at FROM album_approvals
                   WHERE album_id = ? AND access_version = ?""", (album_id, version)).fetchone()
        return {"reviews": [{"id": row[0], "access_version": row[1], "current_version": row[1] == version,
                             "customer_uid": row[2], "page_id": row[3], "page_name": row[4],
                             "kind": row[5], "message": row[6], "created_at": row[7],
                             "resolved": row[8] is not None}
                            for row in rows],
                "approved": approval is not None,
                "approved_at": approval[1] if approval else None}

    def resolve_review(self, album_id, review_id):
        with self.connection() as connection:
            cursor = connection.execute(
                """UPDATE album_reviews SET resolved_at = ?
                   WHERE review_id = ? AND album_id = ? AND resolved_at IS NULL""",
                (int(time.time()), review_id, album_id))
            if not cursor.rowcount:
                raise AlbumError("This review is unavailable or has already been handled.", 404)
        return {"resolved": True}

    def open(self, album_id, share_token="", password=""):
        doc = self.read(album_id)
        live = doc.get("published")
        if not live or expired(live):
            raise AlbumError("This album is unavailable or has expired.", 404)
        if live["private"]:
            actual = hashlib.sha256(share_token.encode()).hexdigest()
            if not doc.get("share_hash") or not hmac.compare_digest(actual, doc["share_hash"]):
                raise AlbumError("Use the private album link shared by the studio.", 401, "LINK_REQUIRED")
        if live.get("password_hash"):
            if not password:
                raise AlbumError("Enter the album password shared by the studio.", 401, "PASSWORD_REQUIRED")
            try:
                PASSWORDS.verify(live["password_hash"], password)
            except VerificationError:
                raise AlbumError("The album password is incorrect.", 401, "PASSWORD_REQUIRED") from None
        return self.manifest(doc)

    def access(self, album_id, token, *, kind="session"):
        claims = self.tokens.verify(token, kind=kind)
        if claims["a"] != album_id:
            raise AlbumError("Album access denied.", 403)
        doc = self.read(album_id)
        if claims.get("v") != doc["access_version"]:
            raise AlbumError("Album access changed. Open your link again.", 401, "SESSION_EXPIRED")
        if claims.get("mode") == "draft":
            if claims.get("r") != doc["revision"]:
                raise AlbumError("The draft changed. Open a new preview.", 401, "SESSION_EXPIRED")
            return doc, doc["draft"]
        live = doc.get("published")
        if claims.get("mode") != "published" or not live or expired(live):
            raise AlbumError("This album is unavailable or has expired.", 404)
        return doc, live
