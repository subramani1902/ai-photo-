"""Private album files, bounded image renditions, and scoped expiring tokens."""

import base64
import hashlib
import hmac
import io
import json
import os
from pathlib import Path
import re
import shutil
from threading import BoundedSemaphore
import time
from uuid import uuid4
import warnings

from PIL import Image, ImageOps, UnidentifiedImageError

from app.core.firebase_config import PROJECT_ROOT, PUBLIC_ROOT

IDENTIFIER = re.compile(r"^[a-f0-9]{32}$")
MAX_IMAGE_BYTES = 40 * 1024 * 1024
MAX_PDF_BYTES = 80 * 1024 * 1024
MAX_PIXELS = 80_000_000
VARIANTS = {"thumb": (320, 70), "preview": (1600, 82), "detail": (5000, 90)}
ENCODER = BoundedSemaphore(1)


class AlbumError(ValueError):
    def __init__(self, message, status=422, code=None):
        super().__init__(message)
        self.status, self.code = status, code


def identifier(value):
    if not isinstance(value, str) or not IDENTIFIER.fullmatch(value):
        raise AlbumError("Album unavailable.", 404)
    return value


def original_name(value):
    return re.sub(r"[\x00-\x1f\x7f]", "", re.split(r"[\\/]", value or "Album page")[-1])[:100]


def _base64(data):
    return base64.urlsafe_b64encode(data).decode().rstrip("=")


class AlbumTokens:
    def __init__(self, secret=None, clock=time.time):
        if secret is None:
            from app.core.config import JWT_SECRET_KEY
            secret = JWT_SECRET_KEY
        if len(secret) < 32:
            raise AlbumError("The album signing key is not configured.", 503)
        self.key = hmac.new(secret.encode(), b"sm-photography-native-album-v1", hashlib.sha256).digest()
        self.clock = clock

    def issue(self, claims, seconds=720):
        payload = _base64(json.dumps({**claims, "exp": int(self.clock()) + seconds}, separators=(",", ":")).encode())
        return "a1." + payload + "." + _base64(hmac.new(self.key, payload.encode(), hashlib.sha256).digest())

    def verify(self, token, *, kind="session"):
        try:
            if not isinstance(token, str) or len(token) > 2048:
                raise ValueError()
            prefix, payload, signature = token.split(".")
            expected = _base64(hmac.new(self.key, payload.encode(), hashlib.sha256).digest())
            if prefix != "a1" or not hmac.compare_digest(expected, signature):
                raise ValueError()
            claims = json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))
            if (type(claims.get("exp")) is not int or claims["exp"] <= self.clock()
                    or claims.get("kind") != kind or not IDENTIFIER.fullmatch(claims.get("a", ""))):
                raise ValueError()
            return claims
        except (ValueError, KeyError, TypeError, AttributeError, UnicodeError):
            raise AlbumError("Your album session expired. Open the album again.", 401, "SESSION_EXPIRED") from None


