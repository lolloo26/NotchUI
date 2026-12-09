from __future__ import annotations

import json
import logging
import os
import re
from pathlib import Path
from typing import Any, Literal

import psutil
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

logger = logging.getLogger(__name__)

Theme = Literal[
    "liquid-glass",
    "matte-glass",
    "white",
    "beige",
    "black",
    "obsidian",
    "cobalt",
    "purple",
    "teal",
    "frost",
    "rose",
    "orange",
    "cerulean",
    "transparent",
    "album",
]
Size = Literal["xs", "compact", "medium", "large"]
Position = Literal["bottom", "top", "left", "right"]
GlassTint = Literal["clear", "azure", "violet", "mint", "smoke", "rose", "amber", "ocean"]
WindowAnimationStyle = Literal["genie", "pop", "glide", "windows", "none"]
WindowAnimationSpeed = Literal["fast", "normal", "smooth"]


def low_end_pc() -> bool:
    try:
        memory = psutil.virtual_memory().total
        processors = psutil.cpu_count(logical=True) or 1
    except (OSError, RuntimeError) as error:
        logger.warning("Unable to detect hardware for ecoMode default: %s", error)
        return False
    return memory <= 8 * 1024**3 or processors <= 4


class StrictDocument(BaseModel):
    model_config = ConfigDict(
        allow_inf_nan=False,
        extra="forbid",
        populate_by_name=True,
        strict=True,
    )


class PreMeetingPause(StrictDocument):
    enabled: bool = True
    minutes: int = Field(default=2, ge=1, le=60)


class AiLimitWarning(StrictDocument):
    enabled: bool = True
    thresholdPercent: int = Field(default=85, ge=50, le=99)
    criticalPercent: int = Field(default=95, ge=60, le=100)
    horizonHours: int = Field(default=24, ge=1)

    @model_validator(mode="after")
    def keep_critical_above_threshold(self) -> AiLimitWarning:
        if self.criticalPercent <= self.thresholdPercent:
            self.criticalPercent = self.thresholdPercent + 1
        return self


class RevenueMilestone(StrictDocument):
    enabled: bool = True
    milestones: list[float] = Field(default_factory=lambda: [1000, 3000, 5000, 10000])

    @model_validator(mode="after")
    def sort_milestones(self) -> RevenueMilestone:
        if any(value <= 0 for value in self.milestones):
            raise ValueError("Revenue milestones must be positive.")
        self.milestones.sort()
        return self


class RenewalReminder(StrictDocument):
    enabled: bool = True
    hours: int = Field(default=24, ge=1)
    keywords: list[str] = Field(
        default_factory=lambda: ["renewal", "subscription", "billing", "renews"]
    )


class AutomationsSettings(StrictDocument):
    preMeetingPause: PreMeetingPause = Field(default_factory=PreMeetingPause)
    aiLimitWarning: AiLimitWarning = Field(default_factory=AiLimitWarning)
    revenueMilestone: RevenueMilestone = Field(default_factory=RevenueMilestone)
    renewalReminder: RenewalReminder = Field(default_factory=RenewalReminder)


class ProvidersSettings(StrictDocument):
    leetcodeUsername: str = ""
    githubUsername: str = ""
    xUsername: str = ""
    youtubeChannelId: str = ""
    instagramUserId: str = ""
    tiktokUsername: str = ""
    gmailAddress: str = ""
    apiCounterUrl: str = ""
    apiCounterJsonPath: str = ""
    apiCounterLabel: str = "API calls"
    weatherLatitude: float = Field(default=40.7128, ge=-90, le=90)
    weatherLongitude: float = Field(default=-74.0060, ge=-180, le=180)
    weatherCity: str = "New York"
    weatherFahrenheit: bool = True
    revenueGoal: float = Field(default=15000, gt=0)
    deepseekBudget: float = Field(default=50, gt=0)
    grokBudget: float = Field(default=50, gt=0)
    useLocalCliCredentials: bool = False
    pollMinutes: int = Field(default=5, ge=1, le=120)


