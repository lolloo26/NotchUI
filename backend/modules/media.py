from __future__ import annotations

import asyncio
import base64
import importlib
import logging
import math
import sys
import time
from datetime import timedelta
from typing import Any

logger = logging.getLogger(__name__)

POLL_INTERVAL_SECONDS = 0.5
MAX_THUMBNAIL_BYTES = 8 * 1024 * 1024
TICKS_PER_MILLISECOND = 10_000
COMMAND_METHODS = {
    "play_pause": "try_toggle_play_pause_async",
    "next": "try_skip_next_async",
    "prev": "try_skip_previous_async",
}


def _empty_state() -> dict[str, Any]:
    return {
        "active": False,
        "title": "",
        "artist": "",
        "status": "stopped",
        "thumbnail": None,
        "app_id": None,
        "position_ms": 0,
        "duration_ms": 0,
        "can_seek": False,
        "last_updated_at": 0,
    }


def _time_span_ms(value: Any) -> int:
    total_seconds = getattr(value, "total_seconds", None)
    if not callable(total_seconds):
        return 0
    try:
        return max(0, int(total_seconds() * 1000))
    except (OverflowError, TypeError, ValueError):
        return 0


def _status_name(playback_status: Any) -> str:
    name = getattr(playback_status, "name", "")
    if name:
        normalized = name.lower()
        if normalized in {"playing", "paused", "stopped"}:
            return normalized
    try:
        numeric_status = int(playback_status)
    except (TypeError, ValueError):
        return "stopped"
    return {3: "stopped", 4: "playing", 5: "paused"}.get(
        numeric_status, "stopped"
    )


def _image_data_uri(image_bytes: bytes) -> str:
    if image_bytes.startswith(b"\x89PNG\r\n\x1a\n"):
        mime_type = "image/png"
    elif image_bytes.startswith(b"\xff\xd8\xff"):
        mime_type = "image/jpeg"
    elif image_bytes.startswith((b"GIF87a", b"GIF89a")):
        mime_type = "image/gif"
    elif image_bytes.startswith(b"RIFF") and image_bytes[8:12] == b"WEBP":
        mime_type = "image/webp"
    else:
        logger.warning("SMTC thumbnail uses an unrecognized image format.")
        return ""
    return f"data:{mime_type};base64,{base64.b64encode(image_bytes).decode('ascii')}"


