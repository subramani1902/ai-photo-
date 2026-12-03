"""Create a private, read-only migration inventory. Never upload or move source files."""

import argparse
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path, PurePosixPath
import sqlite3
from uuid import uuid4

PROJECT_ROOT = Path(__file__).resolve().parents[1]


def source_file(root, relative):
    """Resolve only an existing regular file inside its explicitly assigned root."""
    if not root or not isinstance(relative, str) or not relative:
        return None
    relative = relative.replace("\\", "/")
    parts = relative.split("/")
    if relative.startswith("/") or any(part in {"", ".", ".."} or ":" in part for part in parts):
        return None
    try:
        base = Path(root).resolve(strict=True)
        candidate = base.joinpath(*PurePosixPath(relative).parts)
        if candidate.is_symlink():
            return None
        resolved = candidate.resolve(strict=True)
        return resolved if resolved.is_relative_to(base) and resolved.is_file() else None
    except (OSError, RuntimeError, ValueError):
        return None


def build_inventory(database, project_root=PROJECT_ROOT):
    database = Path(database).resolve(strict=True)
    connection = sqlite3.connect(database.as_uri() + "?mode=ro", uri=True)
    connection.row_factory = sqlite3.Row
    try:
        # Consistent metadata snapshot while the existing importer continues working.
        connection.execute("pragma busy_timeout=5000")
        connection.execute("begin")
        events = [dict(row) for row in connection.execute("select id,event_name from events order by id")]
        roots = {row["event_id"]: row["folder_path"] for row in connection.execute("select * from event_source_folders")}
        sources = {}
        for row in connection.execute("select photo_id,relative_path from photo_sources order by id"):
            sources.setdefault(row["photo_id"], []).append(row["relative_path"])
        faces = dict(connection.execute("select photo_id,count(*) from faces group by photo_id"))
        names = {event["id"]: event["event_name"] for event in events}
        photos, available = [], {}
        for row in connection.execute("select id,event_id,filename,file_path from photos order by event_id,id"):
            path = None
            relative_paths = sources.get(row["id"], [])
            for relative in relative_paths:
                path = source_file(roots.get(row["event_id"]), relative)
                if path:
                    break
            if path is None:
                # Same constrained managed-copy fallback used by the current photo service.
                name = names[row["event_id"]]
                if name not in {".", ".."} and Path(name).name == name:
                    base = (Path(project_root) / "storage/events" / name).resolve()
                    try:
                        candidate = Path(row["file_path"]).resolve()
                        if candidate.is_relative_to(base):
                            path = source_file(base, candidate.relative_to(base).as_posix())
                    except (OSError, ValueError):
                        pass
            size = modified = None
            if path:
                try:
                    stat = path.stat()
                    size, modified = stat.st_size, stat.st_mtime_ns
                    available[str(path).casefold()] = size
                except OSError:
                    path = None
            photos.append({
                "local_event_id": row["event_id"], "photo_id": row["id"], "filename": row["filename"],
                "source_paths": relative_paths, "source_available": path is not None,
                "byte_size": size, "modified_ns": modified, "face_count": faces.get(row["id"], 0),
            })
        # No password hashes, API tokens, absolute HDD paths or embedding vectors are exported.
        engine_hashes = {}
        for relative in ["app/ai/face_engine.py", "app/services/persistent_face_index.py", "app/services/remote_matching.py"]:
            path = Path(project_root) / relative
            if path.is_file():
                engine_hashes[relative] = hashlib.sha256(path.read_bytes()).hexdigest()
        return {
            "schema_version": 1, "generated_at": datetime.now(timezone.utc).isoformat(),
            "mode": "inventory_only", "requires_source_checksums_before_transfer": True,
            "events": [{"local_event_id": event["id"], "name": event["event_name"],
                        "existing_supabase_event_id": None} for event in events],
            "photos": photos, "preserved_engine_sha256": engine_hashes,
            "summary": {"events": len(events), "photos": len(photos),
                        "available_source_files": len(available), "available_bytes": sum(available.values()),
                        "missing_sources": sum(not photo["source_available"] for photo in photos),
                        "photos_with_faces": len(faces), "face_records": sum(faces.values())},
        }
    finally:
        connection.close()


def write_inventory(inventory, destination, project_root=PROJECT_ROOT):
    destination = Path(destination).resolve()
    private_root = (Path(project_root) / ".secrets/cloud-migration").resolve()
    if destination == private_root or not destination.is_relative_to(private_root):
        raise ValueError("Save migration inventories inside .secrets/cloud-migration, never the public website.")
    destination.parent.mkdir(parents=True, exist_ok=True)
    # Exclusive create preserves every prior snapshot; never overwrite a migration mapping.
    with destination.open("x", encoding="utf-8") as stream:
        json.dump(inventory, stream, ensure_ascii=False, indent=2)
        stream.write("\n")
    return destination


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--database", type=Path, default=PROJECT_ROOT / "event_photos.db")
    args = parser.parse_args()
    inventory = build_inventory(args.database)
    filename = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ") + "-" + uuid4().hex[:8] + ".json"
    destination = write_inventory(inventory, PROJECT_ROOT / ".secrets/cloud-migration" / filename)
    print(json.dumps({"inventory": str(destination), **inventory["summary"],
                      "cloud_changed": False, "source_files_changed": False}))


if __name__ == "__main__":
    main()
