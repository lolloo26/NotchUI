from __future__ import annotations

import unittest
from types import SimpleNamespace
from unittest.mock import patch

from modules.stats import GIGABYTE, StatsCollector


class FakeNvml:
    NVML_TEMPERATURE_GPU = 0

    def __init__(self) -> None:
        self.initialized = False
        self.shutdown_count = 0

    def nvmlInit(self) -> None:
        self.initialized = True

    def nvmlDeviceGetHandleByIndex(self, index: int) -> str:
        return f"gpu-{index}"

    def nvmlDeviceGetName(self, handle: str) -> bytes:
        return b"GeForce Test"

    def nvmlDeviceGetUtilizationRates(self, handle: str) -> SimpleNamespace:
        return SimpleNamespace(gpu=48)

    def nvmlDeviceGetTemperature(self, handle: str, sensor: int) -> int:
        return 63

    def nvmlDeviceGetMemoryInfo(self, handle: str) -> SimpleNamespace:
        return SimpleNamespace(used=3 * GIGABYTE, total=8 * GIGABYTE)

    def nvmlShutdown(self) -> None:
        self.shutdown_count += 1


class StatsCollectorTests(unittest.TestCase):
    def setUp(self) -> None:
        self.memory = SimpleNamespace(
            percent=57.4,
            used=8 * GIGABYTE,
            total=16 * GIGABYTE,
        )

    def test_collects_cpu_ram_and_nvidia_metrics(self) -> None:
        nvml = FakeNvml()
        collector = StatsCollector()

        with (
            patch("modules.stats.psutil.cpu_percent", side_effect=[0.0, 42.6]),
            patch("modules.stats.psutil.virtual_memory", return_value=self.memory),
            patch("modules.stats.importlib.import_module", return_value=nvml),
        ):
            collector.initialize()
            snapshot = collector.sample()
            collector.close()

        self.assertEqual(snapshot["cpu_percent"], 42.6)
        self.assertEqual(snapshot["ram_percent"], 57.4)
        self.assertEqual(snapshot["ram_used_gb"], 8)
        self.assertEqual(snapshot["ram_total_gb"], 16)
        self.assertEqual(snapshot["gpu_name"], "GeForce Test")
        self.assertEqual(snapshot["gpu_util"], 48)
        self.assertEqual(snapshot["gpu_temp"], 63)
        self.assertEqual(snapshot["gpu_vram_used_gb"], 3)
        self.assertEqual(snapshot["gpu_vram_total_gb"], 8)
        self.assertEqual(nvml.shutdown_count, 1)

    def test_missing_nvidia_library_keeps_cpu_and_ram_available(self) -> None:
        collector = StatsCollector()

        with (
            patch("modules.stats.psutil.cpu_percent", side_effect=[0.0, 20.0]),
            patch("modules.stats.psutil.virtual_memory", return_value=self.memory),
            patch(
                "modules.stats.importlib.import_module",
                side_effect=ImportError("NVML is unavailable"),
            ),
        ):
            collector.initialize()
            snapshot = collector.sample()
            collector.close()

        self.assertEqual(snapshot["cpu_percent"], 20.0)
        self.assertEqual(snapshot["ram_percent"], 57.4)
        self.assertIsNone(snapshot["gpu_name"])
        self.assertIsNone(snapshot["gpu_util"])
        self.assertIsNone(snapshot["gpu_temp"])
        self.assertIsNone(snapshot["gpu_vram_used_gb"])
        self.assertIsNone(snapshot["gpu_vram_total_gb"])

    def test_gpu_utilization_failure_preserves_other_gpu_metrics(self) -> None:
        nvml = FakeNvml()
        collector = StatsCollector()

        with (
            patch("modules.stats.psutil.cpu_percent", side_effect=[0.0, 20.0]),
            patch("modules.stats.psutil.virtual_memory", return_value=self.memory),
            patch("modules.stats.importlib.import_module", return_value=nvml),
        ):
            collector.initialize()
            nvml.nvmlDeviceGetUtilizationRates = lambda handle: (_ for _ in ()).throw(
                RuntimeError("driver unavailable")
            )
            snapshot = collector.sample()
            collector.close()

        self.assertEqual(snapshot["cpu_percent"], 20.0)
        self.assertEqual(snapshot["ram_percent"], 57.4)
        self.assertEqual(snapshot["gpu_name"], "GeForce Test")
        self.assertIsNone(snapshot["gpu_util"])
        self.assertEqual(snapshot["gpu_temp"], 63)
        self.assertEqual(snapshot["gpu_vram_used_gb"], 3)
        self.assertEqual(snapshot["gpu_vram_total_gb"], 8)
        self.assertEqual(nvml.shutdown_count, 1)
