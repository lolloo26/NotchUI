from __future__ import annotations

import unittest
from unittest.mock import AsyncMock, MagicMock, patch

from starlette.websockets import WebSocketDisconnect

import main


class FakeWebSocket:
    headers = {}

    def __init__(self) -> None:
        self.messages: list[dict] = []

    async def accept(self) -> None:
        return None

    async def send_json(self, message: dict) -> None:
        self.messages.append(message)

    async def receive_json(self) -> dict:
        raise WebSocketDisconnect(code=1000)

    def __hash__(self) -> int:
        return id(self)


class LyricsWebSocketTests(unittest.IsolatedAsyncioTestCase):
    async def asyncTearDown(self) -> None:
        await main.lyrics.close()

    async def test_new_websocket_receives_current_lyrics_state(self) -> None:
        websocket = FakeWebSocket()
        current_lyrics = {
            "track_name": "Song",
            "artist_name": "Artist",
            "synced": True,
            "lines": [{"time_ms": 1_000, "text": "Test line"}],
        }

        with (
            patch.object(main, "media", MagicMock(state={"active": False})),
            patch.object(main, "lyrics", MagicMock(state=current_lyrics)),
            patch.object(main, "equalizer", MagicMock(state={"preset": "Flat"})),
            patch.object(main, "clients", set()),
        ):
            await main.websocket_endpoint(websocket)

        self.assertEqual(
            [message["type"] for message in websocket.messages],
            ["media_update", "lyrics_update", "equalizer_state"],
        )
        self.assertEqual(websocket.messages[1]["data"], current_lyrics)

    async def test_loaded_lyrics_are_broadcast_only_for_current_track(self) -> None:
        state = {
            "active": True,
            "title": "Song",
            "artist": "Artist",
        }
        result = {
            "track_name": "Song",
            "artist_name": "Artist",
            "synced": True,
            "lines": [{"time_ms": 1_000, "text": "Test line"}],
        }
        fake_lyrics = MagicMock()
        fake_lyrics.get_lyrics = AsyncMock(return_value=result)
        fake_media = MagicMock(state=state)
        broadcast = AsyncMock()

        with (
            patch.object(main, "media", fake_media),
            patch.object(main, "lyrics", fake_lyrics),
            patch.object(main, "broadcast_message", broadcast),
        ):
            await main._load_lyrics(("Artist", "Song"), 180_000)

        fake_lyrics.set_state.assert_called_once_with(result)
        broadcast.assert_awaited_once_with(
            {"type": "lyrics_update", "data": result}
        )

        fake_media.state = {**state, "title": "Another song"}
        fake_lyrics.set_state.reset_mock()
        broadcast.reset_mock()
        with (
            patch.object(main, "media", fake_media),
            patch.object(main, "lyrics", fake_lyrics),
            patch.object(main, "broadcast_message", broadcast),
        ):
            await main._load_lyrics(("Artist", "Song"), 180_000)

        fake_lyrics.set_state.assert_not_called()
        broadcast.assert_not_awaited()


if __name__ == "__main__":
    unittest.main()
