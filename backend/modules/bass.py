from __future__ import annotations

import asyncio
import logging
import threading
import time
from typing import Any

import numpy as np

logger = logging.getLogger(__name__)

CHUNK_SIZE = 1_024
NOISE_THRESHOLD = 0.0015
RELEASE_SECONDS = 0.24
BASELINE_SECONDS = 0.45
MAX_DECAY_SECONDS = 2.5
SILENCE_GRACE_SECONDS = 0.1
BEAT_RATIO = 1.12
BEAT_MINIMUM = NOISE_THRESHOLD * 1.7
BEAT_COOLDOWN_SECONDS = 0.13


class BassLevelDetector:
    def __init__(self) -> None:
        self._adaptive_max = NOISE_THRESHOLD
        self._energy_baseline = NOISE_THRESHOLD
        self._level = 0.0
        self._last_sample_time: float | None = None
        self._last_beat = float("-inf")

    def process_samples(
        self,
        samples: np.ndarray,
        sample_rate: float,
        timestamp: float | None = None,
    ) -> tuple[float, bool]:
        now = time.monotonic() if timestamp is None else timestamp
        if samples.size < 2 or not np.isfinite(sample_rate) or sample_rate <= 0:
            return self.current_level(now), False

        mono = np.asarray(samples, dtype=np.float64)
        if mono.ndim > 1:
            mono = mono.reshape(-1, mono.shape[-1]).mean(axis=1)
        if np.issubdtype(samples.dtype, np.integer):
            mono /= max(abs(np.iinfo(samples.dtype).min), np.iinfo(samples.dtype).max)

        window = np.hanning(mono.size)
        spectrum = np.fft.rfft(mono * window)
        frequencies = np.fft.rfftfreq(mono.size, d=1.0 / sample_rate)
        band = (frequencies >= 40.0) & (frequencies <= 150.0)
        band_energy = (
            float(np.sqrt(np.sum(np.square(np.abs(spectrum[band]))) / np.square(window.sum())))
            if np.any(band)
            else 0.0
        )

        elapsed = (
            1.0 / 30.0
            if self._last_sample_time is None
            else max(0.0, now - self._last_sample_time)
        )
        self._last_sample_time = now
        previous_level = self._level * float(np.exp(-elapsed / RELEASE_SECONDS))
        stale_silence = max(0.0, elapsed - SILENCE_GRACE_SECONDS)
        previous_energy = max(
            NOISE_THRESHOLD,
            self._energy_baseline * float(np.exp(-stale_silence / BASELINE_SECONDS)),
        )
        baseline_alpha = 1.0 - float(np.exp(-elapsed / BASELINE_SECONDS))
        self._energy_baseline = max(
            NOISE_THRESHOLD,
            previous_energy + baseline_alpha * (band_energy - previous_energy),
        )
        decayed_max = self._adaptive_max * np.exp(-elapsed / MAX_DECAY_SECONDS)
        self._adaptive_max = max(band_energy, NOISE_THRESHOLD, float(decayed_max))

        if band_energy < NOISE_THRESHOLD:
            self._level = previous_level
            return self._level, False

        normalized = min(1.0, band_energy / self._adaptive_max)
        if normalized >= previous_level:
            self._level = normalized
        else:
            self._level = normalized + (previous_level - normalized) * float(
                np.exp(-elapsed / RELEASE_SECONDS)
            )

        beat = (
            band_energy >= BEAT_MINIMUM
            and band_energy >= previous_energy * BEAT_RATIO
            and now - self._last_beat >= BEAT_COOLDOWN_SECONDS
        )
        if beat:
            self._last_beat = now
        return self._level, beat

    def current_level(self, timestamp: float | None = None) -> float:
        now = time.monotonic() if timestamp is None else timestamp
        if self._last_sample_time is None:
            return self._level
        elapsed = max(0.0, now - self._last_sample_time)
        return self._level * float(np.exp(-elapsed / RELEASE_SECONDS))


