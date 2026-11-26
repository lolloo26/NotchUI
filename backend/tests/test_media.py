from __future__ import annotations

import asyncio
import unittest
from types import SimpleNamespace

from modules.media import MediaController, _image_data_uri, _status_name


class FakeSession:
    source_app_user_model_id = "TestPlayer.exe"

    def __init__(self) -> None:
        self.properties = SimpleNamespace(
            title="A song",
            artist="An artist",
            thumbnail=None,
        )
        self.playback_info = SimpleNamespace(playback_status=4)
        self.commands: list[str] = []

    async def try_get_media_properties_async(self) -> SimpleNamespace:
        return self.properties

    def get_playback_info(self) -> SimpleNamespace:
        return self.playback_info

    async def try_toggle_play_pause_async(self) -> bool:
        self.commands.append("play_pause")
        return True

    async def try_skip_next_async(self) -> bool:
        self.commands.append("next")
        return True

    async def try_skip_previous_async(self) -> bool:
        self.commands.append("prev")
        return True


class FakeManager:
    def __init__(self, session: FakeSession | None) -> None:
        self.session = session

    def get_current_session(self) -> FakeSession | None:
        return self.session


class MediaControllerTests(unittest.IsolatedAsyncioTestCase):
    async def test_empty_manager_reports_no_active_session(self) -> None:
        controller = MediaController(FakeManager(None))

        self.assertIsNone(await controller.refresh())
        self.assertFalse(controller.state["active"])
        self.assertEqual(controller.state["status"], "stopped")
        self.assertEqual(await controller.execute("play_pause"), (False, "No active media session."))

    async def test_refresh_only_returns_changed_media_state(self) -> None:
        session = FakeSession()
        controller = MediaController(FakeManager(session))

        state = await controller.refresh()

        self.assertIsNotNone(state)
        self.assertEqual(state["title"], "A song")
        self.assertEqual(state["artist"], "An artist")
        self.assertEqual(state["status"], "playing")
        self.assertEqual(state["app_id"], "TestPlayer.exe")
        self.assertIsNone(await controller.refresh())

        session.playback_info.playback_status = 5
        updated_state = await controller.refresh()
        self.assertEqual(updated_state["status"], "paused")

    async def test_media_commands_use_current_session(self) -> None:
        session = FakeSession()
        controller = MediaController(FakeManager(session))
        await controller.refresh()

        for command in ("play_pause", "next", "prev"):
            self.assertEqual(await controller.execute(command), (True, None))
        self.assertEqual(session.commands, ["play_pause", "next", "prev"])
        self.assertEqual(
            await controller.execute("unsupported"),
            (False, "Unknown media command."),
        )

    async def test_wait_for_change_wakes_when_session_changes(self) -> None:
        session = FakeSession()
        controller = MediaController(FakeManager(None))
        waiter = asyncio.create_task(controller.wait_for_change())

        controller._manager.session = session
        await controller.refresh()

        self.assertEqual((await waiter)["title"], "A song")

    def test_thumbnail_data_uri_uses_actual_image_format(self) -> None:
        uri = _image_data_uri(b"\x89PNG\r\n\x1a\nimage")

        self.assertTrue(uri.startswith("data:image/png;base64,"))

    def test_status_normalizes_unknown_values(self) -> None:
        self.assertEqual(_status_name(5), "paused")
        self.assertEqual(_status_name(999), "stopped")


if __name__ == "__main__":
    unittest.main()
