from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path

from modules.equalizer import BAND_FREQUENCIES, PRESETS, EqualizerController


class EqualizerControllerTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary_directory = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary_directory.name)
        self.state_path = self.root / "eq_state.json"
        self.apo_config_dir = self.root / "apo" / "config"

    def tearDown(self) -> None:
        self.temporary_directory.cleanup()

    def test_preset_is_saved_and_restored_without_equalizer_apo(self) -> None:
        controller = EqualizerController(self.state_path, self.apo_config_dir)

        state = controller.set_preset("Rock")
        restored = EqualizerController(self.state_path, self.apo_config_dir)

        self.assertEqual(state["preset"], "Rock")
        self.assertEqual(state["bands_db"], list(PRESETS["Rock"]))
        self.assertTrue(state["saved"])
        self.assertFalse(state["apo_installed"])
        self.assertEqual(restored.state["preset"], "Rock")
        self.assertEqual(restored.state["bands_db"], list(PRESETS["Rock"]))

    def test_custom_bands_are_written_to_graphic_eq_and_include_is_idempotent(self) -> None:
        self.apo_config_dir.mkdir(parents=True)
        config_path = self.apo_config_dir / "config.txt"
        config_path.write_text("# existing configuration\n", encoding="utf-8")
        controller = EqualizerController(self.state_path, self.apo_config_dir)
        bands = [0, 1.5, 2, -3, 4, 0, -1, 5, 2.5, 0]

        custom_state = controller.set_bands(bands)
        custom_graphic_eq = (self.apo_config_dir / "notchui_eq.txt").read_text(
            encoding="utf-8"
        )
        controller.set_preset("Jazz")
        state = controller.set_preset("Jazz")

        graphic_eq = (self.apo_config_dir / "notchui_eq.txt").read_text(
            encoding="utf-8"
        )
        config = config_path.read_text(encoding="utf-8")
        self.assertEqual(custom_state["preset"], "Custom")
        self.assertEqual(custom_state["bands_db"], [float(value) for value in bands])
        self.assertTrue(custom_state["apo_installed"])
        self.assertIsNone(custom_state["apo_error"])
        self.assertEqual(controller.state["preset"], "Jazz")
        self.assertIn(
            "GraphicEQ: 31 0; 63 1.5; 125 2; 250 -3", custom_graphic_eq
        )
        self.assertEqual(config.count("Include: notchui_eq.txt"), 1)
        self.assertEqual(
            graphic_eq.strip(),
            "GraphicEQ: "
            + "; ".join(
                f"{frequency} {value:g}"
                for frequency, value in zip(
                    BAND_FREQUENCIES, PRESETS["Jazz"], strict=True
                )
            ),
        )

    def test_custom_values_are_clamped_by_validation_not_silently_changed(self) -> None:
        controller = EqualizerController(self.state_path, self.apo_config_dir)

        with self.assertRaises(ValueError):
            controller.set_bands([0] * 9)
        with self.assertRaises(ValueError):
            controller.set_bands([0] * 9 + [12.1])
        with self.assertRaises(ValueError):
            controller.set_bands([0] * 9 + [float("nan")])

        self.assertEqual(controller.state["preset"], "Flat")
        self.assertFalse(self.state_path.exists())

    def test_include_detection_handles_existing_windows_path(self) -> None:
        self.apo_config_dir.mkdir(parents=True)
        config_path = self.apo_config_dir / "config.txt"
        config_path.write_text(
            'Include: "C:\\Program Files\\EqualizerAPO\\config\\notchui_eq.txt"\n',
            encoding="utf-8",
        )
        controller = EqualizerController(self.state_path, self.apo_config_dir)

        controller.set_preset("Bass")

        config = config_path.read_text(encoding="utf-8")
        self.assertEqual(config.count("Include:"), 1)
        self.assertEqual(json.loads(self.state_path.read_text())["preset"], "Bass")

    def test_apo_write_failure_keeps_local_state_and_reports_error(self) -> None:
        self.apo_config_dir.mkdir(parents=True)
        (self.apo_config_dir / "config.txt").mkdir()
        controller = EqualizerController(self.state_path, self.apo_config_dir)

        state = controller.set_preset("Pop")

        self.assertTrue(state["saved"])
        self.assertTrue(state["apo_installed"])
        self.assertIsNotNone(state["apo_error"])
        self.assertEqual(json.loads(self.state_path.read_text())["preset"], "Pop")


if __name__ == "__main__":
    unittest.main()