class WasapiBassCapture:
    def __init__(self) -> None:
        self._detector = BassLevelDetector()
        self._lock = threading.Lock()
        self._stop_event = threading.Event()
        self._thread: threading.Thread | None = None
        self._beat_pending = False

    def start(self) -> None:
        if self._thread is not None and self._thread.is_alive():
            return
        self._stop_event.clear()
        self._thread = threading.Thread(
            target=self._capture_loop,
            name="notchui-wasapi-loopback",
            daemon=True,
        )
        self._thread.start()

    def stop(self) -> None:
        self._stop_event.set()
        thread = self._thread
        if thread is not None and thread.is_alive():
            thread.join(timeout=3.0)
        self._thread = None

    def level(self) -> tuple[float, bool]:
        with self._lock:
            level = self._detector.current_level()
            beat = self._beat_pending
            self._beat_pending = False
            return level, beat

    def _capture_loop(self) -> None:
        while not self._stop_event.is_set():
            try:
                self._capture_default_output()
            except Exception:
                logger.exception("WASAPI bass capture failed; it will retry.")
                self._stop_event.wait(2.0)

    def _capture_default_output(self) -> None:
        import pyaudiowpatch as pyaudio

        with pyaudio.PyAudio() as audio:
            wasapi = audio.get_host_api_info_by_type(pyaudio.paWASAPI)
            speakers = audio.get_device_info_by_index(wasapi["defaultOutputDevice"])
            loopback = self._find_loopback(audio, speakers)
            if loopback is None:
                logger.warning("No WASAPI loopback device matches the default output.")
                self._stop_event.wait(2.0)
                return

            channels = max(1, min(2, int(loopback["maxInputChannels"])))
            sample_rate = int(loopback["defaultSampleRate"])

            def callback(
                audio_data: bytes,
                _frame_count: int,
                _time_info: dict[str, Any],
                _status: int,
            ) -> tuple[bytes, int]:
                if audio_data:
                    samples = np.frombuffer(audio_data, dtype=np.int16)
                    if channels > 1:
                        samples = samples.reshape(-1, channels)
                    with self._lock:
                        _, beat = self._detector.process_samples(samples, sample_rate)
                        self._beat_pending = self._beat_pending or beat
                return audio_data, pyaudio.paContinue

            stream = audio.open(
                format=pyaudio.paInt16,
                channels=channels,
                rate=sample_rate,
                input=True,
                input_device_index=loopback["index"],
                frames_per_buffer=CHUNK_SIZE,
                stream_callback=callback,
            )
            try:
                while not self._stop_event.wait(1.0):
                    current_wasapi = audio.get_host_api_info_by_type(pyaudio.paWASAPI)
                    current_speakers = audio.get_device_info_by_index(
                        current_wasapi["defaultOutputDevice"]
                    )
                    current_loopback = self._find_loopback(audio, current_speakers)
                    if current_loopback is None or current_loopback["index"] != loopback["index"]:
                        break
            finally:
                if stream.is_active():
                    stream.stop_stream()
                stream.close()

    @staticmethod
    def _find_loopback(audio: Any, speakers: dict[str, Any]) -> dict[str, Any] | None:
        if speakers.get("isLoopbackDevice"):
            return speakers
        for loopback in audio.get_loopback_device_info_generator():
            if speakers["name"] in loopback["name"]:
                return loopback
        return None


class BassSubscriptionManager:
    def __init__(self, capture: WasapiBassCapture | None = None) -> None:
        self._capture = capture or WasapiBassCapture()
        self._subscribers: set[Any] = set()
        self._task: asyncio.Task[None] | None = None

    def subscribe(self, client: Any, active: bool) -> None:
        if active:
            self._subscribers.add(client)
            if self._task is None:
                self._task = asyncio.create_task(self._publish_levels())
        else:
            self._subscribers.discard(client)

    async def unsubscribe(self, client: Any) -> None:
        self._subscribers.discard(client)

    async def unsubscribe_all(self) -> None:
        self._subscribers.clear()
        task = self._task
        if task is not None:
            await task

    async def _publish_levels(self) -> None:
        capture_started = False
        try:
            if not self._subscribers:
                return
            await asyncio.to_thread(self._capture.start)
            capture_started = True
            while self._subscribers:
                level, beat = await asyncio.to_thread(self._capture.level)
                message = {
                    "type": "bass_level",
                    "data": {"level": level, "beat": beat},
                }
                disconnected: list[Any] = []
                for client in tuple(self._subscribers):
                    try:
                        await client.send_json(message)
                    except Exception:
                        logger.exception("Unable to send bass level to a WebSocket client.")
                        disconnected.append(client)
                for client in disconnected:
                    self._subscribers.discard(client)
                await asyncio.sleep(1.0 / 30.0)
        finally:
            if capture_started:
                await asyncio.to_thread(self._capture.stop)
            self._task = None
            if self._subscribers:
                self._task = asyncio.create_task(self._publish_levels())

