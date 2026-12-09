from __future__ import annotations

import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

import httpx
from httpx import ASGITransport

import main
from modules.shelf import DropShelfController
from modules.upload import PhoneUploadController


async def wait_forever(_: float) -> None:
    import asyncio

    await asyncio.Future()


class UploadSessionEndpointTests(unittest.IsolatedAsyncioTestCase):
    async def test_start_read_and_close_session_endpoints(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_directory:
            root = Path(temporary_directory)
            controller = PhoneUploadController(
                DropShelfController(root / "shelf.json"),
                AsyncMock(),
                destination_dir=root / "Ricevuti",
                port=0,
                sleep=wait_forever,
            )
            with (
                patch.object(
                    main,
                    "upload_controller",
                    controller,
                ),
                patch(
                    "modules.upload.detect_local_ipv4_addresses",
                    return_value=("192.168.1.20", ["192.168.1.20"]),
                ),
            ):
                async with httpx.AsyncClient(
                    transport=ASGITransport(app=main.app),
                    base_url="http://test",
                ) as client:
                    try:
                        started = await client.post("/upload/session")
                        current = await client.get("/upload/session")
                        closed = await client.delete("/upload/session")
                    finally:
                        await controller.close_session(broadcast=False)

        self.assertEqual(started.status_code, 200)
        self.assertTrue(started.json()["active"])
        self.assertEqual(started.json()["token"], current.json()["token"])
        self.assertEqual(closed.status_code, 200)
        self.assertFalse(closed.json()["active"])


if __name__ == "__main__":
    unittest.main()
