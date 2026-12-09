from __future__ import annotations

import unittest
from unittest.mock import MagicMock, patch

from starlette.websockets import WebSocketDisconnect

import main


class FakeWebSocket:
    headers = {}

    def __init__(self) -> None:
        self.messages: list[dict] = []
        self.incoming = [{"type": "bass_subscribe", "active": True}]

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


class FakeBassSubscriptions:
    def __init__(self) -> None:
        self.subscriptions: list[tuple[FakeWebSocket, bool]] = []
        self.disconnected: list[FakeWebSocket] = []

    def subscribe(self, client: FakeWebSocket, active: bool) -> None:
        self.subscriptions.append((client, active))

    async def unsubscribe(self, client: FakeWebSocket) -> None:
        self.disconnected.append(client)


class BassWebSocketTests(unittest.IsolatedAsyncioTestCase):
    async def test_subscription_command_is_handled_and_disconnect_unsubscribes(self) -> None:
        websocket = FakeWebSocket()
        subscriptions = FakeBassSubscriptions()
        with (
            patch.object(main, "media", MagicMock(state={"active": False})),
            patch.object(
                main,
                "lyrics",
                MagicMock(state={"track_name": "", "artist_name": "", "synced": False, "lines": []}),
            ),
            patch.object(main, "equalizer", MagicMock(state={"preset": "Flat"})),
            patch.object(main, "settings_controller", MagicMock(state={"schema": 8})),
            patch.object(main, "layout_controller", MagicMock(state=[])),
            patch.object(main, "shelf_controller", MagicMock(state=[])),
            patch.object(main, "bass_visualizer", subscriptions),
            patch.object(main, "clients", set()),
        ):
            await main.websocket_endpoint(websocket)

        self.assertEqual(subscriptions.subscriptions, [(websocket, True)])
        self.assertEqual(subscriptions.disconnected, [websocket])
        self.assertFalse(
            any(message.get("message") == "Unsupported media command." for message in websocket.messages)
        )

