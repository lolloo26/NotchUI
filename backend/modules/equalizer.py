from __future__ import annotations

import json
import logging
import math
import os
import re
from pathlib import Path
from typing import Any

logger = logging.getLogger(__name__)

BAND_FREQUENCIES = (31, 63, 125, 250, 500, 1000, 2000, 4000, 8000, 16000)
DEFAULT_PRESET = "Flat"
PRESETS: dict[str, tuple[float, ...]] = {
    "Flat": (0, 0, 0, 0, 0, 0, 0, 0, 0, 0),
    "Bass": (6, 5, 4, 2, 0, -1, -2, -2, -2, -2),
    "Treble": (-2, -2, -1, 0, 1, 2, 4, 5, 6, 6),
    "Vocal": (-3, -2, 0, 2, 4, 4, 2, 1, -1, -2),
    "Pop": (-1, 2, 4, 2, -1, -1, 2, 3, 2, 1),
    "Rock": (4, 3, -2, -4, -1, 2, 4, 5, 5, 5),
    "Jazz": (3, 2, 1, 2, -2, -2, 0, 2, 3, 4),
    "Classic": (4, 3, 2, 1, -1, -1, 0, 2, 3, 4),
}
_INCLUDE_NAME = "notchui_eq.txt"
_INCLUDE_PATTERN = re.compile(r"^\s*Include\s*:", re.IGNORECASE)


def _default_state_path() -> Path:
    local_app_data = os.environ.get("LOCALAPPDATA")
    if local_app_data:
        return Path(local_app_data) / "NotchUI" / "eq_state.json"
    return Path(__file__).resolve().parents[1] / "eq_state.json"


def _normalize_bands(value: Any) -> list[float]:
    if not isinstance(value, (list, tuple)) or len(value) != len(BAND_FREQUENCIES):
        raise ValueError("bands_db must contain exactly 10 values.")

    bands: list[float] = []
    for band in value:
        if isinstance(band, bool) or not isinstance(band, (int, float)):
            raise ValueError("Each equalizer band must be a number.")
        if not math.isfinite(band) or band < -12 or band > 12:
            raise ValueError("Equalizer band values must be between -12 and +12 dB.")
        normalized = round(float(band), 1)
        bands.append(0.0 if normalized == 0 else normalized)
    return bands


class EqualizerController:
    """Persists ten-band EQ settings and applies them through Equalizer APO."""

    def __init__(
        self,
        state_path: Path | None = None,
        apo_config_dir: Path | None = None,
    ) -> None:
        self._state_path = state_path or _default_state_path()
        self._apo_config_dir = apo_config_dir or Path(
            r"C:\Program Files\EqualizerAPO\config"
        )
        self._state, self._saved = self._load_state()
        self._apo_installed = self._apo_config_dir.is_dir()
        self._apo_error: str | None = None

    @property
    def state(self) -> dict[str, Any]:
        return {
            **self._state,
            "saved": self._saved,
            "apo_installed": self._apo_installed,
            "apo_error": self._apo_error,
        }

    def initialize(self) -> dict[str, Any]:
        self._apply_to_apo()
        return self.state

    def set_preset(self, preset: Any) -> dict[str, Any]:
        if not isinstance(preset, str) or preset not in PRESETS:
            raise ValueError("Unknown equalizer preset.")
        return self._update_state(preset, list(PRESETS[preset]))

    def set_bands(self, bands_db: Any) -> dict[str, Any]:
        return self._update_state("Custom", _normalize_bands(bands_db))

    def _update_state(self, preset: str, bands_db: list[float]) -> dict[str, Any]:
        next_state = {"preset": preset, "bands_db": bands_db}
        self._save_state(next_state)
        self._state = next_state
        self._apply_to_apo()
        return self.state

    def _load_state(self) -> tuple[dict[str, Any], bool]:
        try:
            raw = self._state_path.read_text(encoding="utf-8")
        except FileNotFoundError:
            return self._default_state(), True
        except OSError:
            logger.exception("Unable to read the saved equalizer state.")
            return self._default_state(), False

        try:
            parsed = json.loads(raw)
            if not isinstance(parsed, dict):
                raise ValueError("Saved equalizer state must be an object.")
            preset = parsed.get("preset")
            if preset not in PRESETS and preset != "Custom":
                raise ValueError("Saved equalizer preset is invalid.")
            bands_db = _normalize_bands(parsed.get("bands_db"))
            if preset in PRESETS and bands_db != list(PRESETS[preset]):
                raise ValueError("Saved equalizer preset and bands do not match.")
            return {"preset": preset, "bands_db": bands_db}, True
        except (json.JSONDecodeError, TypeError, ValueError) as error:
            logger.warning("Ignoring invalid saved equalizer state: %s", error)
            return self._default_state(), False

    def _save_state(self, state: dict[str, Any]) -> None:
        temporary_path = self._state_path.with_name(f"{self._state_path.name}.tmp")
        try:
            self._state_path.parent.mkdir(parents=True, exist_ok=True)
            temporary_path.write_text(
                json.dumps(state, indent=2) + "\n",
                encoding="utf-8",
            )
            temporary_path.replace(self._state_path)
        except OSError:
            try:
                temporary_path.unlink()
            except FileNotFoundError:
                pass
            logger.exception("Unable to persist equalizer settings.")
            raise
        self._saved = True

    def _apply_to_apo(self) -> None:
        self._apo_installed = self._apo_config_dir.is_dir()
        self._apo_error = None
        if not self._apo_installed:
            return

        try:
            config_path = self._apo_config_dir / "config.txt"
            eq_path = self._apo_config_dir / _INCLUDE_NAME
            graphic_eq = "GraphicEQ: " + "; ".join(
                f"{frequency} {self._format_db(value)}"
                for frequency, value in zip(
                    BAND_FREQUENCIES, self._state["bands_db"], strict=True
                )
            )
            self._write_atomically(eq_path, graphic_eq + "\n")

            existing_config = (
                config_path.read_text(encoding="utf-8-sig")
                if config_path.exists()
                else ""
            )
            if not self._has_include(existing_config):
                separator = (
                    ""
                    if not existing_config or existing_config.endswith("\n")
                    else "\n"
                )
                updated_config = f"{existing_config}{separator}Include: {_INCLUDE_NAME}\n"
                self._write_atomically(config_path, updated_config)
        except (OSError, UnicodeError):
            self._apo_error = (
                "Equalizer APO was detected, but its configuration could not be updated."
            )
            logger.exception("Unable to apply equalizer settings through Equalizer APO.")

    @staticmethod
    def _format_db(value: float) -> str:
        return f"{value:g}"

    @staticmethod
    def _has_include(config: str) -> bool:
        for line in config.splitlines():
            if not _INCLUDE_PATTERN.match(line):
                continue
            include_path = line.split(":", maxsplit=1)[1].strip().strip("\"'")
            file_name = include_path.replace("\\", "/").rsplit("/", maxsplit=1)[-1]
            if file_name.casefold() == _INCLUDE_NAME.casefold():
                return True
        return False

    @staticmethod
    def _write_atomically(path: Path, content: str) -> None:
        temporary_path = path.with_name(f"{path.name}.tmp")
        try:
            temporary_path.write_text(content, encoding="utf-8")
            temporary_path.replace(path)
        except OSError:
            try:
                temporary_path.unlink()
            except FileNotFoundError:
                pass
            raise

    @staticmethod
    def _default_state() -> dict[str, Any]:
        return {"preset": DEFAULT_PRESET, "bands_db": list(PRESETS[DEFAULT_PRESET])}
