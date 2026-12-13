from __future__ import annotations

import unittest
from unittest.mock import AsyncMock, MagicMock, patch

from starlette.websockets import WebSocketDisconnect

import main


class FakeWebSocket:
    headers = {}

    def __init__(self, incoming: list[dict] | None = None) -> None:
        self.messages: list[dict] = []
        self.incoming = incoming or []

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
            patch.object(main, "settings_controller", MagicMock(state={"schema": 8})),
            patch.object(main, "layout_controller", MagicMock(state=[])),
            patch.object(main, "shelf_controller", MagicMock(state=[])),
            patch.object(main, "quick_launch_controller", MagicMock(state=[])),
            patch.object(main, "clients", set()),
        ):
            await main.websocket_endpoint(websocket)

        self.assertEqual(
            [message["type"] for message in websocket.messages],
            [
                "media_update",
                "lyrics_update",
                "equalizer_state",
                "settings_state",
                "layout_state",
                "shelf_state",
                "quick_launch_state",
                "upload_session_state",
            ],
        )
        self.assertEqual(websocket.messages[1]["data"], current_lyrics)

    async def test_settings_patch_is_persisted_and_broadcast_as_canonical_state(self) -> None:
        import tempfile
        from pathlib import Path

        from modules.settings import SettingsController

        with tempfile.TemporaryDirectory() as temporary_directory:
            settings_controller = SettingsController(
                Path(temporary_directory) / "settings.json"
            )
            websocket = FakeWebSocket(
                [{"type": "settings_patch", "request_id": "test-1", "patch": {"theme": "black"}}]
            )
            with (
                patch.object(main, "media", MagicMock(state={"active": False})),
                patch.object(
                    main,
                    "lyrics",
                    MagicMock(state={"track_name": "", "artist_name": "", "synced": False, "lines": []}),
                ),
                patch.object(main, "equalizer", MagicMock(state={"preset": "Flat"})),
                patch.object(main, "settings_controller", settings_controller),
                patch.object(main, "layout_controller", MagicMock(state=[])),
                patch.object(main, "shelf_controller", MagicMock(state=[])),
                patch.object(main, "clients", {websocket}),
            ):
                await main.websocket_endpoint(websocket)

            changed = websocket.messages[-1]
            self.assertEqual(changed["type"], "settings_changed")
            self.assertEqual(changed["request_id"], "test-1")
            self.assertEqual(changed["data"]["theme"], "black")
            self.assertEqual(settings_controller.state["theme"], "black")

    async def test_layout_update_is_persisted_and_broadcast(self) -> None:
        import tempfile
        from pathlib import Path

        from modules.layout import LayoutController

        with tempfile.TemporaryDirectory() as temporary_directory:
            layout_controller = LayoutController(
                Path(temporary_directory) / "layout.json"
            )
            updated_layout = [
                {"instanceId": "media-copy", "widgetId": "media", "span": "3x1"}
            ]
            websocket = FakeWebSocket(
                [
                    {
                        "type": "layout_update",
                        "request_id": "layout-1",
                        "layout": updated_layout,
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
                patch.object(main, "layout_controller", layout_controller),
                patch.object(main, "shelf_controller", MagicMock(state=[])),
                patch.object(main, "clients", {websocket}),
            ):
                await main.websocket_endpoint(websocket)

            changed = websocket.messages[-1]
            self.assertEqual(changed["type"], "layout_changed")
            self.assertEqual(changed["request_id"], "layout-1")
            self.assertEqual(changed["data"], updated_layout)
            self.assertEqual(layout_controller.state, updated_layout)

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