class AlbumMedia:
    def __init__(self, root=None):
        self.root = Path(root or os.getenv("ALBUM_STORAGE_ROOT") or PROJECT_ROOT / "storage/private-albums").resolve()
        if self.root == Path(self.root.anchor) or self.root.is_relative_to(PUBLIC_ROOT.resolve()):
            raise AlbumError("Album storage must be a private directory outside the website.", 503)
        self.root.mkdir(parents=True, exist_ok=True)
        self.quota = int(os.getenv("ALBUM_STORAGE_LIMIT_BYTES", str(5 * 1024 ** 3)))

    def path(self, album_id, asset_id, variant):
        identifier(album_id); identifier(asset_id)
        if variant not in VARIANTS:
            raise AlbumError("Album page unavailable.", 404)
        path = self.root / album_id / "pages" / asset_id / (variant + ".webp")
        if not path.resolve().is_relative_to(self.root) or path.is_symlink():
            raise AlbumError("Album page unavailable.", 404)
        return path

    def pdf_path(self, album_id, asset_id):
        identifier(album_id); identifier(asset_id)
        path = self.root / album_id / "pdf" / (asset_id + ".pdf")
        if not path.resolve().is_relative_to(self.root) or path.is_symlink():
            raise AlbumError("Album PDF unavailable.", 404)
        return path

    def check_capacity(self, extra):
        used = sum(path.stat().st_size for path in self.root.rglob("*") if path.is_file() and not path.is_symlink())
        if used + extra > self.quota or shutil.disk_usage(self.root).free < extra + 512 * 1024 * 1024:
            raise AlbumError("Private album storage is full. Free space or increase the album storage limit.", 507)

    def discard(self, paths):
        # Only newly created files from this upload are eligible; no album/archive cleanup.
        for path in paths:
            if path.resolve().is_relative_to(self.root) and not path.is_symlink():
                path.unlink(missing_ok=True)

    def image(self, album_id, data, filename, *, split=False):
        identifier(album_id)
        if not data or len(data) > MAX_IMAGE_BYTES:
            raise AlbumError("Choose a JPEG, PNG or WebP image up to 40 MB.", 413)
        if not ENCODER.acquire(blocking=False):
            raise AlbumError("Another album image is being prepared. Try this upload again shortly.", 429)
        created = []
        try:
            self.check_capacity(len(data) + 25 * 1024 * 1024)
            with warnings.catch_warnings():
                warnings.simplefilter("error", Image.DecompressionBombWarning)
                with Image.open(io.BytesIO(data)) as source:
                    if source.format not in {"JPEG", "PNG", "WEBP"} or getattr(source, "is_animated", False) or source.width * source.height > MAX_PIXELS:
                        raise AlbumError("Choose a still JPEG, PNG or WebP below 80 megapixels.")
                    source.load()
                    image = ImageOps.exif_transpose(source).convert("RGB")
                    if split and image.width < 2:
                        raise AlbumError("This spread is too narrow to divide into two pages.")
                    pieces = [(image, "")]
                    if split:
                        middle = image.width // 2
                        # Keep both exact halves. Nothing is discarded, stretched or cropped out.
                        pieces = [(image.crop((0, 0, middle, image.height)), " · left"),
                                  (image.crop((middle, 0, image.width, image.height)), " · right")]
                    source_id = uuid4().hex
                    original = self.root / album_id / "sources" / (source_id + ".image")
                    original.parent.mkdir(parents=True, exist_ok=True)
                    with original.open("xb") as stream:
                        stream.write(data)
                    created.append(original)
                    pages = []
                    for piece, suffix in pieces:
                        page_id = uuid4().hex
                        for variant, (maximum, quality) in VARIANTS.items():
                            rendition = piece.copy(); rendition.thumbnail((maximum, maximum), Image.Resampling.LANCZOS)
                            target = self.path(album_id, page_id, variant)
                            target.parent.mkdir(parents=True, exist_ok=True)
                            with target.open("xb") as stream:
                                rendition.save(stream, "WEBP", quality=quality, method=4, exif=b"", icc_profile=b"")
                            created.append(target)
                        pages.append({"id": page_id, "width": piece.width, "height": piece.height,
                                      "name": original_name(filename) + suffix, "source_id": source_id})
                    return pages, created
        except AlbumError:
            self.discard(created); raise
        except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombWarning, Image.DecompressionBombError):
            self.discard(created)
            raise AlbumError("The album image could not be read or saved.") from None
        finally:
            ENCODER.release()

    def pdf(self, album_id, data):
        if not data or len(data) > MAX_PDF_BYTES or not data.startswith(b"%PDF-"):
            raise AlbumError("Choose a valid PDF up to 80 MB.", 413 if len(data) > MAX_PDF_BYTES else 422)
        self.check_capacity(len(data))
        asset_id = uuid4().hex
        target = self.pdf_path(album_id, asset_id)
        target.parent.mkdir(parents=True, exist_ok=True)
        with target.open("xb") as stream:
            stream.write(data)
        return asset_id, [target]