class PrayerSettings(StrictDocument):
    source: Literal["mawaqit", "city"] = "city"
    mosqueSlug: str = ""
    mosqueName: str = ""
    city: str = ""
    latitude: float = Field(default=0, ge=-90, le=90)
    longitude: float = Field(default=0, ge=-180, le=180)
    method: Literal[2, 3, 4, 12] = 3
    reminderMinutes: Literal[0, 5, 10, 15] = 10
    alerts: list[Literal["fajr", "sunrise", "dhuhr", "asr", "maghrib", "isha"]] = Field(
        default_factory=lambda: ["fajr", "dhuhr", "asr", "maghrib", "isha"]
    )
    chime: bool = True
    nativeToasts: bool = True


class WorldClock(StrictDocument):
    label: str = Field(min_length=1, max_length=4)
    timeZone: str = Field(min_length=1)

    @model_validator(mode="after")
    def normalize_label(self) -> WorldClock:
        self.label = self.label.upper()
        if not 1 <= len(self.label) <= 4:
            raise ValueError("World clock labels must contain between 1 and 4 characters.")
        return self


class SettingsDocument(StrictDocument):
    schemaVersion: Literal[8] = Field(default=8, alias="schema")
    hasCompletedSetup: bool = False
    theme: Theme = "beige"
    size: Size = "medium"
    position: Position = "bottom"
    monitor: str | None = None
    monitorPinned: bool = False
    taskbarMode: Literal["native", "auto_hide", "completely_hidden"] = "completely_hidden"
    hideOnFullscreen: bool = True
    hideOnMaximized: bool = False
    bassVisualizer: bool = False
    fullscreenDwellReveal: bool = False
    autoHideDock: bool = True
    dockAllMonitors: bool = True
    glassAllMonitors: bool = False
    macosWindowAnimation: bool = True
    windowAnimationStyle: WindowAnimationStyle = "genie"
    windowAnimationSpeed: WindowAnimationSpeed = "normal"
    glassTint: GlassTint = "clear"
    simulation: bool = False
    doNotDisturb: bool = False
    launchAtLogin: bool = True
    ecoMode: bool = Field(default_factory=low_end_pc)
    accent: str = "#0A84FF"
    language: Literal[
        "fr", "en", "es", "ar", "de", "tr", "ja", "pt", "it", "ru", "ko", "zh", "nl", "fa"
    ] = "fr"
    glassFrostLevel: float = Field(default=0.2, ge=0, le=1)
    clearMode: bool = False
    musicAmbiance: bool = False
    glassBulge: bool = True
    captureVisible: bool = False
    disabledModules: list[str] = Field(default_factory=list)
    appsScope: Literal["all", "monitor"] = "all"
    appOrder: list[str] = Field(default_factory=list)
    appsMax: Literal[0, 4, 6, 8, 10, 12] = 0
    appVolumeStep: Literal[1, 2, 5] = 5
    winKeySearch: bool = False
    winKeyMenu: bool = True
    searchHotkey: bool = False
    windowOverlap: Literal["float", "reserve"] = "float"
    dockOffset: int = Field(default=10, ge=0, le=48)
    timeFormat: Literal["auto", "12h", "24h"] = "auto"
    startButtonImagePath: str | None = None
    startButtonWidth: float = Field(default=1, ge=1, le=4)
    startButtonFit: Literal["cover", "contain"] = "cover"
    customCss: str = Field(default="", max_length=32768)
    dockRadius: float = Field(default=22, ge=8, le=34)
    glassRefraction: float = Field(default=1, ge=0.5, le=2)
    pomodoroFocusMinutes: int = Field(default=25, ge=1)
    pomodoroBreakMinutes: int = Field(default=5, ge=1)
    worldClocks: list[WorldClock] = Field(
        default_factory=lambda: [
            WorldClock(label="NYC", timeZone="America/New_York"),
            WorldClock(label="LDN", timeZone="Europe/London"),
            WorldClock(label="TYO", timeZone="Asia/Tokyo"),
        ]
    )
    automations: AutomationsSettings = Field(default_factory=AutomationsSettings)
    providers: ProvidersSettings = Field(default_factory=ProvidersSettings)
    prayer: PrayerSettings = Field(default_factory=PrayerSettings)

    @field_validator("accent")
    @classmethod
    def validate_accent(cls, value: str) -> str:
        if not re.fullmatch(r"#[\da-fA-F]{6}", value):
            raise ValueError("accent must be a six-digit hexadecimal color.")
        return value.upper()

    @field_validator("startButtonImagePath")
    @classmethod
    def reject_invalid_image_path_text(cls, value: str | None) -> str | None:
        if value is not None and "\0" in value:
            raise ValueError("startButtonImagePath must not contain a null character.")
        return value

    @model_validator(mode="after")
    def enforce_cross_field_constraints(self) -> SettingsDocument:
        if self.winKeySearch and self.winKeyMenu:
            raise ValueError("winKeySearch and winKeyMenu cannot both be enabled.")
        if self.windowOverlap == "reserve":
            self.autoHideDock = False
        dock_heights = {"xs": 34, "compact": 40, "medium": 48, "large": 58}
        self.dockRadius = min(self.dockRadius, dock_heights[self.size] / 2)
        if len(self.customCss.encode("utf-8")) > 32 * 1024:
            raise ValueError("customCss must not exceed 32 KiB.")
        return self


