from copy import deepcopy
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from PIL import Image

from app.services import homepage_content as content
from app.services.homepage_publisher import PUBLIC_FILES, SAMPLE_FILES, prepare_public_stage


def image_bytes():
    stream = io.BytesIO()
    image = Image.new("RGB", (2000, 1000), (70, 100, 90))
    exif = Image.Exif()
    exif[315] = "private creator metadata"
    image.save(stream, "JPEG", exif=exif)
    return stream.getvalue()


class MemoryStore(content.HomepageStore):
    def __init__(self):
        self.state = content.initial_state()

    def mutate(self, action):
        state = deepcopy(self.state)
        result = action(state)
        self.state = state
        return result


class HomepageManagementTests(unittest.TestCase):
    def test_valid_photo_is_a_private_metadata_free_draft_until_published(self):
        with tempfile.TemporaryDirectory() as folder, patch.object(content, "RENDITION_ROOT", Path(folder)):
            store = MemoryStore()
            previous = deepcopy(store.state["published"])
            photo = store.state["draft"]["photos"][0]
            fields = {"title": photo["title"], "alt": photo["alt"], "instagram_url": "", "position": "50% 50%"}
            state = store.save(photo["id"], fields, image_bytes(), store.state["revision"], "authorized-test-uid")
            self.assertEqual(state["published"], previous)
            self.assertTrue(content.public_admin_state(state)["has_changes"])
            rendition = next(Path(folder).iterdir())
            with Image.open(rendition) as saved:
                self.assertEqual(saved.format, "WEBP")
                self.assertEqual(saved.width, 1800)
                self.assertFalse(saved.getexif())
            self.assertNotIn(b"private creator metadata", rendition.read_bytes())
            self.assertFalse(state["draft"]["photos"][0]["sample"])
            self.assertTrue(content.IMAGE_PATTERN.fullmatch(state["draft"]["photos"][0]["image"]))

    def test_conflicted_or_invalid_saves_remove_only_their_unused_rendition(self):
        with tempfile.TemporaryDirectory() as folder, patch.object(content, "RENDITION_ROOT", Path(folder)):
            sentinel = Path(folder) / "existing.webp"
            sentinel.write_bytes(b"keep this existing photo")
            store = MemoryStore()
            fields = {"title": "Photo", "alt": "Description", "instagram_url": "", "position": "50% 50%"}
            with self.assertRaises(content.HomepageError) as caught:
                store.save("celebration", fields, image_bytes(), store.state["revision"] + 1, "test")
            self.assertEqual(caught.exception.status, 409)
            with self.assertRaises(content.HomepageError):
                store.save("celebration", {**fields, "title": ""}, image_bytes(), store.state["revision"], "test")
            self.assertEqual(list(Path(folder).iterdir()), [sentinel])
            self.assertEqual(sentinel.read_bytes(), b"keep this existing photo")

    def test_public_stage_contains_approved_renditions_and_never_private_data(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            source, stage, renditions = root / "source", root / "stage", root / "renditions"
            source.mkdir()
            renditions.mkdir()
            for name in PUBLIC_FILES:
                path = source / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes((content.PUBLIC_ROOT / name).read_bytes())
            for name in SAMPLE_FILES:
                path = source / "assets/home" / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes((content.PUBLIC_ROOT / "assets/home" / name).read_bytes())
            (source / ".vercel").mkdir()
            (source / ".vercel/project.json").write_text(json.dumps({
                "projectId": "prj_Dn46VKXlRXUoA1Q8HSMni2YUc9vh", "orgId": "team_equFQ6FROuzopn7cDCLe1u7V"}))
            (source / ".env").write_text("must-not-be-public")
            (source / "private-key.json").write_text("must-not-be-public")
            config = deepcopy(content.initial_state()["draft"])
            filename = "a" * 32 + ".webp"
            (renditions / filename).write_bytes(content.prepare_homepage_image(image_bytes()))
            config["photos"][0].update(image="./assets/home/published/" + filename, sample=False)
            rendered, manifest = prepare_public_stage(source, stage, config, renditions)
            self.assertIn(filename, rendered)
            self.assertEqual(json.loads(manifest)["photos"][0]["sample"], False)
            self.assertTrue((stage / "online/assets/home/published" / filename).is_file())
            self.assertFalse((stage / "online/.env").exists())
            self.assertFalse((stage / "online/private-key.json").exists())
            self.assertTrue((stage / "online/studio-connection.mjs").is_file())


if __name__ == "__main__":
    unittest.main()
