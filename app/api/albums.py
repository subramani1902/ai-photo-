"""Administrator upload routes and scoped customer flipbook delivery."""

from collections import OrderedDict, deque
import hashlib
from threading import Lock
import time

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse
from fastapi.routing import APIRoute
from fastapi.security import HTTPAuthorizationCredentials
from pydantic import BaseModel, ConfigDict, Field

from app.dependencies.firebase_auth import get_current_firebase_principal
from app.services.album_content import AlbumStore, admin_album, expired
from app.services.album_media import AlbumError, MAX_IMAGE_BYTES, MAX_PDF_BYTES


def fail(error):
    detail = {"message": str(error), "code": error.code} if error.code else str(error)
    raise HTTPException(error.status, detail) from None


def perform(operation):
    try:
        return operation()
    except AlbumError as error:
        fail(error)
    except Exception:
        raise HTTPException(503, "The album service is temporarily unavailable. Check status before trying again.") from None


def authorize(request):
    scheme, _, token = request.headers.get("Authorization", "").partition(" ")
    credentials = HTTPAuthorizationCredentials(scheme=scheme, credentials=token) if scheme and token else None
    principal = get_current_firebase_principal(credentials)
    store = AlbumStore()
    store.authorize(principal)
    request.state.album_store = store


class AlbumAdminRoute(APIRoute):
    def get_route_handler(self):
        handler = super().get_route_handler()
        async def secured(request):
            try:
                # Authenticate before accepting multipart image/PDF bytes.
                await run_in_threadpool(authorize, request)
                length = request.headers.get("Content-Length")
                maximum = MAX_PDF_BYTES + 128 * 1024 if "multipart/form-data" in request.headers.get("Content-Type", "") else 80 * 1024
                if length and (not length.isdigit() or int(length) > maximum):
                    raise HTTPException(413, "The album upload is too large.")
                return await handler(request)
            except AlbumError as error:
                fail(error)
            except RequestValidationError:
                raise HTTPException(422, "Check the album details and displayed limits.") from None
            except HTTPException:
                raise
            except Exception:
                raise HTTPException(503, "Album management is temporarily unavailable.") from None
        return secured


def store_for(request: Request):
    return request.state.album_store


router = APIRouter(prefix="/api/firebase/albums", tags=["Native album administration"], route_class=AlbumAdminRoute)
customer_router = APIRouter(prefix="/api/albums", tags=["Private flipbook access"])


class Revision(BaseModel):
    model_config = ConfigDict(extra="forbid")
    revision: int = Field(ge=0, strict=True)


class SaveAlbum(Revision):
    album_id: str | None = Field(default=None, pattern=r"^[a-f0-9]{32}$")
    title: str = Field(min_length=1, max_length=100)
    customer_names: str = Field(default="", max_length=150)
    event_name: str = Field(min_length=1, max_length=100)
    category: str = Field(default="traditional", max_length=20)
    event_date: str = Field(default="", max_length=10)
    description: str = Field(default="", max_length=400)
    display_mode: str = Field(default="auto", max_length=10)
    source_layout: str = Field(default="spreads", max_length=10)
    private: bool = Field(default=True, strict=True)
    allow_download: bool = Field(default=False, strict=True)
    expires_on: str = Field(default="", max_length=10)
    password_action: str = Field(default="keep", max_length=10)
    password: str = Field(default="", max_length=128)


class PublishAlbum(Revision):
    confirm_public: bool = Field(default=False, strict=True)


class OrderPages(Revision):
    page_ids: list[str] = Field(max_length=500)


class RemovePage(Revision):
    page_id: str = Field(max_length=32)


@router.get("/admin")
def list_albums(store=Depends(store_for)):
    return perform(store.list)


@router.get("/admin/{album_id}")
def get_album(album_id: str, store=Depends(store_for)):
    return perform(lambda: store.reply(store.read(album_id, include_deleted=True)))


@router.post("/save")
def save_album(data: SaveAlbum, store=Depends(store_for)):
    fields = data.model_dump(exclude={"album_id", "revision", "password_action", "password"})
    return perform(lambda: store.save(fields, data.revision, data.album_id, password_action=data.password_action, password=data.password))


