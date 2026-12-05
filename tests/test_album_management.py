import unittest
from copy import deepcopy
from types import SimpleNamespace
from unittest.mock import patch

from fastapi.testclient import TestClient

from app.api import albums
from app.core.firebase_tokens import FirebasePrincipal
from app.dependencies.firebase_auth import get_current_firebase_principal
from app.photo_gateway import app
from app.services.album_content import AlbumError, AlbumStore, clean_album, public_catalogue
from app.services.homepage_content import admin_document_id


class MemoryReference:
    def __init__(self, client, path):
        self.client, self.path = client, path

    def get(self, **kwargs):
        return SimpleNamespace(exists=self.path in self.client.documents,
                               to_dict=lambda: deepcopy(self.client.documents.get(self.path)))


class MemoryTransaction:
    def __init__(self, client):
        self.client, self.pending = client, {}

    def set(self, reference, value):
        self.pending[reference.path] = deepcopy(value)

    def commit(self):
        self.client.documents.update(self.pending)


class MemoryFirestore:
    def __init__(self):
        self.documents = {"events/sentinel": {"original_photo": "do-not-change"},
                          "customers/sentinel": {"email": "private@example.test"}}

    def document(self, path):
        return MemoryReference(self, path)

    def transaction(self):
        return MemoryTransaction(self)


def transactional(operation):
    def apply(transaction):
        result = operation(transaction)
        transaction.commit()
        return result
    return apply


