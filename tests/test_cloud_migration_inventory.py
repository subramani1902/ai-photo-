import json
from pathlib import Path
import sqlite3
import tempfile
import unittest

from utilities.prepare_cloud_migration import build_inventory, source_file, write_inventory


class CloudMigrationInventoryTests(unittest.TestCase):
    def test_inventory_preserves_ids_without_exporting_biometrics_or_credentials(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            images = root / "images"
            images.mkdir()
            (images / "photo.jpg").write_bytes(b"synthetic private image")
            database = root / "photos.db"
            connection = sqlite3.connect(database)
            connection.executescript("""
                create table events(id integer,event_name text);
                create table photos(id integer,event_id integer,filename text,file_path text);
                create table photo_sources(id integer,photo_id integer,relative_path text);
                create table event_source_folders(event_id integer,folder_path text);
                create table faces(id integer,photo_id integer,embedding_path text);
                create table users(password_hash text);
                insert into events values(3,'Private event');
                insert into photos values(4150,3,'photo.jpg','unused'),(4151,3,'missing.jpg','unused');
                insert into photo_sources values(1,4150,'photo.jpg'),(2,4151,'missing.jpg');
                insert into faces values(77,4150,'never-export-this-embedding');
                insert into users values('never-export-this-password');
            """)
            connection.execute("insert into event_source_folders values(3,?)", (str(images),))
            connection.commit()
            connection.close()
            before = database.read_bytes()
            inventory = build_inventory(database, root)
            self.assertEqual(database.read_bytes(), before)
            self.assertEqual([photo["photo_id"] for photo in inventory["photos"]], [4150, 4151])
            self.assertEqual(inventory["events"][0]["local_event_id"], 3)
            self.assertIsNone(inventory["events"][0]["existing_supabase_event_id"])
            self.assertEqual(inventory["summary"]["missing_sources"], 1)
            self.assertEqual(inventory["summary"]["available_bytes"], len(b"synthetic private image"))
            self.assertEqual(inventory["photos"][0]["face_count"], 1)
            serialized = json.dumps(inventory)
            for secret in [str(images), "never-export-this-embedding", "never-export-this-password"]:
                self.assertNotIn(secret, serialized)
            destination = root / ".secrets/cloud-migration/inventory.json"
            write_inventory(inventory, destination, root)
            with self.assertRaises(FileExistsError):
                write_inventory(inventory, destination, root)
            with self.assertRaises(ValueError):
                write_inventory(inventory, root / "online/inventory.json", root)

    def test_inventory_rejects_source_traversal_and_never_creates_a_missing_database(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            (root / "photo.jpg").write_bytes(b"synthetic")
            for relative in ["../photo.jpg", "./photo.jpg", "/photo.jpg", "C:/photo.jpg", "sub//photo.jpg", "\\\\server\\photo.jpg"]:
                self.assertIsNone(source_file(root, relative))
            self.assertEqual(source_file(root, "photo.jpg"), (root / "photo.jpg").resolve())
            missing = root / "missing.db"
            with self.assertRaises(FileNotFoundError):
                build_inventory(missing, root)
            self.assertFalse(missing.exists())


if __name__ == "__main__":
    unittest.main()
