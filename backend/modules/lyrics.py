from __future__ import annotations

import asyncio
import logging
import re
import unicodedata
from typing import Any

import httpx

logger = logging.getLogger(__name__)

LRCLIB_BASE_URL = "https://lrclib.net"
LRCLIB_USER_AGENT = "NotchUI/1.0 (https://github.com/lolloo26/NotchUI)"
REQUEST_GAP_SECONDS = 0.25
TIMESTAMP_PATTERN = re.compile(r"\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\]")


def empty_lyrics(track_name: str = "", artist_name: str = "") -> dict[str, Any]:
    return {
        "track_name": track_name,
        "artist_name": artist_name,
        "synced": False,
        "lines": [],
    }


def parse_synced_lyrics(value: str) -> list[dict[str, int | str]]:
    lines: list[dict[str, int | str]] = []
    for raw_line in value.splitlines():
        timestamps = list(TIMESTAMP_PATTERN.finditer(raw_line))
        if not timestamps:
            continue

        text = TIMESTAMP_PATTERN.sub("", raw_line).strip()
        if not text:
            continue

        for timestamp in timestamps:
            minutes = int(timestamp.group(1))
            seconds = int(timestamp.group(2))
            fraction = (timestamp.group(3) or "").ljust(3, "0")
            lines.append(
                {
                    "time_ms": (minutes * 60 + seconds) * 1_000
                    + int(fraction or "0"),
                    "text": text,
                }
            )

    return sorted(lines, key=lambda line: line["time_ms"])


def _normalize(value: str) -> str:
    normalized = unicodedata.normalize("NFKC", value).casefold()
    return " ".join(normalized.split())


def _copy_state(state: dict[str, Any]) -> dict[str, Any]:
    return {
        **state,
        "lines": [line.copy() for line in state["lines"]],
    }


class LyricsController:
    """Fetches and caches LRCLIB lyrics for the currently playing track."""

    def __init__(self, client: httpx.AsyncClient | None = None) -> None:
        self._owns_client = client is None
        self._client = client or httpx.AsyncClient(timeout=5.0)
        self._cache: dict[tuple[str, str], dict[str, Any]] = {}
        self._state = empty_lyrics()

    @property
    def state(self) -> dict[str, Any]:
        return _copy_state(self._state)

    def set_state(self, state: dict[str, Any]) -> None:
        self._state = _copy_state(state)

    async def close(self) -> None:
        if self._owns_client:
            await self._client.aclose()

    async def get_lyrics(
        self,
        track_name: str,
        artist_name: str,
        duration_ms: int | None = None,
    ) -> dict[str, Any]:
        track_name = track_name.strip()
        artist_name = artist_name.strip()
        key = (_normalize(artist_name), _normalize(track_name))
        if key in self._cache:
            return _copy_state(self._cache[key])

        if not track_name or not artist_name:
            return self._cache_result(key, empty_lyrics(track_name, artist_name))

        params: dict[str, str | int] = {
            "track_name": track_name,
            "artist_name": artist_name,
        }
        duration_seconds = round(duration_ms / 1_000) if duration_ms else 0
        if 1 <= duration_seconds <= 3_600:
            params["duration"] = duration_seconds

        record, status_code = await self._request_json("/api/get", params)
        if isinstance(record, dict):
            result = self._from_record(record, track_name, artist_name)
            if result["lines"]:
                return self._cache_result(key, result)
            if record.get("instrumental") is True:
                return self._cache_result(
                    key, empty_lyrics(track_name, artist_name)
                )

        if status_code is None or status_code in {429, 503} or status_code >= 500:
            return self._cache_result(
                key, empty_lyrics(track_name, artist_name)
            )

        await asyncio.sleep(REQUEST_GAP_SECONDS)
        search, _ = await self._request_json(
            "/api/search",
            {"track_name": track_name, "artist_name": artist_name},
        )
        if isinstance(search, list):
            normalized_track = _normalize(track_name)
            normalized_artist = _normalize(artist_name)
            for candidate in search:
                if not isinstance(candidate, dict):
                    continue
                candidate_track = str(
                    candidate.get("trackName") or candidate.get("name") or ""
                )
                candidate_artist = str(candidate.get("artistName") or "")
                if (
                    _normalize(candidate_track) == normalized_track
                    and _normalize(candidate_artist) == normalized_artist
                ):
                    result = self._from_record(
                        candidate, track_name, artist_name
                    )
                    if result["lines"]:
                        return self._cache_result(key, result)

        return self._cache_result(key, empty_lyrics(track_name, artist_name))

    async def _request_json(
        self, endpoint: str, params: dict[str, str | int]
    ) -> tuple[Any, int | None]:
        try:
            response = await self._client.get(
                f"{LRCLIB_BASE_URL}{endpoint}",
                params=params,
                headers={"User-Agent": LRCLIB_USER_AGENT},
            )
        except httpx.HTTPError as error:
            logger.warning("Unable to request LRCLIB lyrics: %s", error)
            return None, None

        if response.status_code != 200:
            if response.status_code not in {404, 429, 503}:
                logger.warning(
                    "LRCLIB returned HTTP %d for %s.",
                    response.status_code,
                    endpoint,
                )
            return None, response.status_code

        try:
            return response.json(), response.status_code
        except ValueError:
            logger.warning("LRCLIB returned invalid JSON for %s.", endpoint)
            return None, response.status_code

    def _from_record(
        self, record: dict[str, Any], track_name: str, artist_name: str
    ) -> dict[str, Any]:
        synced_lyrics = record.get("syncedLyrics")
        if isinstance(synced_lyrics, str):
            lines = parse_synced_lyrics(synced_lyrics)
            if lines:
                return {
                    "track_name": str(record.get("trackName") or track_name),
                    "artist_name": str(record.get("artistName") or artist_name),
                    "synced": True,
                    "lines": lines,
                }

        plain_lyrics = record.get("plainLyrics")
        if isinstance(plain_lyrics, str) and plain_lyrics.strip():
            lines = [
                {"time_ms": 0, "text": line.strip()}
                for line in plain_lyrics.splitlines()
                if line.strip()
            ]
            if lines:
                return {
                    "track_name": str(record.get("trackName") or track_name),
                    "artist_name": str(record.get("artistName") or artist_name),
                    "synced": False,
                    "lines": lines,
                }

        return empty_lyrics(track_name, artist_name)

    def _cache_result(
        self, key: tuple[str, str], state: dict[str, Any]
    ) -> dict[str, Any]:
        self._cache[key] = _copy_state(state)
        return _copy_state(state)
