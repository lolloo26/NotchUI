from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path

from pydantic import ValidationError

from modules.settings import SettingsController, low_end_pc


class SettingsControllerTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary_directory = tempfile.TemporaryDirectory()
        self.state_path = Path(self.temporary_directory.name) / "settings.json"
        self.settings = SettingsController(self.state_path)

    def tearDown(self) -> None:
        self.temporary_directory.cleanup()

    def test_defaults_use_the_documented_schema_and_values(self) -> None:
        state = self.settings.state

        self.assertEqual(state["schema"], 8)
        self.assertTrue(state["hideOnFullscreen"])
        self.assertFalse(state["hideOnMaximized"])
        self.assertFalse(state["bassVisualizer"])
        self.assertEqual(state["theme"], "beige")
        self.assertEqual(state["size"], "medium")
        self.assertEqual(state["ecoMode"], low_end_pc())
        self.assertEqual(state["providers"]["weatherCity"], "New York")
        self.assertEqual(
            [clock["label"] for clock in state["worldClocks"]],
            ["NYC", "LDN", "TYO"],
        )
        self.assertFalse(self.state_path.exists())

    def test_nested_patch_is_atomic_canonicalized_and_persistent(self) -> None:
        state = self.settings.update(
            {
                "theme": "black",
                "providers": {"weatherCity": "Rome"},
                "automations": {"aiLimitWarning": {"thresholdPercent": 90}},
                "worldClocks": [{"label": "nyc", "timeZone": "America/New_York"}],
            }
        )

        self.assertEqual(state["theme"], "black")
        self.assertEqual(state["providers"]["weatherCity"], "Rome")
        self.assertEqual(state["providers"]["weatherLatitude"], 40.7128)
        self.assertEqual(state["automations"]["aiLimitWarning"]["thresholdPercent"], 90)
        self.assertEqual(state["automations"]["aiLimitWarning"]["criticalPercent"], 95)
        self.assertEqual(state["worldClocks"][0]["label"], "NYC")
        self.assertEqual(json.loads(self.state_path.read_text(encoding="utf-8")), state)
        self.assertEqual(SettingsController(self.state_path).state, state)

    def test_hide_on_fullscreen_setting_is_persisted(self) -> None:
        state = self.settings.update({"hideOnFullscreen": False})

        self.assertFalse(state["hideOnFullscreen"])
        self.assertFalse(SettingsController(self.state_path).state["hideOnFullscreen"])

    def test_hide_on_maximized_setting_is_persisted(self) -> None:
        state = self.settings.update({"hideOnMaximized": True})

        self.assertTrue(state["hideOnMaximized"])
        self.assertTrue(SettingsController(self.state_path).state["hideOnMaximized"])

    def test_bass_visualizer_setting_is_persisted(self) -> None:
        state = self.settings.update({"bassVisualizer": True})

        self.assertTrue(state["bassVisualizer"])
        self.assertTrue(SettingsController(self.state_path).state["bassVisualizer"])

    def test_older_schema_eight_settings_default_bass_visualizer_to_disabled(self) -> None:
        self.state_path.write_text('{"schema": 8, "theme": "black"}', encoding="utf-8")

        settings = SettingsController(self.state_path)

        self.assertEqual(settings.state["schema"], 8)
        self.assertFalse(settings.state["bassVisualizer"])

    def test_album_theme_is_persisted(self) -> None:
        state = self.settings.update({"theme": "album"})

        self.assertEqual(state["theme"], "album")
        self.assertEqual(SettingsController(self.state_path).state["theme"], "album")

    def test_invalid_patch_does_not_change_or_persist_state(self) -> None:
        with self.assertRaises(ValidationError):
            self.settings.update({"theme": "not-a-theme"})

        self.assertEqual(self.settings.state["theme"], "beige")
        self.assertFalse(self.state_path.exists())

    def test_cross_field_constraints_are_applied_or_rejected(self) -> None:
        state = self.settings.update(
            {"windowOverlap": "reserve", "size": "xs", "dockRadius": 34}
        )

        self.assertFalse(state["autoHideDock"])
        self.assertEqual(state["dockRadius"], 17)
        with self.assertRaises(ValidationError):
            self.settings.update({"winKeySearch": True})

    def test_custom_css_limit_counts_utf8_bytes(self) -> None:
        with self.assertRaises(ValidationError):
            self.settings.update({"customCss": "é" * (16 * 1024 + 1)})

    def test_start_button_image_rejects_arbitrary_paths(self) -> None:
        image_path = Path(self.temporary_directory.name) / "not-an-image.txt"
        image_path.write_text("test", encoding="utf-8")

        with self.assertRaisesRegex(ValueError, "existing GIF, PNG, JPG, or WebP"):
            self.settings.update({"startButtonImagePath": str(image_path)})

        self.assertIsNone(self.settings.state["startButtonImagePath"])


if __name__ == "__main__":
    unittest.main()
