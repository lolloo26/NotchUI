from __future__ import annotations

import base64
import struct
import tempfile
import unittest
import zlib
from pathlib import Path
from unittest.mock import patch

from modules import quick_launch
from modules.quick_launch import QuickLaunchController, normalize_http_url


def _png_data_url() -> str:
    def chunk(name: bytes, data: bytes) -> bytes:
        body = name + data
        return struct.pack(">I", len(data)) + body + struct.pack(">I", zlib.crc32(body))

    image = (
        quick_launch.PNG_SIGNATURE
        + chunk(b"IHDR", struct.pack(">IIBBBBB", 1, 1, 8, 6, 0, 0, 0))
        + chunk(b"IDAT", zlib.compress(b"\x00\xff\x00\x00\xff"))
        + chunk(b"IEND", b"")
    )
    return "data:image/png;base64," + base64.b64encode(image).decode("ascii")


class QuickLaunchTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary_directory = tempfile.TemporaryDirectory()
        self.controller = QuickLaunchController(
            Path(self.temporary_directory.name) / "quick-launch.json"
        )

    def tearDown(self) -> None:
        self.temporary_directory.cleanup()

    def test_normalizes_urls_and_rejects_non_http_schemes(self) -> None:
        self.assertEqual(normalize_http_url("github.com/me"), "https://github.com/me")
        self.assertEqual(normalize_http_url("localhost:8443"), "https://localhost:8443")
        self.assertEqual(
            normalize_http_url("HTTP://example.com/a"),
            "http://example.com/a",
        )
        for value in ("javascript:alert(1)", "file:///C:/Windows", "ftp://example.com"):
            with self.subTest(value=value), self.assertRaises(ValueError):
                normalize_http_url(value)

    def test_rejects_malformed_and_credential_bearing_urls(self) -> None:
        for value in ("https://", "https://user:pass@example.com", "https://example.com:bad"):
            with self.subTest(value=value), self.assertRaises(ValueError):
                normalize_http_url(value)

    def test_saves_and_reloads_link_tiles(self) -> None:
        self.controller.update(
            [{"id": "link-1", "type": "link", "url": "github.com/me", "icon": _png_data_url()}]
        )

        restored = QuickLaunchController(self.controller._state_path)
        self.assertEqual(restored.state[0]["url"], "https://github.com/me")
        self.assertEqual(restored.state[0]["icon"], _png_data_url())

    def test_rejects_too_many_tiles_and_corrupt_icons(self) -> None:
        tiles = [
            {"id": f"link-{index}", "type": "link", "url": "example.com", "icon": ""}
            for index in range(10)
        ]
        with self.assertRaises(ValueError):
            self.controller.update(tiles)

        with self.assertRaises(ValueError):
            self.controller.update(
                [{"id": "link-1", "type": "link", "url": "example.com", "icon": "not-an-image"}]
            )

    def test_open_link_uses_only_validated_http_urls(self) -> None:
        self.controller.update(
            [{"id": "link-1", "type": "link", "url": "example.com", "icon": ""}]
        )
        with patch.object(quick_launch.webbrowser, "open", return_value=True) as open_browser:
            self.controller.open("link-1")

        open_browser.assert_called_once_with("https://example.com")

    def test_app_launch_requires_a_current_catalog_entry(self) -> None:
        application = {
            "id": "app:" + "a" * 32,
            "name": "Example",
            "path": r"C:\Program Files\Example\example.exe",
            "icon": "",
        }
        self.controller.update(
            [
                {
                    "id": "app-tile",
                    "type": "app",
                    "app_id": application["id"],
                    "name": application["name"],
                    "icon": "",
                }
            ]
        )
        with (
            patch("modules.quick_launch._installed_application_records", return_value=[application]),
            patch("modules.quick_launch._start_application") as start_application,
        ):
            self.controller.open("app-tile")
            start_application.assert_called_once_with(application["path"])

        with (
            patch("modules.quick_launch._installed_application_records", return_value=[]),
            patch("modules.quick_launch._start_application") as start_application,
            self.assertRaisesRegex(ValueError, "non è più installata"),
        ):
            self.controller.open("app-tile")
        start_application.assert_not_called()


if __name__ == "__main__":
    unittest.main()