async def read_upload(file, maximum):
    try:
        data = await file.read(maximum + 1)
    finally:
        await file.close()
    if len(data) > maximum:
        raise HTTPException(413, "This file exceeds the displayed upload limit.")
    return data


@router.post("/{album_id}/pages")
async def upload_page(album_id: str, revision: int = Form(ge=1), file: UploadFile = File(), store=Depends(store_for)):
    data = await read_upload(file, MAX_IMAGE_BYTES)
    return await run_in_threadpool(lambda: perform(lambda: store.upload_image(album_id, revision, data, file.filename)))


@router.post("/{album_id}/cover")
async def upload_cover(album_id: str, revision: int = Form(ge=1), file: UploadFile = File(), store=Depends(store_for)):
    data = await read_upload(file, MAX_IMAGE_BYTES)
    return await run_in_threadpool(lambda: perform(lambda: store.upload_image(album_id, revision, data, file.filename, cover=True)))


@router.post("/{album_id}/pdf")
async def upload_pdf(album_id: str, revision: int = Form(ge=1), file: UploadFile = File(), store=Depends(store_for)):
    data = await read_upload(file, MAX_PDF_BYTES)
    return await run_in_threadpool(lambda: perform(lambda: store.upload_pdf(album_id, revision, data)))


@router.post("/{album_id}/order")
def order_pages(album_id: str, data: OrderPages, store=Depends(store_for)):
    return perform(lambda: store.order(album_id, data.revision, data.page_ids))


@router.post("/{album_id}/remove-page")
def remove_page(album_id: str, data: RemovePage, store=Depends(store_for)):
    return perform(lambda: store.remove_page(album_id, data.revision, data.page_id))


@router.post("/{album_id}/publish")
def publish_album(album_id: str, data: PublishAlbum, store=Depends(store_for)):
    return perform(lambda: store.publication(album_id, data.revision, publish=True, confirmed=data.confirm_public))


@router.post("/{album_id}/unpublish")
def unpublish_album(album_id: str, data: Revision, store=Depends(store_for)):
    return perform(lambda: store.publication(album_id, data.revision, publish=False))


@router.post("/{album_id}/share")
def share_album(album_id: str, data: Revision, store=Depends(store_for)):
    return perform(lambda: store.share(album_id, data.revision))


@router.post("/{album_id}/delete")
def delete_album(album_id: str, data: Revision, store=Depends(store_for)):
    return perform(lambda: store.delete(album_id, data.revision))


@router.post("/{album_id}/restore")
def restore_album(album_id: str, data: Revision, store=Depends(store_for)):
    return perform(lambda: store.delete(album_id, data.revision, restore=True))


@router.post("/{album_id}/preview")
def preview_album(album_id: str, data: Revision, store=Depends(store_for)):
    def preview():
        doc = store.read(album_id)
        if doc["revision"] != data.revision:
            raise AlbumError("The draft changed. Check status before previewing.", 409)
        return store.manifest(doc, preview=True)
    return perform(preview)


@router.post("/sync")
def sync_albums(store=Depends(store_for)):
    return perform(lambda: (store.sync_public(), {"synced": True})[1])


@router.get("/{album_id}/thumbnail/{page_id}")
def admin_thumbnail(album_id: str, page_id: str, store=Depends(store_for)):
    def thumbnail():
        draft = store.read(album_id)["draft"]
        allowed = {page["id"] for page in draft["pages"]}
        if draft.get("cover"):
            allowed.add(draft["cover"]["id"])
        if page_id not in allowed:
            raise AlbumError("Unknown album page.", 404)
        path = store.media.path(album_id, page_id, "thumb")
        if not path.is_file():
            raise AlbumError("Album page unavailable.", 404)
        return FileResponse(path, media_type="image/webp", headers={"Cache-Control": "private, no-store"})
    return perform(thumbnail)


class OpenAlbum(BaseModel):
    model_config = ConfigDict(extra="forbid")
    share_token: str = Field(default="", max_length=128)
    password: str = Field(default="", max_length=128)


_opens, _open_lock = OrderedDict(), Lock()


