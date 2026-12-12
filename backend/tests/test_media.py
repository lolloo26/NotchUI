from __future__ import annotations

import asyncio
import unittest
from datetime import timedelta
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
        self.playback_info = SimpleNamespace(
            playback_status=4,
            controls=SimpleNamespace(is_playback_position_enabled=True),
        )
        self.timeline_properties = SimpleNamespace(
            position=timedelta(seconds=84),
            start_time=timedelta(0),
            end_time=timedelta(seconds=190),
        )
        self.commands: list[str] = []
        self.seek_positions: list[int] = []
        self.seek_accepted = True

    async def try_get_media_properties_async(self) -> SimpleNamespace:
        return self.properties

    def get_playback_info(self) -> SimpleNamespace:
        return self.playback_info

    def get_timeline_properties(self) -> SimpleNamespace:
        return self.timeline_properties

    async def try_toggle_play_pause_async(self) -> bool:
        self.commands.append("play_pause")
        return True

    async def try_skip_next_async(self) -> bool:
        self.commands.append("next")
        return True

    async def try_skip_previous_async(self) -> bool:
        self.commands.append("prev")
        return True

    async def try_change_playback_position_async(self, position_ticks: int) -> bool:
        self.seek_positions.append(position_ticks)
        return self.seek_accepted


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
        self.assertEqual(state["position_ms"], 84_000)
        self.assertEqual(state["duration_ms"], 190_000)
        self.assertTrue(state["can_seek"])
        self.assertGreater(state["last_updated_at"], 0)
        self.assertIsNone(await controller.refresh())

        session.playback_info.playback_status = 5
        updated_state = await controller.refresh()
        self.assertEqual(updated_state["status"], "paused")
        self.assertIsNotNone(updated_state["last_updated_at"])

    async def test_missing_timeline_properties_falls_back_to_zero(self) -> None:
        session = FakeSession()
        session.get_timeline_properties = None
        controller = MediaController(FakeManager(session))

        state = await controller.refresh()

        self.assertEqual(state["position_ms"], 0)
        self.assertEqual(state["duration_ms"], 0)
        self.assertGreater(state["last_updated_at"], 0)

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

    async def test_seek_clamps_position_and_updates_media_state(self) -> None:
        session = FakeSession()
        session.timeline_properties.start_time = timedelta(seconds=30)
        session.timeline_properties.position = timedelta(seconds=114)
        session.timeline_properties.end_time = timedelta(seconds=220)
        controller = MediaController(FakeManager(session))
        state = await controller.refresh()

        self.assertEqual(state["position_ms"], 84_000)
        self.assertEqual(state["duration_ms"], 190_000)
        self.assertEqual(await controller.execute("seek", position_ms=250_000), (True, None))
        self.assertEqual(session.seek_positions, [2_200_000_000])
        self.assertEqual(controller.state["position_ms"], 190_000)

    async def test_seek_is_disabled_when_session_does_not_support_it(self) -> None:
        session = FakeSession()
        session.playback_info.controls.is_playback_position_enabled = False
        controller = MediaController(FakeManager(session))
        await controller.refresh()

        self.assertFalse(controller.state["can_seek"])
        self.assertEqual(
            await controller.execute("seek", position_ms=1_000),
            (False, "This media session does not expose a seekable timeline."),
        )

    async def test_rejected_seek_remains_disabled_for_current_track(self) -> None:
        session = FakeSession()
        session.seek_accepted = False
        controller = MediaController(FakeManager(session))
        await controller.refresh()

        self.assertEqual(
            await controller.execute("seek", position_ms=1_000),
            (False, "The media session rejected the seek."),
        )
        self.assertFalse(controller.state["can_seek"])
        await controller.refresh()
        self.assertFalse(controller.state["can_seek"])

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
