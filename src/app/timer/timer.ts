import { Component, computed, inject } from '@angular/core';
import { TIMER_PRESETS_MIN, TimerService } from '../services/timer.service';

@Component({
  selector: 'app-timer',
  styleUrl: './timer.css',
  templateUrl: './timer.html',
})
export class Timer {
  protected readonly timer = inject(TimerService);
  protected readonly presets = TIMER_PRESETS_MIN;
  protected readonly durationMinutes = computed(() => Math.round(this.timer.durationMs() / 60_000));
  protected readonly progressPercent = computed(
    () => Math.round(Math.min(1, Math.max(0, this.timer.progress())) * 1000) / 10,
  );
  protected readonly statusLabel = computed(() => {
    switch (this.timer.status()) {
      case 'running':
        return 'Timer';
      case 'paused':
        return 'In pausa';
      case 'done':
        return 'Finito';
      default:
        return `Timer ${this.durationMinutes()} min`;
    }
  });
}
