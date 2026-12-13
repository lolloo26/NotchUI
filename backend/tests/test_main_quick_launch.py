from __future__ import annotations

import unittest
from unittest.mock import MagicMock, patch

from starlette.websockets import WebSocketDisconnect

import main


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


class QuickLaunchWebSocketTests(unittest.IsolatedAsyncioTestCase):
    async def test_quick_launch_update_is_broadcast(self) -> None:
        controller = MagicMock()
        controller.state = []
        controller.update.return_value = [
            {"id": "link-1", "type": "link", "url": "https://example.com", "icon": ""}
        ]
        websocket = FakeWebSocket(
            [
                {
                    "type": "quick_launch_update",
                    "request_id": "quick-launch-1",
                    "items": [
                        {
                            "id": "link-1",
                            "type": "link",
                            "url": "example.com",
                            "icon": "",
                        }
                    ],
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
            patch.object(main, "shelf_controller", MagicMock(state=[])),
            patch.object(main, "quick_launch_controller", controller),
            patch.object(main, "clients", {websocket}),
        ):
            await main.websocket_endpoint(websocket)

        self.assertEqual(websocket.messages[-1]["type"], "quick_launch_changed")
        self.assertEqual(websocket.messages[-1]["request_id"], "quick-launch-1")
        controller.update.assert_called_once()

    async def test_quick_launch_open_reports_invalid_tiles(self) -> None:
        controller = MagicMock()
        controller.state = []
        controller.open.side_effect = ValueError("Il tasto selezionato non esiste.")
        websocket = FakeWebSocket(
            [{"type": "quick_launch_open", "request_id": "open-1", "id": "missing"}]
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
            patch.object(main, "shelf_controller", MagicMock(state=[])),
            patch.object(main, "quick_launch_controller", controller),
            patch.object(main, "clients", {websocket}),
        ):
            await main.websocket_endpoint(websocket)

        self.assertEqual(websocket.messages[-1]["type"], "quick_launch_action_result")
        self.assertFalse(websocket.messages[-1]["success"])
        self.assertEqual(websocket.messages[-1]["request_id"], "open-1")


if __name__ == "__main__":
    unittest.main()