class MediaController:
    """Reads the current Windows media session and exposes its playback controls."""

    def __init__(self, manager: Any | None = None) -> None:
        self._manager = manager
        self._session: Any | None = None
        self._state = _empty_state()
        self._thumbnail_key: tuple[str, str, str] | None = None
        self._thumbnail: str | None = None
        self._seek_disabled_track: tuple[str | None, str, str] | None = None
        self._timeline_error_reported = False
        self._changed = asyncio.Event()

    @property
    def state(self) -> dict[str, Any]:
        return self._state.copy()

    async def initialize(self) -> None:
        if self._manager is None:
            if sys.platform != "win32":
                logger.warning("Windows SMTC is unavailable on this platform.")
                return

            try:
                media_control = importlib.import_module(
                    "winsdk.windows.media.control"
                )
            except ImportError as error:
                raise RuntimeError(
                    "The winsdk dependency is unavailable. Install backend/requirements.txt "
                    "using Python 3.12."
                ) from error

            self._manager = (
                await media_control.GlobalSystemMediaTransportControlsSessionManager.request_async()
            )

        await self.refresh()
        self._changed.clear()

    async def refresh(self) -> dict[str, Any] | None:
        if self._manager is None:
            self._session = None
            next_state = _empty_state()
        else:
            session = self._manager.get_current_session()
            self._session = session
            if session is None:
                self._thumbnail_key = None
                self._thumbnail = None
                next_state = _empty_state()
            else:
                properties = await session.try_get_media_properties_async()
                title = str(getattr(properties, "title", "") or "")
                artist = str(getattr(properties, "artist", "") or "")
                app_id = str(getattr(session, "source_app_user_model_id", "") or "")
                thumbnail_key = (app_id, title, artist)

                if thumbnail_key != self._thumbnail_key:
                    self._thumbnail_key = thumbnail_key
                    self._thumbnail = await self._read_thumbnail(
                        getattr(properties, "thumbnail", None)
                    )

                playback_info = session.get_playback_info()
                position_ms, duration_ms = self._read_timeline(session)
                seek_track = (app_id or None, title, artist)
                playback_controls = getattr(playback_info, "controls", None)
                next_state = {
                    "active": True,
                    "title": title,
                    "artist": artist,
                    "status": _status_name(
                        getattr(playback_info, "playback_status", None)
                    ),
                    "thumbnail": self._thumbnail,
                    "app_id": app_id or None,
                    "position_ms": position_ms,
                    "duration_ms": duration_ms,
                    "can_seek": duration_ms > 0
                    and seek_track != self._seek_disabled_track
                    and bool(
                        getattr(
                            playback_controls,
                            "is_playback_position_enabled",
                            False,
                        )
                    )
                    and callable(
                        getattr(session, "try_change_playback_position_async", None)
                    ),
                }

        next_content = {
            key: value for key, value in next_state.items() if key != "last_updated_at"
        }
        current_content = {
            key: value for key, value in self._state.items() if key != "last_updated_at"
        }
        if next_content == current_content:
            return None

        next_state["last_updated_at"] = (
            time.time_ns() // 1_000_000 if next_state["active"] else 0
        )
        self._state = next_state
        self._changed.set()
        return self.state

    def _read_timeline(self, session: Any) -> tuple[int, int]:
        get_timeline = getattr(session, "get_timeline_properties", None)
        if not callable(get_timeline):
            return 0, 0

        try:
            timeline = get_timeline()
            position_ms = _time_span_ms(getattr(timeline, "position", None))
            start_ms = _time_span_ms(getattr(timeline, "start_time", None))
            end_ms = _time_span_ms(getattr(timeline, "end_time", None))
            self._timeline_error_reported = False
            duration_ms = max(0, end_ms - start_ms)
            if duration_ms:
                position_ms = min(max(0, position_ms - start_ms), duration_ms)
            return position_ms, duration_ms
        except Exception as error:
            if not self._timeline_error_reported:
                logger.warning(
                    "Unable to read the SMTC timeline; position is unavailable: %s",
                    error,
                )
                self._timeline_error_reported = True
            return 0, 0

    async def wait_for_change(self) -> dict[str, Any]:
        await self._changed.wait()
        self._changed.clear()
        return self.state

    async def execute(
        self, command: str, position_ms: int | float | None = None
    ) -> tuple[bool, str | None]:
        if command == "seek":
            return await self._seek(position_ms)

        method_name = COMMAND_METHODS.get(command)
        if method_name is None:
            return False, "Unknown media command."

        session = self._session
        if session is None and self._manager is not None:
            try:
                session = self._manager.get_current_session()
                self._session = session
            except Exception:
                logger.exception("Unable to find an active SMTC session.")
                return False, "Unable to access the media session."
        if session is None:
            return False, "No active media session."

        method = getattr(session, method_name, None)
        if method is None:
            return False, "This media session does not support the requested command."

        try:
            accepted = await method()
        except Exception:
            logger.exception("SMTC command %s failed.", command)
            return False, "The media session rejected the command."
        if accepted is False:
            return False, "The media session rejected the command."
        return True, None

    async def _seek(
        self, position_ms: int | float | None
    ) -> tuple[bool, str | None]:
        if (
            isinstance(position_ms, bool)
            or not isinstance(position_ms, (int, float))
            or isinstance(position_ms, float)
            and not math.isfinite(position_ms)
        ):
            return False, "A valid playback position is required."

        session = self._session
        if session is None and self._manager is not None:
            try:
                session = self._manager.get_current_session()
                self._session = session
            except Exception:
                logger.exception("Unable to find an active SMTC session.")
                return False, "Unable to access the media session."
        if session is None:
            return False, "No active media session."

        duration_ms = self._state.get("duration_ms", 0)
        if duration_ms <= 0 or not self._state.get("can_seek"):
            return False, "This media session does not expose a seekable timeline."

        method = getattr(session, "try_change_playback_position_async", None)
        if not callable(method):
            self._disable_seek()
            return False, "This media session does not support seeking."

        target_ms = max(0, min(int(position_ms), duration_ms))
        try:
            timeline = session.get_timeline_properties()
            start_ms = _time_span_ms(getattr(timeline, "start_time", None))
            requested_position_ticks = (
                start_ms + target_ms
            ) * TICKS_PER_MILLISECOND
            accepted = await method(requested_position_ticks)
        except Exception:
            logger.exception("SMTC seek failed.")
            self._disable_seek()
            return False, "The media session rejected the seek."
        if accepted is False:
            self._disable_seek()
            return False, "The media session rejected the seek."

        self._state["position_ms"] = target_ms
        self._state["last_updated_at"] = time.time_ns() // 1_000_000
        self._changed.set()
        return True, None

    def _disable_seek(self) -> None:
        self._seek_disabled_track = (
            self._state.get("app_id"),
            self._state.get("title", ""),
            self._state.get("artist", ""),
        )
        if self._state.get("can_seek"):
            self._state["can_seek"] = False
            self._changed.set()

    async def _read_thumbnail(self, thumbnail: Any | None) -> str | None:
        if thumbnail is None:
            return None

        stream = None
        reader = None
        try:
            from winsdk.windows.storage.streams import DataReader

            stream = await thumbnail.open_read_async()
            size = int(stream.size)
            if size <= 0 or size > MAX_THUMBNAIL_BYTES:
                logger.warning("Skipping SMTC thumbnail with unsupported size: %d bytes.", size)
                return None

            reader = DataReader(stream.get_input_stream_at(0))
            await reader.load_async(size)
            image_buffer = reader.read_buffer(size)
            image_bytes = bytes(image_buffer)
            data_uri = _image_data_uri(image_bytes)
            return data_uri or None
        except Exception:
            logger.exception("Unable to read the SMTC thumbnail.")
            return None
        finally:
            if reader is not None:
                reader.close()
            if stream is not None:
                stream.close()

    async def run(self) -> None:
        while True:
            await asyncio.sleep(POLL_INTERVAL_SECONDS)
            try:
                await self.refresh()
            except Exception:
                logger.exception("Unable to refresh the current SMTC session.")
