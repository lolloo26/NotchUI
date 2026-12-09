from __future__ import annotations

import asyncio
import unittest

import numpy as np

from modules.bass import BassLevelDetector, BassSubscriptionManager


def sine_wave(frequency: float, amplitude: float = 0.7) -> np.ndarray:
    sample_rate = 48_000
    samples = np.arange(4_096, dtype=np.float64)
    return amplitude * np.sin(2 * np.pi * frequency * samples / sample_rate)

def sine_chunk(
    frequency: float,
    amplitude: float,
    start_sample: int,
    sample_count: int = 1_024,
) -> np.ndarray:
    samples = np.arange(start_sample, start_sample + sample_count, dtype=np.float64)
    return amplitude * np.sin(2 * np.pi * frequency * samples / 48_000)


class BassLevelDetectorTests(unittest.TestCase):
    def test_detects_bass_frequencies_but_rejects_out_of_band_and_noise(self) -> None:
        detector = BassLevelDetector()

        level, beat = detector.process_samples(sine_wave(60), 48_000, timestamp=1.0)
        self.assertGreater(level, 0.9)
        self.assertTrue(beat)

        out_of_band, out_of_band_beat = BassLevelDetector().process_samples(
            sine_wave(250), 48_000, timestamp=1.0
        )
        quiet, quiet_beat = BassLevelDetector().process_samples(
            sine_wave(80, amplitude=0.001), 48_000, timestamp=1.0
        )

        self.assertEqual(out_of_band, 0.0)
        self.assertFalse(out_of_band_beat)
        self.assertEqual(quiet, 0.0)
        self.assertFalse(quiet_beat)

    def test_level_releases_smoothly_after_a_bass_hit_and_stays_bounded(self) -> None:
        detector = BassLevelDetector()
        detector.process_samples(sine_wave(90), 48_000, timestamp=1.0)

        after_hit = detector.current_level(timestamp=1.15)
        after_release = detector.current_level(timestamp=1.4)

        self.assertGreater(after_hit, after_release)
        self.assertGreater(after_release, 0.0)
        self.assertLessEqual(after_hit, 1.0)

    def test_detects_repeated_kicks_over_a_continuous_bass_line(self) -> None:
        detector = BassLevelDetector()
        beats = 0
        sample_cursor = 0
        sample_count = 1_024
        frame_duration = sample_count / 48_000

        for frame in range(70):
            kick = 35 <= frame < 38 or 55 <= frame < 58
            amplitude = 0.12 if kick else 0.04
            _, beat = detector.process_samples(
                sine_chunk(60, amplitude, sample_cursor),
                48_000,
                timestamp=frame * frame_duration,
            )
            beats += int(beat)
            sample_cursor += sample_count

        self.assertGreaterEqual(beats, 3)


class FakeCapture:
    def __init__(self) -> None:
        self.started = 0
        self.stopped = 0

    def start(self) -> None:
        self.started += 1

    def stop(self) -> None:
        self.stopped += 1

    def level(self) -> tuple[float, bool]:
        return 0.4, True


class FakeWebSocket:
    def __init__(self) -> None:
        self.messages: list[dict] = []

    async def send_json(self, message: dict) -> None:
        self.messages.append(message)


class BassSubscriptionTests(unittest.IsolatedAsyncioTestCase):
    async def test_capture_runs_only_while_a_client_is_subscribed(self) -> None:
        capture = FakeCapture()
        manager = BassSubscriptionManager(capture)
        websocket = FakeWebSocket()

        manager.subscribe(websocket, True)
        await asyncio.sleep(0.08)
        task = manager._task
        await manager.unsubscribe(websocket)
        if task is not None:
            await task

        self.assertEqual(capture.started, 1)
        self.assertEqual(capture.stopped, 1)
        self.assertTrue(websocket.messages)
        self.assertEqual(websocket.messages[0]["type"], "bass_level")
        self.assertEqual(websocket.messages[0]["data"], {"level": 0.4, "beat": True})