def default_config_dir() -> Path:
    local_app_data = os.environ.get("LOCALAPPDATA")
    if local_app_data:
        return Path(local_app_data) / "NotchUI"
    if os.name == "nt":
        return Path.home() / "AppData" / "Local" / "NotchUI"
    config_home = os.environ.get("XDG_CONFIG_HOME")
    return (
        Path(config_home) / "NotchUI"
        if config_home
        else Path.home() / ".config" / "NotchUI"
    )


def _default_settings_path() -> Path:
    return default_config_dir() / "settings.json"


class SettingsController:
    def __init__(self, state_path: Path | None = None) -> None:
        self._state_path = state_path or _default_settings_path()
        self._state = self._load_state()

    @property
    def state(self) -> dict[str, Any]:
        return self._state.model_dump(mode="json", by_alias=True)

    def update(self, patch: Any) -> dict[str, Any]:
        if not isinstance(patch, dict):
            raise ValueError("Settings patch must be a JSON object.")
        image_path = patch.get("startButtonImagePath")
        if isinstance(image_path, str):
            candidate = Path(image_path)
            if (
                "\0" in image_path
                or not candidate.is_absolute()
                or candidate.suffix.lower() not in {".gif", ".png", ".jpg", ".jpeg", ".webp"}
                or not candidate.is_file()
            ):
                raise ValueError("Choose an existing GIF, PNG, JPG, or WebP image file.")

        merged = self._deep_merge(self.state, patch)

        next_state = SettingsDocument.model_validate(merged)
        self._save_state(next_state)
        self._state = next_state
        return self.state

    @classmethod
    def _deep_merge(cls, current: dict[str, Any], patch: dict[str, Any]) -> dict[str, Any]:
        merged = current.copy()
        for key, value in patch.items():
            if isinstance(value, dict) and isinstance(merged.get(key), dict):
                merged[key] = cls._deep_merge(merged[key], value)
            else:
                merged[key] = value
        return merged

    def _load_state(self) -> SettingsDocument:
        try:
            raw = self._state_path.read_text(encoding="utf-8")
        except FileNotFoundError:
            return SettingsDocument()
        except OSError:
            logger.exception("Unable to read saved settings; using defaults.")
            return SettingsDocument()

        try:
            return SettingsDocument.model_validate_json(raw)
        except (ValueError, TypeError):
            logger.exception("Saved settings are invalid; using defaults.")
            return SettingsDocument()

    def _save_state(self, state: SettingsDocument) -> None:
        temporary_path = self._state_path.with_name(f"{self._state_path.name}.tmp")
        try:
            self._state_path.parent.mkdir(parents=True, exist_ok=True)
            temporary_path.write_text(
                json.dumps(state.model_dump(mode="json", by_alias=True), indent=2) + "\n",
                encoding="utf-8",
            )
            temporary_path.replace(self._state_path)
        except OSError:
            try:
                temporary_path.unlink()
            except FileNotFoundError:
                pass
            logger.exception("Unable to persist settings.")
            raise
