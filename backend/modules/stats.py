from __future__ import annotations

import asyncio
import importlib
import logging
from collections.abc import Awaitable, Callable
from typing import Any, TypedDict

import psutil

logger = logging.getLogger(__name__)
GIGABYTE = 1024**3
POLL_INTERVAL_SECONDS = 1.75


class StatsSnapshot(TypedDict):
    cpu_percent: float
    ram_percent: float
    ram_used_gb: float
    ram_total_gb: float
    gpu_name: str | None
    gpu_util: int | None
    gpu_temp: int | None
    gpu_vram_used_gb: float | None
    gpu_vram_total_gb: float | None


class StatsCollector:
    def __init__(self) -> None:
        self._nvml: Any | None = None
        self._gpu_handle: Any | None = None
        self._gpu_name: str | None = None
        self._nvml_initialized = False
        self._unavailable_gpu_metrics: set[str] = set()

    def initialize(self) -> None:
        psutil.cpu_percent(interval=None)
        stage = "initialize NVML"
        try:
            self._nvml = importlib.import_module("pynvml")
            self._nvml.nvmlInit()
            self._nvml_initialized = True
            stage = "select NVIDIA GPU"
            self._gpu_handle = self._nvml.nvmlDeviceGetHandleByIndex(0)
            stage = "read NVIDIA GPU name"
            gpu_name = self._nvml.nvmlDeviceGetName(self._gpu_handle)
            self._gpu_name = (
                gpu_name.decode("utf-8", errors="replace")
                if isinstance(gpu_name, bytes)
                else str(gpu_name)
            )
        except Exception as error:
            self._disable_gpu(error, stage)

    def sample(self) -> StatsSnapshot:
        memory = psutil.virtual_memory()
        snapshot: StatsSnapshot = {
            "cpu_percent": round(psutil.cpu_percent(interval=None), 1),
            "ram_percent": round(float(memory.percent), 1),
            "ram_used_gb": round(memory.used / GIGABYTE, 2),
            "ram_total_gb": round(memory.total / GIGABYTE, 2),
            "gpu_name": self._gpu_name,
            "gpu_util": None,
            "gpu_temp": None,
            "gpu_vram_used_gb": None,
            "gpu_vram_total_gb": None,
        }

        if self._nvml is None or self._gpu_handle is None:
            return snapshot

        try:
            utilization = self._nvml.nvmlDeviceGetUtilizationRates(self._gpu_handle)
            snapshot["gpu_util"] = int(utilization.gpu)
            self._unavailable_gpu_metrics.discard("utilization")
        except Exception as error:
            self._log_gpu_metric_unavailable("utilization", error)

        try:
            temperature = self._nvml.nvmlDeviceGetTemperature(
                self._gpu_handle, self._nvml.NVML_TEMPERATURE_GPU
            )
            snapshot["gpu_temp"] = int(temperature)
            self._unavailable_gpu_metrics.discard("temperature")
        except Exception as error:
            self._log_gpu_metric_unavailable("temperature", error)

        try:
            memory_info = self._nvml.nvmlDeviceGetMemoryInfo(self._gpu_handle)
            snapshot.update(
                gpu_vram_used_gb=round(memory_info.used / GIGABYTE, 2),
                gpu_vram_total_gb=round(memory_info.total / GIGABYTE, 2),
            )
            self._unavailable_gpu_metrics.discard("memory")
        except Exception as error:
            self._log_gpu_metric_unavailable("memory", error)

        return snapshot

    def close(self) -> None:
        if self._nvml_initialized and self._nvml is not None:
            try:
                self._nvml.nvmlShutdown()
            except Exception:
                logger.exception("Unable to shut down NVIDIA Management Library.")
            finally:
                self._nvml_initialized = False

    def _disable_gpu(self, error: Exception, stage: str) -> None:
        logger.info(
            "NVIDIA GPU metrics are unavailable during %s (%s); "
            "continuing with CPU and RAM only: %s",
            stage,
            type(error).__name__,
            error,
        )
        self._gpu_handle = None
        self._gpu_name = None
        self.close()
        self._nvml = None

    def _log_gpu_metric_unavailable(self, metric: str, error: Exception) -> None:
        if metric not in self._unavailable_gpu_metrics:
            logger.info(
                "NVIDIA GPU %s metric is unavailable (%s): %s",
                metric,
                type(error).__name__,
                error,
            )
            self._unavailable_gpu_metrics.add(metric)


async def run_stats_updates(
    collector: StatsCollector,
    publish: Callable[[StatsSnapshot], Awaitable[None]],
) -> None:
    while True:
        await asyncio.sleep(POLL_INTERVAL_SECONDS)
        try:
            await publish(collector.sample())
        except Exception:
            logger.exception("Unable to collect or publish system statistics.")
