from __future__ import annotations

import unittest
from unittest.mock import AsyncMock, MagicMock, patch

from starlette.websockets import WebSocketDisconnect

import main


class FakeWebSocket:
    headers = {}

    def __init__(self, incoming: list[dict]) -> None:
        self.incoming = incoming
        self.messages: list[dict] = []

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


class MediaWebSocketTests(unittest.IsolatedAsyncioTestCase):
    async def test_seek_command_validates_position_and_calls_media_controller(self) -> None:
        websocket = FakeWebSocket(
            [
                {"type": "command", "command": "seek", "position_ms": 12_345},
                {"type": "command", "command": "seek", "position_ms": True},
            ]
        )
        fake_media = MagicMock(state={"active": True})
        fake_media.execute = AsyncMock(return_value=(True, None))
        fake_lyrics = MagicMock(state={})
        fake_equalizer = MagicMock(state={})
        fake_settings = MagicMock(state={})
        fake_layout = MagicMock(state=[])
        fake_shelf = MagicMock(state=[])
        fake_upload = MagicMock(read_session=AsyncMock(return_value={}))
        fake_bass = MagicMock(unsubscribe=AsyncMock())

        with (
            patch.object(main, "media", fake_media),
            patch.object(main, "lyrics", fake_lyrics),
            patch.object(main, "equalizer", fake_equalizer),
            patch.object(main, "settings_controller", fake_settings),
            patch.object(main, "layout_controller", fake_layout),
            patch.object(main, "shelf_controller", fake_shelf),
            patch.object(main, "upload_controller", fake_upload),
            patch.object(main, "bass_visualizer", fake_bass),
            patch.object(main, "clients", {websocket}),
        ):
            await main.websocket_endpoint(websocket)

        fake_media.execute.assert_awaited_once_with("seek", position_ms=12_345)
        results = [message for message in websocket.messages if message["type"] == "command_result"]
        self.assertEqual(
            results,
            [
                {"type": "command_result", "command": "seek", "success": True},
                {
                    "type": "command_result",
                    "command": "seek",
                    "success": False,
                    "error": "A valid playback position is required.",
                },
            ],
        )


if __name__ == "__main__":
    unittest.main()
