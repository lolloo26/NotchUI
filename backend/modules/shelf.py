from __future__ import annotations

import json
import logging
import os
import uuid
from pathlib import Path
from typing import Any, TypedDict

from modules.settings import default_config_dir

logger = logging.getLogger(__name__)
MAX_SHELF_ITEMS = 100


class ShelfItem(TypedDict):
    id: str
    path: str
    name: str
    type: str
    available: bool


class StoredShelfItem(TypedDict):
    id: str
    path: str
    name: str
    type: str


def _validate_shelf(value: Any) -> list[StoredShelfItem]:
    if not isinstance(value, list) or len(value) > MAX_SHELF_ITEMS:
        raise ValueError("Shelf must contain at most 100 files.")

    items: list[StoredShelfItem] = []
    item_ids: set[str] = set()
    for item in value:
        if not isinstance(item, dict) or set(item) not in (
            {"id", "path", "name"},
            {"id", "path", "name", "type"},
        ):
            raise ValueError("Each shelf item must contain id, path, name, and type.")

        item_id = item["id"]
        path = item["path"]
        name = item["name"]
        if "type" in item:
            item_type = item["type"]
        elif isinstance(path, str):
            item_type = Path(path).suffix or "file"
        else:
            item_type = ""
        if not isinstance(item_id, str) or not 1 <= len(item_id) <= 64:
            raise ValueError("Shelf item IDs must contain between 1 and 64 characters.")
        if item_id in item_ids:
            raise ValueError("Shelf item IDs must be unique.")
        if not isinstance(path, str) or not path or len(path) > 32768 or "\0" in path:
            raise ValueError("Shelf item paths are invalid.")
        if not Path(path).is_absolute():
            raise ValueError("Shelf item paths must be absolute.")
        if not isinstance(name, str) or not 1 <= len(name) <= 255:
            raise ValueError("Shelf item names must contain between 1 and 255 characters.")
        if not isinstance(item_type, str) or not 1 <= len(item_type) <= 255:
            raise ValueError("Shelf item types must contain between 1 and 255 characters.")

        item_ids.add(item_id)
        items.append({"id": item_id, "path": path, "name": name, "type": item_type})
    return items


class DropShelfController:
    def __init__(self, state_path: Path | None = None) -> None:
        self._state_path = state_path or default_config_dir() / "shelf.json"
        self._items = self._load_state()

    @property
    def state(self) -> list[ShelfItem]:
        items: list[ShelfItem] = []
        for item in self._items:
            try:
                available = Path(item["path"]).is_file()
            except OSError:
                available = False
            items.append({**item, "available": available})
        return items

    def add(self, paths: Any) -> tuple[list[ShelfItem], int]:
        if not isinstance(paths, list) or not paths or len(paths) > MAX_SHELF_ITEMS:
            raise ValueError("Add between 1 and 100 files to the shelf.")

        next_items = self._items.copy()
        known_paths = {
            os.path.normcase(os.path.normpath(item["path"])) for item in next_items
        }
        added = 0
        rejected = 0

        for raw_path in paths:
            if not isinstance(raw_path, str) or not raw_path or "\0" in raw_path:
                rejected += 1
                continue

            try:
                candidate = Path(raw_path)
                if not candidate.is_absolute():
                    rejected += 1
                    continue
                path = candidate.resolve(strict=True)
                if not path.is_file():
                    rejected += 1
                    continue
            except (OSError, RuntimeError):
                rejected += 1
                continue

            normalized_path = os.path.normcase(os.path.normpath(str(path)))
            if normalized_path in known_paths:
                continue
            if len(next_items) >= MAX_SHELF_ITEMS:
                rejected += 1
                continue

            next_items.append(
                {
                    "id": uuid.uuid4().hex,
                    "path": str(path),
                    "name": path.name,
                    "type": path.suffix or "file",
                }
            )
            known_paths.add(normalized_path)
            added += 1

        if added == 0 and rejected:
            raise ValueError("Nessun file valido e disponibile da aggiungere.")
        if added:
            self._save_state(next_items)
            self._items = next_items
        return self.state, rejected

    def remove(self, item_id: Any) -> list[ShelfItem]:
        if not isinstance(item_id, str) or not item_id:
            raise ValueError("Shelf item ID is invalid.")

        next_items = [item for item in self._items if item["id"] != item_id]
        if len(next_items) == len(self._items):
            raise ValueError("Shelf item was not found.")
        self._save_state(next_items)
        self._items = next_items
        return self.state

    def clear(self) -> list[ShelfItem]:
        if self._items:
            self._save_state([])
            self._items = []
        return []

    def _load_state(self) -> list[StoredShelfItem]:
        try:
            raw = self._state_path.read_text(encoding="utf-8")
        except FileNotFoundError:
            return []
        except OSError:
            logger.exception("Unable to read saved file shelf; using an empty shelf.")
            return []

        try:
            return _validate_shelf(json.loads(raw))
        except (json.JSONDecodeError, TypeError, ValueError):
            logger.exception("Saved file shelf is invalid; using an empty shelf.")
            return []

    def _save_state(self, items: list[StoredShelfItem]) -> None:
        temporary_path = self._state_path.with_name(f"{self._state_path.name}.tmp")
        try:
            self._state_path.parent.mkdir(parents=True, exist_ok=True)
            temporary_path.write_text(
                json.dumps(items, indent=2) + "\n",
                encoding="utf-8",
            )
            temporary_path.replace(self._state_path)
        except OSError:
            try:
                temporary_path.unlink()
            except FileNotFoundError:
                pass
            logger.exception("Unable to persist the file shelf.")
            raise
