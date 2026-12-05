from copy import deepcopy
import io
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from fastapi import HTTPException
from fastapi.testclient import TestClient
from PIL import Image

from app.api import albums
from app.core.firebase_tokens import FirebasePrincipal
from app.dependencies.firebase_auth import get_current_firebase_admin, get_current_firebase_principal
from app.photo_gateway import app
from app.database.db import get_db
from app.services.album_content import AlbumStore, clean_settings
from app.services.album_media import AlbumError, AlbumMedia, AlbumTokens
from app.services.homepage_content import admin_document_id


def jpeg(width=900, height=300):
    image = Image.new("RGB", (width,height), "#154834")
    image.paste("#bd9964", (width//2,0,width,height))
    stream = io.BytesIO(); image.save(stream,"JPEG",quality=98,exif=b"Exif\x00\x00private test metadata")
    return stream.getvalue()


class FirestoreStub:
    def __init__(self):
        self.documents = {"events/keep": {"originals":"unchanged"}, "customers/keep": {"email":"private@example.test"}}
    def document(self,path):
        return SimpleNamespace(get=lambda **kwargs: SimpleNamespace(to_dict=lambda:deepcopy(self.documents.get(path))),
                               set=lambda value,**kwargs:self.documents.__setitem__(path,deepcopy(value)))


class EventQueryStub:
    def __init__(self, events):
        self.events = events
        self.filters = {}
    def filter_by(self, **filters):
        self.filters.update(filters)
        return self
    def order_by(self, *_):
        return self
    def all(self):
        return [event for event in self.events
                if all(getattr(event, key) == value for key, value in self.filters.items())]
    def first(self):
        return next(iter(self.all()), None)
    def one_or_none(self):
        return self.first()


class EventDatabaseStub:
    def __init__(self):
        self.events = [SimpleNamespace(id=7, event_name="Owned event", owner_id=1),
                       SimpleNamespace(id=8, event_name="Other event", owner_id=2)]
    def query(self, *_):
        return EventQueryStub(self.events)
    def add(self, event):
        event.id = max(item.id for item in self.events) + 1
        self.events.append(event)
    def commit(self):
        pass
    def refresh(self, _):
        pass
    def rollback(self):
        pass


class AlbumManagementTests(unittest.TestCase):
    def setUp(self):
        self.temporary=tempfile.TemporaryDirectory(); self.addCleanup(self.temporary.cleanup)
        self.media=AlbumMedia(Path(self.temporary.name)/"private")
        self.firestore=FirestoreStub(); self.clock=[1000000000]
        self.tokens=AlbumTokens("test-album-secret-"*3,clock=lambda:self.clock[0])
        self.store=AlbumStore(self.firestore,self.media,self.tokens)
        self.actor=FirebasePrincipal("album-owner","demo-studio",{"email":"owner@example.test","email_verified":True})
        self.signed_in=False
        def principal(credentials):
            if not self.signed_in: raise HTTPException(401,"A Firebase ID token is required.")
            return self.actor
        for replacement in (patch.object(albums,"AlbumStore",return_value=self.store),patch.object(albums,"get_current_firebase_principal",side_effect=principal)):
            replacement.start(); self.addCleanup(replacement.stop)
        overrides = app.dependency_overrides.copy()
        app.dependency_overrides[get_current_firebase_principal] = lambda: self.actor
        app.dependency_overrides[get_current_firebase_admin] = lambda: SimpleNamespace(id=1)
        app.dependency_overrides[get_db] = lambda: None
        self.addCleanup(lambda: (app.dependency_overrides.clear(), app.dependency_overrides.update(overrides)))
        self.client=TestClient(app); self.addCleanup(self.client.close)
        customer_lookup = patch.object(albums, "existing_customer", return_value=SimpleNamespace(
            uid="customer-uid", email="customer@example.test", display_name="Test Customer",
            disabled=False, email_verified=True))
        customer_lookup.start(); self.addCleanup(customer_lookup.stop)
        albums._opens.clear()
        self.fields={"title":"Test wedding album","customer_names":"Private test couple","event_name":"Test celebration","category":"wedding","source_layout":"spreads","display_mode":"auto","private":True,"allow_download":False}

    def sign_in(self):
        self.signed_in=True
        self.firestore.documents["website_album_admins/"+admin_document_id(self.actor.uid)]={"firebase_uid":self.actor.uid,"email":"owner@example.test","permission":"manage_albums","enabled":True}

    def create(self,**extra):
        self.sign_in()
        response=self.client.post("/api/firebase/albums/save",json={**self.fields,**extra,"revision":0})
        self.assertEqual(response.status_code,200,response.text)
        return response.json()["album"]

    def upload(self,album,*,cover=False):
        response=self.client.post(f"/api/firebase/albums/{album['id']}/"+("cover" if cover else "pages"),data={"revision":album["revision"]},files={"file":("spread.jpg",jpeg(),"image/jpeg")})
        self.assertEqual(response.status_code,200,response.text)
        return response.json()

    def action(self,album,name,**extra):
        return self.client.post(f"/api/firebase/albums/{album['id']}/{name}",json={"revision":album["revision"],**extra})

    def test_admin_authentication_role_and_gallery_token_separation(self):
        self.assertEqual(self.client.get("/api/firebase/albums/admin").status_code,401)
        self.signed_in=True
        self.assertEqual(self.client.get("/api/firebase/albums/admin").status_code,403)
        self.sign_in()
        for claims in ({"actor_type":"gallery_client"},{"email_verified":False},{"email":"another@example.test"}):
            self.actor=FirebasePrincipal("album-owner","demo-studio",{"email":"owner@example.test","email_verified":True,**claims})
            self.assertEqual(self.client.post("/api/firebase/albums/save",json={**self.fields,"revision":0}).status_code,403)

    def test_spreads_keep_both_halves_generate_private_variants_and_strip_metadata(self):
        album=self.create(); result=self.upload(album); pages=result["album"]["pages"]
        self.assertEqual(len(pages),2); self.assertEqual(sum(page["width"] for page in pages),900)
        self.assertEqual({page["height"] for page in pages},{300})
        for page in pages:
            for variant in ("thumb","preview","detail"):
                path=self.media.path(album["id"],page["id"],variant)
                self.assertTrue(path.is_file()); self.assertNotIn(b"private test metadata",path.read_bytes())
                with Image.open(path) as image:
                    self.assertEqual(image.format,"WEBP"); self.assertFalse(image.getexif())
                    self.assertAlmostEqual(image.width/image.height,page["width"]/page["height"],places=2)
        self.assertNotIn("password_hash",str(result)); self.assertNotIn(str(self.media.root),str(result))
        denied=self.client.get(f"/api/albums/{album['id']}/pages/{pages[0]['id']}/preview")
        self.assertEqual(denied.status_code,401)
        self.assertEqual(self.client.get(f"/api/albums/{album['id']}/cover").status_code,404)

    def test_private_publication_password_sharing_revocation_and_soft_delete(self):
        album=self.create(password_action="set",password="test-album-password")
        album=self.upload(album)["album"]
        self.assertEqual(self.client.post(f"/api/albums/{album['id']}/open",json={}).status_code,404)
        album=self.action(album,"publish").json()["album"]
        self.assertEqual(self.firestore.documents["website_public/albums"]["albums"],[])
        shared=self.action(album,"share").json(); album=shared["album"]; key=shared["share_token"]
        endpoint=f"/api/albums/{album['id']}/open"
        self.assertEqual(self.client.post(endpoint,json={}).status_code,401)
        self.assertEqual(self.client.post(endpoint,json={"share_token":key}).json()["detail"]["code"],"PASSWORD_REQUIRED")
        self.assertEqual(self.client.post(endpoint,json={"share_token":key,"password":"incorrect"}).status_code,401)
        opened=self.client.post(endpoint,json={"share_token":key,"password":"test-album-password"})
        self.assertEqual(opened.status_code,200,opened.text)
        token=opened.json()["session"]; headers={"Authorization":"Bearer "+token}; page=album["pages"][0]
        photo=self.client.get(f"/api/albums/{album['id']}/pages/{page['id']}/preview",headers=headers)
        self.assertEqual(photo.status_code,200); self.assertEqual(photo.headers["cache-control"],"private, max-age=180")
        self.assertEqual(self.client.post(f"/api/albums/{album['id']}/download-ticket",headers=headers).status_code,403)
        rotated=self.action(album,"share").json(); album=rotated["album"]
        self.assertEqual(self.client.get(f"/api/albums/{album['id']}/pages/{page['id']}/preview",headers=headers).status_code,401)
        self.assertEqual(self.client.post(endpoint,json={"share_token":key,"password":"test-album-password"}).status_code,401)
        path=self.media.path(album["id"],page["id"],"preview")
        album=self.action(album,"delete").json()["album"]; self.assertTrue(album["deleted"]); self.assertTrue(path.exists())
        self.assertEqual(self.client.post(endpoint,json={"share_token":rotated['share_token'],"password":"test-album-password"}).status_code,404)
        album=self.action(album,"restore").json()["album"]
        self.assertFalse(album["published"]); self.assertTrue(album["settings"]["private"]); self.assertFalse(album["share_active"])
        self.assertEqual(self.firestore.documents["events/keep"],{"originals":"unchanged"})
        self.assertEqual(self.firestore.documents["customers/keep"],{"email":"private@example.test"})

    def test_public_showcase_is_opt_in_and_contains_no_customer_or_file_credentials(self):
        album=self.create(private=False)
        album=self.upload(album,cover=True)["album"]; album=self.upload(album)["album"]
        self.assertEqual(self.action(album,"publish").status_code,422)
        album=self.action(album,"publish",confirm_public=True).json()["album"]
        public=self.firestore.documents["website_public/albums"]
        self.assertEqual(public["schema_version"],2)
        self.assertEqual(set(public["albums"][0]),{"id","title","event_name","category","event_date","description","has_cover"})
        self.assertNotIn("Private test couple",str(public)); self.assertNotIn("password",str(public)); self.assertNotIn("session",str(public))
        self.assertEqual(self.client.get(f"/api/albums/{album['id']}/cover").status_code,200)
        opened=self.client.post(f"/api/albums/{album['id']}/open",json={}).json(); headers={"Authorization":"Bearer "+opened["session"]}
        updated=self.client.post("/api/firebase/albums/save",json={**album["settings"],"title":"Unpublished title","revision":album["revision"],"album_id":album["id"]}).json()["album"]
        self.assertTrue(updated["has_changes"])
        self.assertEqual(self.client.post(f"/api/albums/{album['id']}/open",json={}).json()["album"]["title"],"Test wedding album")
        self.action(updated,"unpublish")
        self.assertEqual(self.client.post(f"/api/albums/{album['id']}/resume",headers=headers).status_code,401)

    def test_pdf_download_permission_and_asset_scope_are_rechecked(self):
        album=self.create(private=False,allow_download=True,source_layout="pages")
        album=self.upload(album)["album"]
        self.assertEqual(self.action(album,"publish",confirm_public=True).status_code,422)
        data=b"%PDF-1.4\nTest fixture only\n%%EOF"
        response=self.client.post(f"/api/firebase/albums/{album['id']}/pdf",data={"revision":album["revision"]},files={"file":("album.pdf",data,"application/pdf")})
        self.assertEqual(response.status_code,200); album=response.json()["album"]
        album=self.action(album,"publish",confirm_public=True).json()["album"]
        manifest=self.client.post(f"/api/albums/{album['id']}/open",json={}).json(); token=manifest["session"]
        ticket=self.client.post(f"/api/albums/{album['id']}/download-ticket",headers={"Authorization":"Bearer "+token}).json()["ticket"]
        download=self.client.get(f"/api/albums/{album['id']}/download",params={"ticket":ticket})
        self.assertEqual(download.status_code,200); self.assertEqual(download.content,data)
        self.assertIn("attachment",download.headers["content-disposition"])
        self.assertEqual(self.client.get(f"/api/albums/{album['id']}/pages/{album['pages'][0]['id']}/preview",headers={"Authorization":"Bearer "+ticket}).status_code,401)
        self.clock[0]+=61
        self.assertEqual(self.client.get(f"/api/albums/{album['id']}/download",params={"ticket":ticket}).status_code,401)

    def test_reordering_is_scoped_and_conflicted_uploads_remove_only_their_new_files(self):
        album=self.create(); response=self.upload(album); album=response["album"]; ids=[page["id"] for page in album["pages"]]
        self.assertEqual(self.action(album,"order",page_ids=[ids[0],ids[0]]).status_code,422)
        album=self.action(album,"order",page_ids=ids[::-1]).json()["album"]
        self.assertEqual([page["id"] for page in album["pages"]],ids[::-1])
        self.assertEqual(self.action({**album,"revision":1},"unpublish").status_code,409)
        before={str(path):path.read_bytes() for path in self.media.root.rglob("*.webp")}
        with patch.object(self.store,"mutate",side_effect=AlbumError("Conflicted",409)):
            denied=self.client.post(f"/api/firebase/albums/{album['id']}/pages",data={"revision":album["revision"]},files={"file":("new.jpg",jpeg(),"image/jpeg")})
        self.assertEqual(denied.status_code,409)
        self.assertEqual({str(path):path.read_bytes() for path in self.media.root.rglob("*.webp")},before)
        self.assertEqual(self.client.get(f"/api/albums/{album['id']}/pages/"+"f"*32+"/preview",headers={"Authorization":"Bearer "+response["preview_session"]}).status_code,401)

    def test_customer_assignment_is_private_and_never_expires_automatically(self):
        assigned = clean_settings({**self.fields, "customer_uid": "customer-uid", "event_id": 7})
        self.assertEqual(assigned["event_id"], 7)
        self.assertEqual(assigned["expires_on"], "")
        for invalid in (
            {**self.fields, "customer_uid": "customer-uid", "private": False},
            {**self.fields, "customer_uid": "customer-uid", "expires_on": "2027-01-01"},
            {**self.fields, "event_id": True},
        ):
            with self.assertRaises(AlbumError):
                clean_settings(invalid)

    def test_album_editor_lists_and_creates_only_admin_owned_events(self):
        db=EventDatabaseStub(); admin=SimpleNamespace(id=1)
        self.assertEqual(albums.album_events(admin,db),{"events":[{"event_id":7,"event_name":"Owned event"}]})
        created=albums.create_album_event(albums.CreateAlbumEvent(event_name="New wedding"),admin,db)
        self.assertEqual(created["event"],{"event_id":9,"event_name":"New wedding"})
        with self.assertRaises(HTTPException) as duplicate:
            albums.create_album_event(albums.CreateAlbumEvent(event_name="New wedding"),admin,db)
        self.assertEqual(duplicate.exception.status_code,409)

    def test_album_metadata_cannot_link_to_an_event_owned_by_another_admin(self):
        admin=SimpleNamespace(id=1); db=EventDatabaseStub()
        foreign=albums.SaveAlbum(**{**self.fields,"event_id":8,"revision":0})
        with self.assertRaises(HTTPException) as denied:
            albums.save_album(foreign,self.store,admin,db)
        self.assertEqual(denied.exception.status_code,404)
        owned=albums.SaveAlbum(**{**self.fields,"event_id":7,"revision":0})
        result=albums.save_album(owned,self.store,admin,db)
        self.assertEqual(result["album"]["settings"]["event_id"],7)
        self.assertEqual(result["album"]["settings"]["event_name"],"Owned event")

    def test_customer_picker_accepts_only_existing_active_verified_accounts(self):
        account=SimpleNamespace(uid="customer-uid",email="customer@example.test",display_name="Customer",
                                disabled=False,email_verified=True)
        auth=SimpleNamespace(get_user_by_email=lambda email,app: account if email=="customer@example.test" else None)
        with patch.object(albums,"get_firebase_auth",return_value=auth), patch.object(albums,"get_firebase_app",return_value=object()):
            result=albums.find_album_customer("customer@example.test")
            self.assertEqual(result["customer"],{"uid":"customer-uid","email":"customer@example.test","display_name":"Customer"})
            account.email_verified=False
            with self.assertRaises(HTTPException) as denied:
                albums.find_album_customer("customer@example.test")
        self.assertEqual(denied.exception.status_code,422)

    def test_replacing_a_page_keeps_its_position_and_only_changes_the_draft(self):
        album=self.create()
        album=self.upload(album)["album"]
        original_ids=[page["id"] for page in album["pages"]]
        album=self.action(album,"publish").json()["album"]
        response=self.client.put(
            f"/api/firebase/albums/{album['id']}/pages/{original_ids[0]}",
            data={"revision":album["revision"]},
            files={"file":("replacement.jpg",jpeg(600,400),"image/jpeg")})
        self.assertEqual(response.status_code,200,response.text)
        updated=response.json()["album"]
        self.assertEqual(len(updated["pages"]),len(original_ids))
        self.assertNotEqual(updated["pages"][0]["id"],original_ids[0])
        self.assertEqual(updated["pages"][1]["id"],original_ids[1])
        self.assertTrue(updated["published"])
        self.assertTrue(updated["has_changes"])
        self.assertEqual(self.store.read(album["id"])["published"]["pages"][0]["id"],original_ids[0])
        missing=self.client.put(
            f"/api/firebase/albums/{album['id']}/pages/"+"f"*32,
            data={"revision":updated["revision"]},
            files={"file":("replacement.jpg",jpeg(),"image/jpeg")})
        self.assertEqual(missing.status_code,404)

    def test_validation_expiry_rate_limits_and_preview_scope(self):
        self.sign_in()
        for extra in ({"event_date":"2026-02-29"},{"expires_on":"9999-12-31"},{"private":"false"},{"customer_uid":"assigned-user","private":False},{"password_action":"set","password":"short"},{"extra_secret":"do-not-echo"}):
            denied=self.client.post("/api/firebase/albums/save",json={**self.fields,**extra,"revision":0})
            self.assertEqual(denied.status_code,422); self.assertNotIn("do-not-echo",denied.text)
        album=self.create(private=False); response=self.upload(album); album=response["album"]
        preview=response["preview_session"]
        self.assertEqual(self.client.post(f"/api/albums/{album['id']}/resume",headers={"Authorization":"Bearer "+preview}).status_code,200)
        self.clock[0]+=721
        self.assertEqual(self.client.post(f"/api/albums/{album['id']}/resume",headers={"Authorization":"Bearer "+preview}).status_code,401)
        album=self.action(album,"publish",confirm_public=True).json()["album"]
        for _ in range(20): self.client.post(f"/api/albums/{album['id']}/open",json={})
        denied=self.client.post(f"/api/albums/{album['id']}/open",json={})
        self.assertEqual(denied.status_code,429); self.assertEqual(denied.headers["retry-after"],"60")
        with self.assertRaises(AlbumError): self.media.path(album["id"],"../other","preview")
        with self.assertRaises(AlbumError): self.media.path(album["id"],album["pages"][0]["id"],"original")

    def test_account_assigned_private_album_supports_scoped_review_and_approval(self):
        album=self.create(customer_uid="customer-uid")
        album=self.upload(album)["album"]
        album=self.action(album,"publish").json()["album"]
        self.assertEqual(self.client.post(f"/api/albums/{album['id']}/open",json={}).status_code,401)

        self.actor=FirebasePrincipal("customer-uid","demo-studio",{"email_verified":True})
        customer_headers={"Authorization":"Bearer test-firebase-id"}
        self.actor=FirebasePrincipal("customer-uid","demo-studio",{"email_verified":False})
        self.assertEqual(self.client.get("/api/albums/customer",headers=customer_headers).status_code,403)
        self.actor=FirebasePrincipal("customer-uid","demo-studio",{"email_verified":True})
        listing=self.client.get("/api/albums/customer",headers=customer_headers)
        self.assertEqual(listing.status_code,200)
        self.assertEqual([entry["id"] for entry in listing.json()["albums"]],[album["id"]])
        opened=self.client.post(f"/api/albums/{album['id']}/customer-open",headers=customer_headers)
        self.assertEqual(opened.status_code,200,opened.text)
        manifest=opened.json()
        self.assertEqual(manifest["expires_in"],21600)
        self.assertNotIn("customer_uid",manifest["album"])
        session_headers={"Authorization":"Bearer "+manifest["session"]}
        page=album["pages"][0]
        self.assertEqual(self.client.get(f"/api/albums/{album['id']}/review",headers=session_headers).json()["reviews"],[])
        comment=self.client.post(f"/api/albums/{album['id']}/review",headers=session_headers,
                                 json={"page_id":page["id"],"kind":"correction","message":"Please adjust this spread."})
        self.assertEqual(comment.status_code,200,comment.text)
        self.assertEqual(self.client.post(f"/api/albums/{album['id']}/review",headers=session_headers,
                                          json={"page_id":page["id"],"kind":"comment","message":"x","extra":"rejected"}).status_code,422)

        self.actor=FirebasePrincipal("album-owner","demo-studio",{"email":"owner@example.test","email_verified":True})
        self.sign_in()
        reviews=self.client.get(f"/api/firebase/albums/admin/{album['id']}/review")
        self.assertEqual(reviews.status_code,200,reviews.text)
        review=reviews.json()["reviews"][0]
        self.assertEqual(review["kind"],"correction")
        self.assertEqual(self.store.list()["albums"][0]["pending_review_count"],1)
        self.assertEqual(self.client.post(f"/api/firebase/albums/admin/{album['id']}/reviews/{review['id']}/resolve").status_code,200)
        self.assertEqual(self.store.list()["albums"][0]["pending_review_count"],0)

        self.actor=FirebasePrincipal("customer-uid","demo-studio",{"email_verified":True})
        self.assertEqual(self.client.post(f"/api/albums/{album['id']}/approve",headers=session_headers).json()["approved"],True)
        self.actor=FirebasePrincipal("album-owner","demo-studio",{"email":"owner@example.test","email_verified":True})
        self.sign_in()
        self.assertTrue(self.client.get(f"/api/firebase/albums/admin/{album['id']}/review").json()["approved"])
        self.actor=FirebasePrincipal("other-customer","demo-studio",{"email_verified":True})
        denied=self.client.post(f"/api/albums/{album['id']}/customer-open",headers=customer_headers)
        self.assertEqual(denied.status_code,404)


if __name__=="__main__":unittest.main()
