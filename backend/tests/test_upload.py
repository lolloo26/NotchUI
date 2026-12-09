from __future__ import annotations

import asyncio
import socket
import tempfile
import unittest
from pathlib import Path
from urllib.parse import quote
from unittest.mock import AsyncMock, patch

import httpx
from fastapi import HTTPException
from httpx import ASGITransport

from modules.shelf import DropShelfController
from modules.upload import (
    SESSION_DURATION_SECONDS,
    PhoneUploadController,
    reserve_destination_path,
    sanitize_filename,
)


async def wait_forever(_: float) -> None:
    await asyncio.Future()


class PhoneUploadControllerTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self) -> None:
        self.temporary_directory = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary_directory.name)
        self.destination = self.root / "Ricevuti"
        self.shelf = DropShelfController(self.root / "shelf.json")
        self.broadcast = AsyncMock()
        self.controller = PhoneUploadController(
            self.shelf,
            self.broadcast,
            destination_dir=self.destination,
            port=0,
            sleep=wait_forever,
        )
        self.ip_patch = patch(
            "modules.upload.detect_local_ipv4_addresses",
            return_value=("192.168.1.20", ["192.168.1.20", "10.0.0.4"]),
        )
        self.ip_patch.start()
        self.addCleanup(self.ip_patch.stop)

    async def asyncTearDown(self) -> None:
        await self.controller.close_session(broadcast=False)
        self.temporary_directory.cleanup()

    async def test_session_token_is_required_for_page_and_upload(self) -> None:
        started_at = self.controller._clock()
        session = await self.controller.start_session()
        self.assertTrue(session["active"])
        self.assertEqual(len(session["token"]), 43)
        self.assertAlmostEqual(
            session["expires_at"] - SESSION_DURATION_SECONDS,
            started_at,
            delta=1,
        )
        self.assertTrue(session["url"].startswith("http://192.168.1.20:"))

        async with httpx.AsyncClient(
            transport=ASGITransport(app=self.controller.upload_app),
            base_url="http://test",
        ) as client:
            page = await client.get(f"/u/{session['token']}")
            invalid = await client.get("/u/invalid-token")
            received = await client.put(
                f"/u/{session['token']}/files",
                headers={"X-File-Name": quote("../notes.txt", safe="")},
                content=b"received",
            )
            invalid_upload = await client.put(
                "/u/invalid-token/files",
                headers={"X-File-Name": "notes.txt"},
                content=b"received",
            )

        self.assertEqual(page.status_code, 200)
        self.assertIn("lang=\"it\"", page.text)
        self.assertEqual(invalid.status_code, 404)
        self.assertIn("genera un nuovo codice QR", invalid.text)
        self.assertEqual(received.status_code, 201)
        self.assertEqual(received.json()["name"], "notes.txt")
        self.assertEqual((self.destination / "notes.txt").read_bytes(), b"received")
        self.assertEqual(len(self.shelf.state), 1)
        self.assertEqual(invalid_upload.status_code, 404)
        self.assertEqual(
            [call.args[0]["type"] for call in self.broadcast.await_args_list],
            ["upload_session_opened", "shelf_changed", "file_received"],
        )

    async def test_only_one_session_is_active_and_close_invalidates_it(self) -> None:
        first = await self.controller.start_session()
        second = await self.controller.start_session()
        self.assertNotEqual(first["token"], second["token"])

        async with httpx.AsyncClient(
            transport=ASGITransport(app=self.controller.upload_app),
            base_url="http://test",
        ) as client:
            invalidated = await client.get(f"/u/{first['token']}")
            current = await client.get(f"/u/{second['token']}")

        self.assertEqual(invalidated.status_code, 404)
        self.assertEqual(current.status_code, 200)
        closed = await self.controller.close_session()
        self.assertFalse(closed["active"])
        self.assertEqual((await self.controller.read_session())["token"], None)
        self.assertEqual(self.broadcast.await_args_list[-1].args[0]["type"], "upload_session_closed")

    async def test_upload_listener_is_open_only_during_a_session(self) -> None:
        session = await self.controller.start_session()
        port = int(session["url"].split(":")[2].split("/")[0])
        connection = socket.create_connection(("127.0.0.1", port), timeout=1)
        connection.close()

        await self.controller.close_session()

        with self.assertRaises(OSError):
            socket.create_connection(("127.0.0.1", port), timeout=1)

    async def test_session_expires_after_ten_minutes(self) -> None:
        now = [1_000.0]
        self.controller._clock = lambda: now[0]
        session = await self.controller.start_session()
        self.assertEqual(
            session["expires_at"],
            now[0] + SESSION_DURATION_SECONDS,
        )

        now[0] += SESSION_DURATION_SECONDS
        state = await self.controller.read_session()

        self.assertFalse(state["active"])
        self.assertEqual(
            self.broadcast.await_args_list[-1].args[0]["type"],
            "upload_session_expired",
        )
        async with httpx.AsyncClient(
            transport=ASGITransport(app=self.controller.upload_app),
            base_url="http://test",
        ) as client:
            expired = await client.put(
                f"/u/{session['token']}/files",
                headers={"X-File-Name": "expired.txt"},
                content=b"expired",
            )
        self.assertEqual(expired.status_code, 404)

    async def test_upload_file_count_and_size_limits_return_413(self) -> None:
        self.controller.max_upload_files = 1
        self.controller.max_upload_bytes = 4
        session = await self.controller.start_session()

        class OversizeStream(httpx.AsyncByteStream):
            async def __aiter__(self):
                yield b"12345"

        async with httpx.AsyncClient(
            transport=ASGITransport(app=self.controller.upload_app),
            base_url="http://test",
        ) as client:
            too_large = await client.put(
                f"/u/{session['token']}/files",
                headers={"X-File-Name": "large.bin"},
                content=b"12345",
            )
            too_large_stream = await client.put(
                f"/u/{session['token']}/files",
                headers={"X-File-Name": "stream-large.bin", "Content-Length": "3"},
                content=OversizeStream(),
            )
            accepted = await client.put(
                f"/u/{session['token']}/files",
                headers={"X-File-Name": "one.bin"},
                content=b"1234",
            )
            too_many = await client.put(
                f"/u/{session['token']}/files",
                headers={"X-File-Name": "two.bin"},
                content=b"1",
            )

        self.assertEqual(too_large.status_code, 413)
        self.assertEqual(too_large_stream.status_code, 413)
        self.assertEqual(accepted.status_code, 201)
        self.assertEqual(too_many.status_code, 413)
        self.assertEqual(sorted(path.name for path in self.destination.iterdir()), ["one.bin"])

    async def test_interrupted_upload_removes_temporary_and_reserved_files(self) -> None:
        session = await self.controller.start_session()

        class InterruptedStream(httpx.AsyncByteStream):
            async def __aiter__(self):
                yield b"partial"
                raise RuntimeError("connection interrupted")

        async with httpx.AsyncClient(
            transport=ASGITransport(app=self.controller.upload_app),
            base_url="http://test",
        ) as client:
            with self.assertRaises(RuntimeError):
                await client.put(
                    f"/u/{session['token']}/files",
                    headers={
                        "X-File-Name": "broken.bin",
                        "Content-Length": "16",
                    },
                    content=InterruptedStream(),
                )

        self.assertEqual(list(self.destination.iterdir()), [])
        self.assertEqual(self.controller._pending_files, 0)

    async def test_shelf_full_rejects_upload_before_writing_file(self) -> None:
        session = await self.controller.start_session()
        full_shelf = type("FullShelf", (), {"state": [dict() for _ in range(100)]})()
        self.controller.shelf_controller = full_shelf

        with self.assertRaises(HTTPException) as error:
            await self.controller.reserve_upload_slot(session["token"])

        self.assertEqual(error.exception.status_code, 409)


class PhoneUploadFilenameTests(unittest.TestCase):
    def test_sanitize_filename_removes_paths_and_reserved_windows_names(self) -> None:
        self.assertEqual(sanitize_filename("../../photo.jpg"), "photo.jpg")
        self.assertEqual(sanitize_filename(r"..\..\photo.jpg"), "photo.jpg")
        self.assertEqual(sanitize_filename("CON.txt"), "_CON.txt")
        self.assertEqual(sanitize_filename("   "), "file")
        self.assertLessEqual(len(sanitize_filename("x" * 300 + ".jpg")), 255)

    def test_destination_path_uses_collision_suffixes(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_directory:
            destination = Path(temporary_directory)
            (destination / "photo.jpg").write_bytes(b"first")
            first_collision = reserve_destination_path(destination, "photo.jpg")
            first_collision.write_bytes(b"reserved")
            second_collision = reserve_destination_path(destination, "photo.jpg")

            self.assertEqual(first_collision.name, "photo (1).jpg")
            self.assertEqual(second_collision.name, "photo (2).jpg")


if __name__ == "__main__":
    unittest.main()
