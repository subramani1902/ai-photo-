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
from app.photo_gateway import app
from app.services.album_content import AlbumStore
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
        self.client=TestClient(app); self.addCleanup(self.client.close)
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

    def test_validation_expiry_rate_limits_and_preview_scope(self):
        self.sign_in()
        for extra in ({"event_date":"2026-02-29"},{"expires_on":"9999-12-31"},{"private":"false"},{"password_action":"set","password":"short"},{"extra_secret":"do-not-echo"}):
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


if __name__=="__main__":unittest.main()
