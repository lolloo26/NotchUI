from __future__ import annotations

import asyncio
import base64
import importlib
import logging
import sys
from typing import Any

logger = logging.getLogger(__name__)

POLL_INTERVAL_SECONDS = 0.5
MAX_THUMBNAIL_BYTES = 8 * 1024 * 1024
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
    }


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
                next_state = {
                    "active": True,
                    "title": title,
                    "artist": artist,
                    "status": _status_name(
                        getattr(playback_info, "playback_status", None)
                    ),
                    "thumbnail": self._thumbnail,
                    "app_id": app_id or None,
                }

        if next_state == self._state:
            return None

        self._state = next_state
        self._changed.set()
        return self.state

    async def wait_for_change(self) -> dict[str, Any]:
        await self._changed.wait()
        self._changed.clear()
        return self.state

    async def execute(self, command: str) -> tuple[bool, str | None]:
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
