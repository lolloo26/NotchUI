from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path

from modules.shelf import DropShelfController


class DropShelfControllerTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary_directory = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary_directory.name)
        self.state_path = self.root / "shelf.json"
        self.shelf = DropShelfController(self.state_path)

    def tearDown(self) -> None:
        self.temporary_directory.cleanup()

    def test_added_files_are_persisted_and_missing_files_remain_removable(self) -> None:
        file_path = self.root / "notes.txt"
        file_path.write_text("saved", encoding="utf-8")

        state, rejected = self.shelf.add([str(file_path), str(file_path)])

        self.assertEqual(rejected, 0)
        self.assertEqual(len(state), 1)
        self.assertTrue(state[0]["available"])
        self.assertEqual(state[0]["type"], ".txt")
        self.assertEqual(json.loads(self.state_path.read_text(encoding="utf-8"))[0]["path"], str(file_path))
        self.assertEqual(json.loads(self.state_path.read_text(encoding="utf-8"))[0]["type"], ".txt")

        file_path.unlink()
        restored = DropShelfController(self.state_path)
        self.assertFalse(restored.state[0]["available"])
        self.assertEqual(restored.state[0]["name"], "notes.txt")
        self.assertEqual(restored.remove(state[0]["id"]), [])

    def test_legacy_saved_items_get_a_derived_type(self) -> None:
        self.state_path.write_text(
            json.dumps([{"id": "legacy", "path": str(self.root / "archive.zip"), "name": "archive.zip"}]),
            encoding="utf-8",
        )

        restored = DropShelfController(self.state_path)

        self.assertEqual(restored.state[0]["type"], ".zip")

    def test_invalid_files_are_rejected_without_changing_the_shelf(self) -> None:
        folder = self.root / "folder"
        folder.mkdir()

        with self.assertRaisesRegex(ValueError, "Nessun file valido"):
            self.shelf.add([str(folder)])

        self.assertEqual(self.shelf.state, [])
        self.assertFalse(self.state_path.exists())

    def test_valid_files_are_added_when_other_dropped_items_are_invalid(self) -> None:
        file_path = self.root / "notes.txt"
        file_path.write_text("saved", encoding="utf-8")
        folder = self.root / "folder"
        folder.mkdir()

        state, rejected = self.shelf.add([str(file_path), str(folder)])

        self.assertEqual(len(state), 1)
        self.assertEqual(rejected, 1)

    def test_clear_persists_an_empty_shelf(self) -> None:
        file_path = self.root / "notes.txt"
        file_path.write_text("saved", encoding="utf-8")
        self.shelf.add([str(file_path)])

        self.assertEqual(self.shelf.clear(), [])
        self.assertEqual(json.loads(self.state_path.read_text(encoding="utf-8")), [])


if __name__ == "__main__":
    unittest.main()