class AlbumManagementTests(unittest.TestCase):
    def setUp(self):
        self.firestore = MemoryFirestore()
        self.store = AlbumStore(self.firestore)
        self.client = TestClient(app)
        self.actor = FirebasePrincipal("album-owner", "demo-studio", {"email": "owner@example.test", "email_verified": True})
        self.fields = {"title": "Wedding story", "event_name": "Test celebration", "category": "wedding",
                       "event_date": "2026-12-01", "description": "A traditional album.",
                       "album_url": "https://albums.example.com/view/celebration?mode=book#page=1", "cover_url": ""}
        for replacement in (patch.object(albums, "AlbumStore", return_value=self.store),
                            patch("google.cloud.firestore.transactional", transactional)):
            replacement.start()
            self.addCleanup(replacement.stop)
        self.addCleanup(app.dependency_overrides.clear)
        self.addCleanup(self.client.close)

    def sign_in(self, authorized=True):
        app.dependency_overrides[get_current_firebase_principal] = lambda: self.actor
        if authorized:
            self.firestore.documents["website_homepage_admins/" + admin_document_id(self.actor.uid)] = {
                "firebase_uid": self.actor.uid, "email": "owner@example.test", "permission": "manage_homepage", "enabled": True}

    def save(self, fields=None, revision=1, album_id=None):
        return self.client.post("/api/firebase/albums/save", json={**(fields or self.fields), "revision": revision, "album_id": album_id})

    def test_authentication_and_explicit_role_are_required(self):
        self.assertEqual(self.client.get("/api/firebase/albums/admin").status_code, 401)
        self.sign_in(False)
        self.assertEqual(self.client.get("/api/firebase/albums/admin").status_code, 403)
        self.sign_in(True)
        for claims in ({"actor_type": "gallery_client"}, {"email_verified": False}, {"email": "someone-else@example.test"}):
            actor = FirebasePrincipal(self.actor.uid, self.actor.project_id, {**self.actor.claims, **claims})
            app.dependency_overrides[get_current_firebase_principal] = lambda: actor
            self.assertEqual(self.save().status_code, 403)

    def test_draft_publish_edit_and_unpublish_preserve_the_live_snapshot_and_originals(self):
        self.sign_in()
        untouched = deepcopy({key: value for key, value in self.firestore.documents.items() if key.startswith(("events/", "customers/"))})
        draft = self.save()
        self.assertEqual(draft.status_code, 200)
        self.assertEqual(draft.headers["cache-control"], "private, no-store")
        saved = draft.json()
        record_id = saved["albums"][0]["id"]
        self.assertFalse(saved["albums"][0]["is_published"])
        self.assertEqual(self.firestore.documents["website_public/albums"]["albums"], [])
        endpoint = f"/api/firebase/albums/{record_id}"
        self.assertEqual(self.client.post(endpoint + "/publish", json={"revision": 2}).status_code, 422)
        published = self.client.post(endpoint + "/publish", json={"revision": 2, "confirm_public": True})
        self.assertEqual(published.status_code, 200)
        live = deepcopy(self.firestore.documents["website_public/albums"]["albums"])
        self.assertEqual(live[0]["album_url"], self.fields["album_url"])
        edited = self.save({**self.fields, "album_url": "https://albums.example.com/view/new"}, 3, record_id)
        self.assertEqual(edited.status_code, 200)
        self.assertTrue(edited.json()["albums"][0]["has_changes"])
        self.assertEqual(self.firestore.documents["website_public/albums"]["albums"], live)
        self.assertEqual(self.save(revision=3, album_id=record_id).status_code, 409)
        removed = self.client.post(endpoint + "/unpublish", json={"revision": 4})
        self.assertEqual(removed.status_code, 200)
        self.assertEqual(self.firestore.documents["website_public/albums"]["albums"], [])
        self.assertEqual(removed.json()["albums"][0]["album_url"], "https://albums.example.com/view/new")
        for key, value in untouched.items():
            self.assertEqual(self.firestore.documents[key], value)

    def test_links_dates_and_category_reject_unsafe_values_without_echoing_input(self):
        self.sign_in()
        for url in ("javascript:alert(1)", "http://albums.example.com", "//albums.example.com", "/gallery.html",
                    "https://localhost", "https://127.1/photo", "https://[::1]/photo", "https://192.168.0.1/photo",
                    "https://user:private-password@albums.example.com/", "https://albums.example.com/%0afoo",
                    "https://albums.example.com:8443/", "https://studio.local/photo", "https://albums.example.com\\@localhost/"):
            denied = self.save({**self.fields, "album_url": url})
            self.assertEqual(denied.status_code, 422, url)
            self.assertNotIn("private-password", denied.text)
        for change in ({"event_date": "2026-02-29"}, {"event_date": "0000-01-01"}, {"title": " "}, {"category": "private"}, {"cover_url": "file:///D:/original.jpg"}):
            self.assertEqual(self.save({**self.fields, **change}).status_code, 422)
        self.assertEqual(self.save({**self.fields, "event_date": "2028-02-29"}).status_code, 200)

    def test_public_projection_omits_drafts_admin_metadata_and_unknown_fields(self):
        published = {**self.fields, "customer_email": "private@example.test", "embedding": [1, 2, 3]}
        projection = public_catalogue({"revision": 5, "updated_by": "private-staff", "albums": [
            {"id": "a" * 32, "draft": {**self.fields, "title": "Unpublished changes"}, "published": published},
            {"id": "b" * 32, "draft": self.fields, "published": None}]})
        self.assertEqual(len(projection["albums"]), 1)
        self.assertEqual(projection["albums"][0]["title"], self.fields["title"])
        self.assertEqual(set(projection["albums"][0]), {"id", *self.fields.keys()})
        self.assertNotIn("updated_by", projection)

    def test_stale_revisions_rate_limits_and_invalid_payloads_do_not_write(self):
        self.sign_in()
        self.assertEqual(self.save(revision=True).status_code, 422)
        self.assertEqual(self.save({**self.fields, "customer_email": "secret@example.test"}).status_code, 422)
        self.assertNotIn("website_content/albums", self.firestore.documents)
        saved = self.save().json()
        self.firestore.documents["website_content/albums"]["changes"]["count"] = 30
        before = deepcopy(self.firestore.documents)
        self.assertEqual(self.save(revision=saved["revision"]).status_code, 429)
        self.assertEqual(self.firestore.documents, before)
        large = self.client.post("/api/firebase/albums/save", content=b"x" * 17000, headers={"Content-Type": "application/json"})
        self.assertEqual(large.status_code, 413)

    def test_album_limit_and_unknown_ids_leave_existing_entries_untouched(self):
        self.sign_in()
        state = {"revision": 1, "albums": [{"id": f"{index:032x}", "draft": clean_album(self.fields), "published": None} for index in range(200)]}
        self.firestore.documents["website_content/albums"] = state
        self.assertEqual(self.save().status_code, 422)
        with self.assertRaises(AlbumError) as error:
            self.store.publication("f" * 32, 1, publish=False)
        self.assertEqual(error.exception.status, 404)
        self.assertEqual(self.firestore.documents["website_content/albums"], state)


if __name__ == "__main__":
    unittest.main()
