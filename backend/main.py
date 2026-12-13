from __future__ import annotations

import asyncio
import json
import logging
import math
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any

from fastapi import FastAPI, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from pydantic import ValidationError

from modules.bass import BassSubscriptionManager
from modules.equalizer import EqualizerController
from modules.layout import LayoutController
from modules.lyrics import LyricsController, empty_lyrics
from modules.media import MediaController
from modules.quick_launch import QuickLaunchController
from modules.shelf import DropShelfController
from modules.settings import SettingsController
from modules.stats import StatsCollector, run_stats_updates
from modules.upload import PhoneUploadController, PhoneUploadError

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
logger = logging.getLogger(__name__)

ALLOWED_ORIGINS = [
    "http://localhost:4200",
    "http://127.0.0.1:4200",
    "http://tauri.localhost",
    "https://tauri.localhost",
    "tauri://localhost",
]
ALLOWED_COMMANDS = {"play_pause", "next", "prev", "seek"}
EQUALIZER_COMMANDS = {"eq_set_preset", "eq_set_bands"}

media = MediaController()
equalizer = EqualizerController()
lyrics = LyricsController()
stats_collector = StatsCollector()
settings_controller = SettingsController()
layout_controller = LayoutController()
shelf_controller = DropShelfController()
quick_launch_controller = QuickLaunchController()
bass_visualizer = BassSubscriptionManager()
clients: set[WebSocket] = set()


async def broadcast_message(message: dict[str, Any]) -> None:
    disconnected: list[WebSocket] = []
    for client in tuple(clients):
        try:
            await client.send_json(message)
        except Exception:
            logger.exception("Unable to send media update to a WebSocket client.")
            disconnected.append(client)
    for client in disconnected:
        clients.discard(client)


upload_controller = PhoneUploadController(shelf_controller, broadcast_message)


async def broadcast_media_update(state: dict[str, Any]) -> None:
    await broadcast_message({"type": "media_update", "data": state})


async def publish_media_changes() -> None:
    current_state = media.state
    current_track = _lyrics_track_key(current_state)
    lyrics_task: asyncio.Task[None] | None = None

    if current_track is None:
        lyrics.set_state(empty_lyrics())
    else:
        lyrics.set_state(
            empty_lyrics(current_track[1], current_track[0])
        )
        lyrics_task = asyncio.create_task(
            _load_lyrics(current_track, current_state["duration_ms"]),
            name="initial-track-lyrics",
        )

    try:
        while True:
            state = await media.wait_for_change()
            await broadcast_media_update(state)

            next_track = _lyrics_track_key(state)
            if next_track == current_track:
                continue

            current_track = next_track
            if lyrics_task is not None:
                lyrics_task.cancel()
                await asyncio.gather(lyrics_task, return_exceptions=True)

            if current_track is None:
                next_lyrics = empty_lyrics()
                lyrics.set_state(next_lyrics)
                await broadcast_message(
                    {"type": "lyrics_update", "data": next_lyrics}
                )
                lyrics_task = None
                continue

            next_lyrics = empty_lyrics(current_track[1], current_track[0])
            lyrics.set_state(next_lyrics)
            await broadcast_message(
                {"type": "lyrics_update", "data": next_lyrics}
            )
            lyrics_task = asyncio.create_task(
                _load_lyrics(current_track, state["duration_ms"]),
                name="track-lyrics",
            )
    finally:
        if lyrics_task is not None:
            lyrics_task.cancel()
            await asyncio.gather(lyrics_task, return_exceptions=True)


def _lyrics_track_key(state: dict[str, Any]) -> tuple[str, str] | None:
    title = str(state.get("title") or "").strip()
    artist = str(state.get("artist") or "").strip()
    if not state.get("active") or not title:
        return None
    return artist, title


async def _load_lyrics(
    track: tuple[str, str], duration_ms: int | None
) -> None:
    artist, title = track
    try:
        result = await lyrics.get_lyrics(title, artist, duration_ms)
    except asyncio.CancelledError:
        raise
    except Exception:
        logger.exception("Unable to load lyrics for the current track.")
        result = empty_lyrics(title, artist)

    if _lyrics_track_key(media.state) != track:
        return

    lyrics.set_state(result)
    await broadcast_message({"type": "lyrics_update", "data": result})


async def publish_system_stats(snapshot: dict[str, Any]) -> None:
    if clients:
        await broadcast_message({"type": "stats_update", "data": snapshot})


@asynccontextmanager
async def lifespan(_: FastAPI) -> AsyncIterator[None]:
    await media.initialize()
    equalizer.initialize()
    stats_collector.initialize()
    media_task = asyncio.create_task(media.run(), name="smtc-poll")
    publish_task = asyncio.create_task(
        publish_media_changes(), name="media-websocket-broadcast"
    )
    stats_task = asyncio.create_task(
        run_stats_updates(stats_collector, publish_system_stats),
        name="system-stats-poll",
    )
    try:
        yield
    finally:
        await upload_controller.close_session(broadcast=False)
        media_task.cancel()
        publish_task.cancel()
        stats_task.cancel()
        await asyncio.gather(
            media_task, publish_task, stats_task, return_exceptions=True
        )
        stats_collector.close()
        await lyrics.close()
        await bass_visualizer.unsubscribe_all()