def limit_open(request, album_id):
    key = hashlib.sha256((album_id + ":" + (request.client.host if request.client else "unknown")).encode()).hexdigest()
    now = time.monotonic()
    with _open_lock:
        attempts = _opens.setdefault(key, deque())
        while attempts and attempts[0] < now - 60:
            attempts.popleft()
        if len(attempts) >= 20:
            raise HTTPException(429, "Too many album access attempts. Wait a minute and try again.", headers={"Retry-After": "60"})
        attempts.append(now); _opens.move_to_end(key)
        while len(_opens) > 2048:
            _opens.popitem(last=False)


def bearer(request):
    scheme, _, token = request.headers.get("Authorization", "").partition(" ")
    if scheme.lower() != "bearer" or not token:
        raise AlbumError("Open your album link to continue.", 401, "SESSION_EXPIRED")
    return token


@customer_router.post("/{album_id}/open")
def open_album(album_id: str, data: OpenAlbum, request: Request):
    limit_open(request, album_id)
    return perform(lambda: AlbumStore().open(album_id, data.share_token, data.password))


@customer_router.post("/{album_id}/resume")
def resume_album(album_id: str, request: Request):
    def resume():
        store = AlbumStore(); doc, _ = store.access(album_id, bearer(request))
        claims = store.tokens.verify(bearer(request))
        return store.manifest(doc, preview=claims.get("mode") == "draft")
    return perform(resume)


@customer_router.get("/{album_id}/pages/{page_id}/{variant}")
def album_page(album_id: str, page_id: str, variant: str, request: Request):
    def page():
        store = AlbumStore(); _, settings = store.access(album_id, bearer(request))
        allowed = {page["id"] for page in settings["pages"]}
        if settings.get("cover"):
            allowed.add(settings["cover"]["id"])
        if page_id not in allowed:
            raise AlbumError("Album page unavailable.", 404)
        path = store.media.path(album_id, page_id, variant)
        if not path.is_file():
            raise AlbumError("Album page unavailable.", 404)
        return FileResponse(path, media_type="image/webp", headers={"Cache-Control": "private, max-age=180", "Vary": "Authorization"})
    return perform(page)


@customer_router.get("/{album_id}/cover")
def public_cover(album_id: str):
    def cover():
        store = AlbumStore(); doc = store.read(album_id); live = doc.get("published")
        if not live or live["private"] or live.get("password_hash") or expired(live) or not live.get("cover"):
            raise AlbumError("Album cover unavailable.", 404)
        path = store.media.path(album_id, live["cover"]["id"], "thumb")
        if not path.is_file():
            raise AlbumError("Album cover unavailable.", 404)
        return FileResponse(path, media_type="image/webp", headers={"Cache-Control": "public, max-age=60"})
    return perform(cover)


@customer_router.post("/{album_id}/download-ticket")
def pdf_ticket(album_id: str, request: Request):
    def ticket():
        store = AlbumStore(); doc, settings = store.access(album_id, bearer(request))
        if not settings["allow_download"] or not settings.get("pdf_id"):
            raise AlbumError("PDF downloading is disabled for this album.", 403)
        claims = store.tokens.verify(bearer(request))
        return {"ticket": store.tokens.issue({**claims, "kind": "pdf", "asset": settings["pdf_id"]}, seconds=60), "expires_in": 60}
    return perform(ticket)


@customer_router.get("/{album_id}/download")
def download_pdf(album_id: str, ticket: str = ""):
    def download():
        store = AlbumStore(); _, settings = store.access(album_id, ticket, kind="pdf")
        claims = store.tokens.verify(ticket, kind="pdf")
        if not settings["allow_download"] or not settings.get("pdf_id") or claims.get("asset") != settings["pdf_id"]:
            raise AlbumError("PDF downloading is disabled for this album.", 403)
        path = store.media.pdf_path(album_id, settings["pdf_id"])
        if not path.is_file():
            raise AlbumError("Album PDF unavailable.", 404)
        name = "".join(c for c in settings["title"] if c.isalnum() or c in " -_").strip() or "Wedding album"
        return FileResponse(path, media_type="application/pdf", filename=name + ".pdf", headers={"Cache-Control": "private, no-store"})
    return perform(download)
