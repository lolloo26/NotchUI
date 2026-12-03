import { Component, computed, input } from '@angular/core';
import type { SystemStats } from '../services/island-socket.service';

interface Gauge {
  id: 'cpu' | 'ram' | 'gpu';
  label: string;
  value: number | null;
  primary: string;
  secondary: string;
  high: boolean;
}

const HIGH_USAGE = 85;

function formatNumber(value: number, decimals: number): string {
  return value.toLocaleString('it-IT', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

function shortGpuName(name: string): string {
  return name.replace(/^NVIDIA\s+/i, '').replace(/^GeForce\s+/i, '');
}

@Component({
  selector: 'app-pc-stats',
  styleUrl: './pc-stats.css',
  templateUrl: './pc-stats.html',
})
export class PcStats {
  readonly stats = input<SystemStats | null>(null);
  readonly connected = input(false);

  protected readonly gauges = computed<Gauge[]>(() => {
    const stats = this.stats();
    if (!stats) {
      return [];
    }

    const vram =
      stats.gpu_vram_used_gb !== null && stats.gpu_vram_total_gb !== null
        ? `VRAM ${formatNumber(stats.gpu_vram_used_gb, 1)} di ${formatNumber(stats.gpu_vram_total_gb, 1)} GB`
        : '';
    const temperature = stats.gpu_temp !== null ? `${Math.round(stats.gpu_temp)} °C` : '';

    return [
      {
        id: 'cpu',
        label: 'CPU',
        value: stats.cpu_percent,
        primary: 'Processore',
        secondary: '',
        high: stats.cpu_percent >= HIGH_USAGE,
      },
      {
        id: 'ram',
        label: 'RAM',
        value: stats.ram_percent,
        primary: `${formatNumber(stats.ram_used_gb, 1)} di ${formatNumber(stats.ram_total_gb, 1)} GB`,
        secondary: '',
        high: stats.ram_percent >= HIGH_USAGE,
      },
      {
        id: 'gpu',
        label: 'GPU',
        value: stats.gpu_util,
        primary:
          stats.gpu_name !== null ? shortGpuName(stats.gpu_name) : 'Scheda NVIDIA non trovata',
        secondary: [temperature, vram].filter(Boolean).join(', '),
        high: stats.gpu_util !== null && stats.gpu_util >= HIGH_USAGE,
      },
    ];
  });

  protected dashOffset(value: number | null): number {
    return 100 - Math.min(100, Math.max(0, value ?? 0));
  }
}
