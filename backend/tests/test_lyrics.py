from __future__ import annotations

import unittest
from unittest.mock import AsyncMock, patch

import httpx

from modules.lyrics import (
    LyricsController,
    LRCLIB_USER_AGENT,
    clean_query,
    parse_synced_lyrics,
)


class LyricsControllerTests(unittest.IsolatedAsyncioTestCase):
    async def make_controller(self, handler):
        client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
        self.addAsyncCleanup(client.aclose)
        return LyricsController(client)

    def test_parses_and_sorts_lrc_timestamps(self) -> None:
        lines = parse_synced_lyrics(
            "[00:02.5]second\n[00:01.25][00:03.125]first"
        )

        self.assertEqual(
            lines,
            [
                {"time_ms": 1_250, "text": "first"},
                {"time_ms": 2_500, "text": "second"},
                {"time_ms": 3_125, "text": "first"},
            ],
        )

    def test_clean_query_removes_platform_tags_and_recovers_artist(self) -> None:
        self.assertEqual(
            clean_query(
                "Artist Name - Track (Official Video) [HD] "
                "(Remastered 2021) (feat. Guest)",
                "YouTube - Topic",
            ),
            ("Track", "Artist Name"),
        )
        self.assertEqual(
            clean_query("Track ft. Guest", "Artist - Topic"),
            ("Track", "Artist"),
        )

    async def test_syncedlyrics_searches_first_and_caches_clean_query(self) -> None:
        controller = await self.make_controller(
            lambda request: httpx.Response(404, json={})
        )
        lyrics = "[00:01.20]First line"

        with patch(
            "modules.lyrics.syncedlyrics.search", return_value=lyrics
        ) as search:
            result = await controller.get_lyrics(
                "Track (Official Audio)", "Artist - Topic"
            )
            cached = await controller.get_lyrics("Track", "Artist")

        self.assertEqual(result["lines"], [{"time_ms": 1_200, "text": "First line"}])
        self.assertTrue(result["synced"])
        self.assertEqual(cached, result)
        search.assert_called_once_with("Track Artist", synced_only=True)

    async def test_unsynced_provider_fallback_returns_plain_lines(self) -> None:
        controller = await self.make_controller(
            lambda request: httpx.Response(404, json={})
        )
        with (
            patch(
                "modules.lyrics.syncedlyrics.search",
                side_effect=[None, "First line\nSecond line"],
            ) as search,
            patch("modules.lyrics.asyncio.sleep", new_callable=AsyncMock),
        ):
            result = await controller.get_lyrics("Song", "Artist")

        self.assertFalse(result["synced"])
        self.assertEqual(
            result["lines"],
            [
                {"time_ms": 0, "text": "First line"},
                {"time_ms": 0, "text": "Second line"},
            ],
        )
        self.assertEqual(
            [call.kwargs["synced_only"] for call in search.call_args_list],
            [True, False],
        )

    async def test_lrclib_search_uses_clean_query_and_returns_plain_lyrics(self) -> None:
        requests: list[httpx.Request] = []

        def handler(request: httpx.Request) -> httpx.Response:
            requests.append(request)
            return httpx.Response(
                200,
                json=[
                    {
                        "trackName": "Song",
                        "artistName": "Artist",
                        "plainLyrics": "First line\nSecond line",
                    }
                ],
            )

        controller = await self.make_controller(handler)
        with (
            patch("modules.lyrics.syncedlyrics.search", return_value=None),
            patch("modules.lyrics.asyncio.sleep", new_callable=AsyncMock),
        ):
            result = await controller.get_lyrics(
                "Song (Official Video)", "Artist - Topic"
            )

        self.assertFalse(result["synced"])
        self.assertEqual(
            result["lines"],
            [
                {"time_ms": 0, "text": "First line"},
                {"time_ms": 0, "text": "Second line"},
            ],
        )
        self.assertEqual(len(requests), 1)
        self.assertEqual(requests[0].url.path, "/api/search")
        self.assertEqual(requests[0].url.params["q"], "Song Artist")
        self.assertEqual(requests[0].headers["user-agent"], LRCLIB_USER_AGENT)

    async def test_provider_failure_falls_back_to_lrclib_and_caches_miss(self) -> None:
        requests: list[httpx.Request] = []

        def handler(request: httpx.Request) -> httpx.Response:
            requests.append(request)
            return httpx.Response(404, json={})

        controller = await self.make_controller(handler)
        with (
            patch(
                "modules.lyrics.syncedlyrics.search",
                side_effect=RuntimeError("provider unavailable"),
            ) as search,
            patch("modules.lyrics.asyncio.sleep", new_callable=AsyncMock),
        ):
            result = await controller.get_lyrics("Song", "Artist")
            cached = await controller.get_lyrics("Song", "Artist")

        self.assertEqual(result["lines"], [])
        self.assertEqual(cached["lines"], [])
        self.assertEqual(search.call_count, 2)
        self.assertEqual(len(requests), 1)


if __name__ == "__main__":
    unittest.main()
