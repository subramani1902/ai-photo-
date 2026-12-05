"""Firebase-authenticated album management; public reads use a separate projection."""

from fastapi import APIRouter, Depends, HTTPException
from fastapi.exceptions import RequestValidationError
from fastapi.routing import APIRoute
from pydantic import BaseModel, ConfigDict, Field

from app.dependencies.firebase_auth import get_current_firebase_principal
from app.services.album_content import AlbumError, AlbumStore, admin_state


def album_store(principal=Depends(get_current_firebase_principal)):
    try:
        store = AlbumStore()
        store.authorize(principal)
        return store
    except AlbumError as error:
        raise HTTPException(error.status, str(error)) from None
    except Exception:
        raise HTTPException(503, "Album management is temporarily unavailable.") from None


class AlbumRoute(APIRoute):
    def get_route_handler(self):
        handler = super().get_route_handler()

        async def secured(request):
            length = request.headers.get("Content-Length")
            if length and (not length.isdigit() or int(length) > 16 * 1024):
                raise HTTPException(413, "The album details are too large.")
            try:
                return await handler(request)
            except RequestValidationError:
                # Do not echo unpublished links or other submitted fields in an error.
                raise HTTPException(422, "Check the album details and displayed limits.") from None
        return secured


router = APIRouter(prefix="/api/firebase/albums", tags=["Album administration"], route_class=AlbumRoute)


class Revision(BaseModel):
    model_config = ConfigDict(extra="forbid")
    revision: int = Field(gt=0, strict=True)


class SaveAlbum(Revision):
    album_id: str | None = Field(default=None, pattern=r"^[a-f0-9]{32}$")
    title: str = Field(min_length=1, max_length=100)
    event_name: str = Field(min_length=1, max_length=100)
    category: str = Field(default="traditional", max_length=20)
    event_date: str = Field(default="", max_length=10)
    description: str = Field(default="", max_length=400)
    album_url: str = Field(min_length=1, max_length=1500)
    cover_url: str = Field(default="", max_length=1500)


class PublishAlbum(Revision):
    confirm_public: bool = Field(default=False, strict=True)


def perform(operation):
    try:
        return operation()
    except AlbumError as error:
        raise HTTPException(error.status, str(error)) from None
    except Exception:
        raise HTTPException(503, "The album change could not be completed. Check status before trying again.") from None


@router.get("/admin")
def list_albums(store=Depends(album_store)):
    return perform(lambda: admin_state(store.read()))


@router.post("/save")
def save_album(data: SaveAlbum, store=Depends(album_store)):
    fields = data.model_dump(exclude={"revision", "album_id"})
    return perform(lambda: store.save(fields, data.revision, data.album_id))


@router.post("/{album_id}/publish")
def publish_album(album_id: str, data: PublishAlbum, store=Depends(album_store)):
    return perform(lambda: store.publication(album_id, data.revision, publish=True, confirmed=data.confirm_public))


@router.post("/{album_id}/unpublish")
def unpublish_album(album_id: str, data: Revision, store=Depends(album_store)):
    return perform(lambda: store.publication(album_id, data.revision, publish=False))
