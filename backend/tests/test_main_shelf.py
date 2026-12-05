from __future__ import annotations

import tempfile
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

from starlette.websockets import WebSocketDisconnect

import main
from modules.shelf import DropShelfController


class FakeWebSocket:
    headers = {}

    def __init__(self, incoming: list[dict]) -> None:
        self.messages: list[dict] = []
        self.incoming = incoming

    async def accept(self) -> None:
        return None

    async def send_json(self, message: dict) -> None:
        self.messages.append(message)

    async def receive_json(self) -> dict:
        if self.incoming:
            return self.incoming.pop(0)
        raise WebSocketDisconnect(code=1000)

    def __hash__(self) -> int:
        return id(self)


class DropShelfWebSocketTests(unittest.IsolatedAsyncioTestCase):
    async def test_shelf_add_is_persisted_and_broadcast(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_directory:
            root = Path(temporary_directory)
            file_path = root / "notes.txt"
            file_path.write_text("saved", encoding="utf-8")
            shelf = DropShelfController(root / "shelf.json")
            websocket = FakeWebSocket(
                [
                    {
                        "type": "shelf_add",
                        "request_id": "shelf-1",
                        "paths": [str(file_path)],
                    }
                ]
            )
            with (
                patch.object(main, "media", MagicMock(state={"active": False})),
                patch.object(
                    main,
                    "lyrics",
                    MagicMock(state={"track_name": "", "artist_name": "", "synced": False, "lines": []}),
                ),
                patch.object(main, "equalizer", MagicMock(state={"preset": "Flat"})),
                patch.object(main, "settings_controller", MagicMock(state={"schema": 8})),
                patch.object(main, "layout_controller", MagicMock(state=[])),
                patch.object(main, "shelf_controller", shelf),
                patch.object(main, "clients", {websocket}),
            ):
                await main.websocket_endpoint(websocket)

            self.assertEqual(websocket.messages[-1]["type"], "shelf_changed")
            self.assertEqual(websocket.messages[-1]["request_id"], "shelf-1")
            self.assertEqual(websocket.messages[-1]["data"], shelf.state)
            self.assertTrue(DropShelfController(root / "shelf.json").state[0]["available"])

    async def test_shelf_get_returns_current_state_to_requesting_client(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_directory:
            shelf = DropShelfController(Path(temporary_directory) / "shelf.json")
            websocket = FakeWebSocket([{"type": "shelf_get"}])
            with (
                patch.object(main, "media", MagicMock(state={"active": False})),
                patch.object(
                    main,
                    "lyrics",
                    MagicMock(state={"track_name": "", "artist_name": "", "synced": False, "lines": []}),
                ),
                patch.object(main, "equalizer", MagicMock(state={"preset": "Flat"})),
                patch.object(main, "settings_controller", MagicMock(state={"schema": 8})),
                patch.object(main, "layout_controller", MagicMock(state=[])),
                patch.object(main, "shelf_controller", shelf),
                patch.object(main, "clients", {websocket}),
            ):
                await main.websocket_endpoint(websocket)

        self.assertEqual(websocket.messages[-1], {"type": "shelf_state", "data": []})


if __name__ == "__main__":
    unittest.main()