app = FastAPI(title="NotchUI Local Backend", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_credentials=False,
    allow_methods=["GET", "POST", "DELETE"],
    allow_headers=["*"],
)


@app.get("/health")
async def health() -> dict[str, str]:
    return {"status": "ok"}


@app.post("/upload/session")
async def start_upload_session() -> dict[str, Any]:
    try:
        return await upload_controller.start_session()
    except PhoneUploadError as error:
        raise HTTPException(status_code=503, detail=str(error)) from error


@app.get("/upload/session")
async def read_upload_session() -> dict[str, Any]:
    return await upload_controller.read_session(notify=True)


@app.delete("/upload/session")
async def close_upload_session() -> dict[str, Any]:
    return await upload_controller.close_session()


@app.websocket("/ws")
async def websocket_endpoint(websocket: WebSocket) -> None:
    origin = websocket.headers.get("origin")
    if origin and origin not in ALLOWED_ORIGINS:
        await websocket.close(code=1008, reason="Origin not allowed.")
        return

    await websocket.accept()
    clients.add(websocket)
    await websocket.send_json({"type": "media_update", "data": media.state})
    await websocket.send_json({"type": "lyrics_update", "data": lyrics.state})
    await websocket.send_json({"type": "equalizer_state", "data": equalizer.state})
    await websocket.send_json(
        {"type": "settings_state", "data": settings_controller.state}
    )
    await websocket.send_json({"type": "layout_state", "data": layout_controller.state})
    await websocket.send_json({"type": "shelf_state", "data": shelf_controller.state})
    await websocket.send_json(
        {"type": "quick_launch_state", "data": quick_launch_controller.state}
    )
    await websocket.send_json(
        {"type": "upload_session_state", "data": await upload_controller.read_session()}
    )

    try:
        while True:
            try:
                message = await websocket.receive_json()
            except json.JSONDecodeError:
                await websocket.send_json(
                    {"type": "error", "message": "Expected a JSON command."}
                )
                continue

            if not isinstance(message, dict):
                await websocket.send_json(
                    {"type": "error", "message": "Expected a JSON object."}
                )
                continue

            message_type = message.get("type")
            if message_type == "bass_subscribe":
                active = message.get("active")
                if not isinstance(active, bool):
                    await websocket.send_json(
                        {"type": "error", "message": "Bass subscription state must be a boolean."}
                    )
                else:
                    bass_visualizer.subscribe(websocket, active)
                continue

            if message_type == "shelf_get":
                await websocket.send_json(
                    {"type": "shelf_state", "data": shelf_controller.state}
                )
                continue

            if message_type in {"shelf_add", "shelf_remove", "shelf_clear"}:
                request_id = message.get("request_id")
                if not isinstance(request_id, str):
                    request_id = None
                try:
                    rejected = 0
                    if message_type == "shelf_add":
                        state, rejected = shelf_controller.add(message.get("paths"))
                    elif message_type == "shelf_remove":
                        state = shelf_controller.remove(message.get("id"))
                    else:
                        state = shelf_controller.clear()
                except ValueError as error:
                    await websocket.send_json(
                        {
                            "type": "shelf_error",
                            "request_id": request_id,
                            "message": str(error),
                            "data": shelf_controller.state,
                        }
                    )
                except OSError:
                    logger.exception("Unable to persist the file shelf.")
                    await websocket.send_json(
                        {
                            "type": "shelf_error",
                            "request_id": request_id,
                            "message": "Unable to save the file shelf locally.",
                            "data": shelf_controller.state,
                        }
                    )
                else:
                    update: dict[str, Any] = {
                        "type": "shelf_changed",
                        "request_id": request_id,
                        "data": state,
                    }
                    if rejected:
                        update["message"] = (
                            f"{rejected} file non validi o non disponibili non sono stati aggiunti."
                        )
                    await broadcast_message(update)
                continue

            if message_type == "quick_launch_apps_get":
                try:
                    applications = quick_launch_controller.applications()
                except OSError:
                    logger.exception("Unable to list installed applications.")
                    await websocket.send_json(
                        {
                            "type": "quick_launch_apps_error",
                            "message": "Impossibile leggere l'elenco delle applicazioni.",
                        }
                    )
                else:
                    await websocket.send_json(
                        {"type": "quick_launch_apps", "data": applications}
                    )
                continue

            if message_type == "quick_launch_open":
                request_id = message.get("request_id")
                if not isinstance(request_id, str):
                    request_id = None
                try:
                    quick_launch_controller.open(message.get("id"))
                except (OSError, ValueError) as error:
                    await websocket.send_json(
                        {
                            "type": "quick_launch_action_result",
                            "request_id": request_id,
                            "success": False,
                            "message": str(error),
                        }
                    )
                else:
                    await websocket.send_json(
                        {
                            "type": "quick_launch_action_result",
                            "request_id": request_id,
                            "success": True,
                        }
                    )
                continue

            if message_type == "quick_launch_update":
                request_id = message.get("request_id")
                if not isinstance(request_id, str):
                    request_id = None
                try:
                    state = quick_launch_controller.update(message.get("items"))
                except ValueError as error:
                    await websocket.send_json(
                        {
                            "type": "quick_launch_error",
                            "request_id": request_id,
                            "message": str(error),
                            "data": quick_launch_controller.state,
                        }
                    )
                except OSError:
                    logger.exception("Unable to persist quick-launch settings.")
                    await websocket.send_json(
                        {
                            "type": "quick_launch_error",
                            "request_id": request_id,
                            "message": "Impossibile salvare i tasti localmente.",
                            "data": quick_launch_controller.state,
                        }
                    )
                else:
                    await broadcast_message(
                        {
                            "type": "quick_launch_changed",
                            "request_id": request_id,
                            "data": state,
                        }
                    )
                continue

            if message_type == "layout_update":
                request_id = message.get("request_id")
                if not isinstance(request_id, str):
                    request_id = None
                try:
                    state = layout_controller.update(message.get("layout"))
                except ValueError as error:
                    await websocket.send_json(
                        {
                            "type": "layout_error",
                            "request_id": request_id,
                            "message": str(error),
                            "data": layout_controller.state,
                        }
                    )
                except OSError:
                    logger.exception("Unable to persist widget layout.")
                    await websocket.send_json(
                        {
                            "type": "layout_error",
                            "request_id": request_id,
                            "message": "Unable to save widget layout locally.",
                            "data": layout_controller.state,
                        }
                    )
                else:
                    await broadcast_message(
                        {
                            "type": "layout_changed",
                            "request_id": request_id,
                            "data": state,
                        }
                    )
                continue

            if message_type == "settings_patch":
                request_id = message.get("request_id")
                if not isinstance(request_id, str):
                    request_id = None
                try:
                    state = settings_controller.update(message.get("patch"))
                except ValidationError as error:
                    details = "; ".join(
                        f"{'.'.join(str(part) for part in item['loc'])}: {item['msg']}"
                        for item in error.errors(include_input=False)
                    )
                    await websocket.send_json(
                        {
                            "type": "settings_error",
                            "request_id": request_id,
                            "message": details or "Settings patch failed validation.",
                            "data": settings_controller.state,
                        }
                    )
                except ValueError as error:
                    await websocket.send_json(
                        {
                            "type": "settings_error",
                            "request_id": request_id,
                            "message": str(error),
                            "data": settings_controller.state,
                        }
                    )
                except OSError:
                    logger.exception("Unable to persist settings.")
                    await websocket.send_json(
                        {
                            "type": "settings_error",
                            "request_id": request_id,
                            "message": "Unable to save settings locally.",
                            "data": settings_controller.state,
                        }
                    )
                else:
                    await broadcast_message(
                        {
                            "type": "settings_changed",
                            "request_id": request_id,
                            "data": state,
                        }
                    )
                continue

            if isinstance(message_type, str) and message_type in EQUALIZER_COMMANDS:
                try:
                    if message_type == "eq_set_preset":
                        state = equalizer.set_preset(message.get("preset"))
                    else:
                        state = equalizer.set_bands(message.get("bands_db"))
                except ValueError as error:
                    await websocket.send_json(
                        {
                            "type": "error",
                            "command": message_type,
                            "message": str(error),
                        }
                    )
                except OSError:
                    logger.exception("Unable to save equalizer settings.")
                    await websocket.send_json(
                        {
                            "type": "error",
                            "command": message_type,
                            "message": "Unable to save equalizer settings locally.",
                        }
                    )
                else:
                    await broadcast_message(
                        {"type": "equalizer_state", "data": state}
                    )
                continue

            command = message.get("command")
            if (
                message.get("type") == "command"
                and isinstance(command, str)
                and command in ALLOWED_COMMANDS
            ):
                if command == "seek":
                    position_ms = message.get("position_ms")
                    if (
                        isinstance(position_ms, bool)
                        or not isinstance(position_ms, (int, float))
                        or isinstance(position_ms, float)
                        and not math.isfinite(position_ms)
                    ):
                        success, error = False, "A valid playback position is required."
                    else:
                        success, error = await media.execute(
                            command, position_ms=position_ms
                        )
                else:
                    success, error = await media.execute(command)
                result: dict[str, Any] = {
                    "type": "command_result",
                    "command": command,
                    "success": success,
                }
                if error:
                    result["error"] = error
                await websocket.send_json(result)
            else:
                await websocket.send_json(
                    {"type": "error", "message": "Unsupported media command."}
                )
    except WebSocketDisconnect:
        pass
    except Exception:
        logger.exception("WebSocket connection failed.")
        try:
            await websocket.close(code=1011, reason="Internal backend error.")
        except Exception:
            logger.exception("Unable to close the failed WebSocket connection.")
    finally:
        clients.discard(websocket)
        await bass_visualizer.unsubscribe(websocket)


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="127.0.0.1", port=8765, log_config=None)
