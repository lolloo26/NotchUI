from __future__ import annotations

import json
import logging
from pathlib import Path
from typing import Any, Literal, TypedDict

from modules.settings import default_config_dir

logger = logging.getLogger(__name__)
LayoutSpan = Literal["1x1", "2x1", "3x1", "auto"]
VALID_SPANS = {"1x1", "2x1", "3x1", "auto"}

DEFAULT_LAYOUT: list[dict[str, str]] = [
    {"instanceId": "apps-default", "widgetId": "apps", "span": "auto"},
    {"instanceId": "search-default", "widgetId": "search", "span": "2x1"},
    {"instanceId": "media-default", "widgetId": "media", "span": "2x1"},
    {"instanceId": "claude-default", "widgetId": "claude", "span": "2x1"},
    {"instanceId": "calendar-default", "widgetId": "calendar", "span": "2x1"},
    {"instanceId": "cpu-default", "widgetId": "cpu", "span": "1x1"},
    {"instanceId": "weather-default", "widgetId": "weather", "span": "2x1"},
    {"instanceId": "volume-default", "widgetId": "volume", "span": "1x1"},
    {"instanceId": "hidden-tray-default", "widgetId": "hidden-tray", "span": "auto"},
    {"instanceId": "clock-default", "widgetId": "clock", "span": "1x1"},
]


class LayoutEntry(TypedDict):
    instanceId: str
    widgetId: str
    span: LayoutSpan


def _validate_layout(value: Any) -> list[LayoutEntry]:
    if not isinstance(value, list) or len(value) > 100:
        raise ValueError("Layout must be a list with at most 100 entries.")

    layout: list[LayoutEntry] = []
    instance_ids: set[str] = set()
    for entry in value:
        if not isinstance(entry, dict) or set(entry) != {"instanceId", "widgetId", "span"}:
            raise ValueError("Each layout entry must have instanceId, widgetId, and span.")

        instance_id = entry["instanceId"]
        widget_id = entry["widgetId"]
        span = entry["span"]
        if not isinstance(instance_id, str) or not 1 <= len(instance_id) <= 128:
            raise ValueError("Layout instanceId must contain between 1 and 128 characters.")
        if instance_id in instance_ids:
            raise ValueError("Layout instanceId values must be unique.")
        if not isinstance(widget_id, str) or not 1 <= len(widget_id) <= 80:
            raise ValueError("Layout widgetId must contain between 1 and 80 characters.")
        if not isinstance(span, str) or span not in VALID_SPANS:
            raise ValueError("Layout span must be 1x1, 2x1, 3x1, or auto.")

        instance_ids.add(instance_id)
        layout.append(
            {
                "instanceId": instance_id,
                "widgetId": widget_id,
                "span": span,
            }
        )
    return layout


class LayoutController:
    def __init__(self, state_path: Path | None = None) -> None:
        self._state_path = state_path or default_config_dir() / "layout.json"
        self._state = self._load_state()

    @property
    def state(self) -> list[LayoutEntry]:
        return [entry.copy() for entry in self._state]

    def update(self, layout: Any) -> list[LayoutEntry]:
        next_state = _validate_layout(layout)
        self._save_state(next_state)
        self._state = next_state
        return self.state

    def _load_state(self) -> list[LayoutEntry]:
        try:
            raw = self._state_path.read_text(encoding="utf-8")
        except FileNotFoundError:
            return _validate_layout(DEFAULT_LAYOUT)
        except OSError:
            logger.exception("Unable to read saved widget layout; using defaults.")
            return _validate_layout(DEFAULT_LAYOUT)

        try:
            return _validate_layout(json.loads(raw))
        except (json.JSONDecodeError, TypeError, ValueError):
            logger.exception("Saved widget layout is invalid; using defaults.")
            return _validate_layout(DEFAULT_LAYOUT)

    def _save_state(self, layout: list[LayoutEntry]) -> None:
        temporary_path = self._state_path.with_name(f"{self._state_path.name}.tmp")
        try:
            self._state_path.parent.mkdir(parents=True, exist_ok=True)
            temporary_path.write_text(
                json.dumps(layout, indent=2) + "\n",
                encoding="utf-8",
            )
            temporary_path.replace(self._state_path)
        except OSError:
            try:
                temporary_path.unlink()
            except FileNotFoundError:
                pass
            logger.exception("Unable to persist widget layout.")
            raise
