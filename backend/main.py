from __future__ import annotations

import asyncio
import json
import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware

from modules.media import MediaController
from modules.stats import StatsCollector, run_stats_updates

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
logger = logging.getLogger(__name__)

ALLOWED_ORIGINS = [
    "http://localhost:4200",
    "http://127.0.0.1:4200",
    "http://tauri.localhost",
    "https://tauri.localhost",
    "tauri://localhost",
]
ALLOWED_COMMANDS = {"play_pause", "next", "prev"}

media = MediaController()
stats_collector = StatsCollector()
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


async def broadcast_media_update(state: dict[str, Any]) -> None:
    await broadcast_message({"type": "media_update", "data": state})


async def publish_media_changes() -> None:
    while True:
        state = await media.wait_for_change()
        await broadcast_media_update(state)


async def publish_system_stats(snapshot: dict[str, Any]) -> None:
    if clients:
        await broadcast_message({"type": "stats_update", "data": snapshot})


@asynccontextmanager
async def lifespan(_: FastAPI) -> AsyncIterator[None]:
    await media.initialize()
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
        media_task.cancel()
        publish_task.cancel()
        stats_task.cancel()
        await asyncio.gather(
            media_task, publish_task, stats_task, return_exceptions=True
        )
        stats_collector.close()


app = FastAPI(title="NotchUI Local Backend", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_credentials=False,
    allow_methods=["GET"],
    allow_headers=["*"],
)


@app.get("/health")
async def health() -> dict[str, str]:
    return {"status": "ok"}


@app.websocket("/ws")
async def websocket_endpoint(websocket: WebSocket) -> None:
    origin = websocket.headers.get("origin")
    if origin and origin not in ALLOWED_ORIGINS:
        await websocket.close(code=1008, reason="Origin not allowed.")
        return

    await websocket.accept()
    clients.add(websocket)
    await websocket.send_json({"type": "media_update", "data": media.state})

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

            command = message.get("command")
            if (
                message.get("type") == "command"
                and isinstance(command, str)
                and command in ALLOWED_COMMANDS
            ):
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
