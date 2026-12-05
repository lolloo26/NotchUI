from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path

from modules.layout import DEFAULT_LAYOUT, LayoutController


class LayoutControllerTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary_directory = tempfile.TemporaryDirectory()
        self.state_path = Path(self.temporary_directory.name) / "layout.json"
        self.layout = LayoutController(self.state_path)

    def tearDown(self) -> None:
        self.temporary_directory.cleanup()

    def test_default_layout_matches_the_declared_instances_and_order(self) -> None:
        self.assertEqual(self.layout.state, DEFAULT_LAYOUT)
        self.assertFalse(self.state_path.exists())

    def test_unknown_widgets_are_preserved_and_layout_is_persisted(self) -> None:
        updated = [
            {"instanceId": "external-widget", "widgetId": "future-module", "span": "3x1"},
            {"instanceId": "media-copy", "widgetId": "media", "span": "2x1"},
        ]

        self.assertEqual(self.layout.update(updated), updated)
        self.assertEqual(json.loads(self.state_path.read_text(encoding="utf-8")), updated)
        self.assertEqual(LayoutController(self.state_path).state, updated)

    def test_invalid_span_and_duplicate_instances_are_rejected_atomically(self) -> None:
        with self.assertRaisesRegex(ValueError, "span"):
            self.layout.update(
                [{"instanceId": "bad-span", "widgetId": "future", "span": "4x1"}]
            )
        with self.assertRaisesRegex(ValueError, "unique"):
            self.layout.update(
                [
                    {"instanceId": "duplicate", "widgetId": "media", "span": "1x1"},
                    {"instanceId": "duplicate", "widgetId": "cpu", "span": "1x1"},
                ]
            )

        self.assertEqual(self.layout.state, DEFAULT_LAYOUT)
        self.assertFalse(self.state_path.exists())


if __name__ == "__main__":
    unittest.main()
