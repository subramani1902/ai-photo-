"""Draft album links and an explicitly published, public-only showcase."""

from copy import deepcopy
from datetime import date, datetime, timezone
import ipaddress
import json
import re
from urllib.parse import unquote, urlsplit
from uuid import uuid4

from app.core.firebase import get_firestore_client
from app.services.homepage_content import IMAGE_PATTERN, has_website_permission

MAX_ALBUMS = 200
CATEGORIES = {"traditional", "wedding", "reception", "engagement", "celebration", "other"}
ALBUM_ID = re.compile(r"^[a-f0-9]{32}$")
FIELDS = ("title", "event_name", "category", "event_date", "description", "album_url", "cover_url")


class AlbumError(ValueError):
    def __init__(self, message, status=422):
        super().__init__(message)
        self.status = status


def public_link(value, *, cover=False):
    if not isinstance(value, str) or len(value) > 1500:
        raise AlbumError("Use an HTTPS album or cover link up to 1,500 characters.")
    value = value.strip()
    if cover and (not value or IMAGE_PATTERN.fullmatch(value)):
        return value
    if (not value or any(c.isspace() for c in value)
            or any(ord(c) < 32 or ord(c) == 127 or c == "\\" for c in unquote(value))):
        raise AlbumError("Use a valid public HTTPS link.")
    try:
        parsed = urlsplit(value)
        host = (parsed.hostname or "").lower().rstrip(".")
        if (parsed.scheme != "https" or not host or parsed.username is not None
                or parsed.password is not None or parsed.port not in {None, 443}):
            raise ValueError()
        try:
            if not ipaddress.ip_address(host).is_global:
                raise AlbumError("Local and private network links cannot be published.")
        except ValueError:
            if (not re.fullmatch(r"[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?", host)
                    or "." not in host or not re.search(r"[a-z]", host.rsplit(".", 1)[-1])
                    or host.endswith((".localhost", ".local", ".internal", ".lan", ".test", ".invalid"))):
                raise AlbumError("Use a public website link, not a local network address.")
    except (ValueError, UnicodeError):
        raise AlbumError("Use a public HTTPS link without a login or custom port in the URL.") from None
    return value


def clean_album(value):
    def text(key, maximum, required=False):
        field = value.get(key, "")
        if (not isinstance(field, str) or len(field) > maximum
                or any(ord(c) < 32 or ord(c) == 127 for c in field)
                or (required and not field.strip())):
            raise AlbumError("Enter an album title, event name and description within the displayed limits.")
        return field.strip()
    result = {"title": text("title", 100, True), "event_name": text("event_name", 100, True),
              "description": text("description", 400), "category": value.get("category", "traditional"),
              "event_date": value.get("event_date", "")}
    if result["category"] not in CATEGORIES:
        raise AlbumError("Choose one of the displayed album categories.")
    event_date = result["event_date"]
    if not isinstance(event_date, str) or (event_date and not re.fullmatch(r"\d{4}-\d{2}-\d{2}", event_date)):
        raise AlbumError("Choose a valid event date.")
    if event_date:
        try:
            date.fromisoformat(event_date)
        except ValueError:
            raise AlbumError("Choose a valid event date.") from None
    result["album_url"] = public_link(value.get("album_url", ""))
    result["cover_url"] = public_link(value.get("cover_url", ""), cover=True)
    return result


def initial_state():
    return {"revision": 1, "albums": []}


def public_catalogue(state, now=None):
    albums = []
    for record in state["albums"]:
        if record.get("published") is not None:
            albums.append({"id": record["id"], **clean_album(record["published"])})
    return {"schema_version": 1, "revision": state["revision"], "albums": albums,
            "updated_at": now or datetime.now(timezone.utc)}


def admin_state(state):
    return {"revision": state["revision"], "albums": [
        {"id": record["id"], **record["draft"], "is_published": record.get("published") is not None,
         "has_changes": record["draft"] != record.get("published")}
        for record in state["albums"]]}


class AlbumStore:
    def __init__(self, client=None):
        self.client = client or get_firestore_client()
        self.reference = self.client.document("website_content/albums")
        self.public_reference = self.client.document("website_public/albums")

    def authorize(self, principal):
        if not has_website_permission(self.client, principal, "website_homepage_admins", "manage_homepage"):
            raise AlbumError("This account cannot manage the studio albums.", 403)

    def read(self):
        snapshot = self.reference.get(timeout=10)
        return snapshot.to_dict() if snapshot.exists else initial_state()

    def mutate(self, revision, action):
        from google.cloud import firestore

        @firestore.transactional
        def apply(transaction):
            snapshot = self.reference.get(transaction=transaction)
            state = snapshot.to_dict() if snapshot.exists else initial_state()
            if type(revision) is not int or state["revision"] != revision:
                raise AlbumError("Albums changed in another tab. Check status before saving again.", 409)
            now = datetime.now(timezone.utc)
            window = state.get("changes", {})
            if not window or (now - window["started_at"]).total_seconds() >= 60:
                window = {"started_at": now, "count": 0}
            if window["count"] >= 30:
                raise AlbumError("Too many album changes. Wait a minute before trying again.", 429)
            action(state)
            state["revision"] += 1
            window["count"] += 1
            state.update(changes=window, updated_at=now)
            # Leave headroom below Firestore's document limit, including draft and live copies.
            if len(json.dumps(state, default=str, ensure_ascii=False).encode("utf-8")) > 750_000:
                raise AlbumError("The album collection is full. Shorten long descriptions or links.")
            transaction.set(self.reference, state)
            transaction.set(self.public_reference, public_catalogue(state, now))
            return admin_state(state)

        return apply(self.client.transaction())

    def save(self, fields, revision, record_id=None):
        if record_id is not None and not ALBUM_ID.fullmatch(record_id):
            raise AlbumError("Unknown album.", 404)
        draft = clean_album(fields)
        new_id = uuid4().hex

        def action(state):
            if record_id is None:
                if len(state["albums"]) >= MAX_ALBUMS:
                    raise AlbumError("You can keep up to 200 albums in this collection.")
                state["albums"].append({"id": new_id, "draft": draft, "published": None})
            else:
                record = next((item for item in state["albums"] if item["id"] == record_id), None)
                if record is None:
                    raise AlbumError("Unknown album.", 404)
                record["draft"] = draft
        return self.mutate(revision, action)

    def publication(self, record_id, revision, *, publish, confirmed=False):
        if not ALBUM_ID.fullmatch(record_id):
            raise AlbumError("Unknown album.", 404)
        if publish and confirmed is not True:
            raise AlbumError("Confirm that you have permission to share this album publicly.")

        def action(state):
            record = next((item for item in state["albums"] if item["id"] == record_id), None)
            if record is None:
                raise AlbumError("Unknown album.", 404)
            record["published"] = deepcopy(clean_album(record["draft"])) if publish else None
        return self.mutate(revision, action)
