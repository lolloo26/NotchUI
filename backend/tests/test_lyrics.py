from __future__ import annotations

import unittest

import httpx

from modules.lyrics import LyricsController, LRCLIB_USER_AGENT, parse_synced_lyrics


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

    async def test_get_parses_synced_lyrics_and_caches_result(self) -> None:
        requests: list[httpx.Request] = []

        def handler(request: httpx.Request) -> httpx.Response:
            requests.append(request)
            return httpx.Response(
                200,
                json={
                    "trackName": "Song",
                    "artistName": "Artist",
                    "syncedLyrics": "[00:01.20]First line",
                    "plainLyrics": "First line",
                },
            )

        controller = await self.make_controller(handler)
        result = await controller.get_lyrics("Song", "Artist", 185_000)
        result["lines"][0]["text"] = "mutated"
        cached = await controller.get_lyrics(" song ", " artist ", 185_000)

        self.assertEqual(cached["lines"], [{"time_ms": 1_200, "text": "First line"}])
        self.assertTrue(cached["synced"])
        self.assertEqual(len(requests), 1)
        self.assertEqual(requests[0].url.params["duration"], "185")
        self.assertEqual(requests[0].headers["user-agent"], LRCLIB_USER_AGENT)

    async def test_search_fallback_returns_plain_lyrics(self) -> None:
        endpoints: list[str] = []

        def handler(request: httpx.Request) -> httpx.Response:
            endpoints.append(request.url.path)
            if request.url.path.endswith("/api/get"):
                return httpx.Response(404, json={"message": "not found"})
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
        result = await controller.get_lyrics("Song", "Artist")

        self.assertEqual(endpoints, ["/api/get", "/api/search"])
        self.assertFalse(result["synced"])
        self.assertEqual(
            result["lines"],
            [
                {"time_ms": 0, "text": "First line"},
                {"time_ms": 0, "text": "Second line"},
            ],
        )

    async def test_not_found_is_cached_and_rate_limit_skips_search(self) -> None:
        requests: list[str] = []

        def not_found(request: httpx.Request) -> httpx.Response:
            requests.append(request.url.path)
            return httpx.Response(404, json={})

        controller = await self.make_controller(not_found)
        self.assertEqual((await controller.get_lyrics("Song", "Artist"))["lines"], [])
        self.assertEqual((await controller.get_lyrics("Song", "Artist"))["lines"], [])
        self.assertEqual(requests, ["/api/get", "/api/search"])

        rate_limited: list[str] = []

        def too_many_requests(request: httpx.Request) -> httpx.Response:
            rate_limited.append(request.url.path)
            return httpx.Response(429, json={})

        limited_controller = await self.make_controller(too_many_requests)
        self.assertEqual(
            (await limited_controller.get_lyrics("Other song", "Artist"))["lines"],
            [],
        )
        self.assertEqual(rate_limited, ["/api/get"])


if __name__ == "__main__":
    unittest.main()
