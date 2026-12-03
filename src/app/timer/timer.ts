import { Component, computed, inject } from '@angular/core';
import { TIMER_PRESETS_MIN, TimerService } from '../services/timer.service';

const RING_RADIUS = 52;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

@Component({
  selector: 'app-timer',
  styleUrl: './timer.css',
  templateUrl: './timer.html',
})
export class Timer {
  protected readonly timer = inject(TimerService);
  protected readonly presets = TIMER_PRESETS_MIN;
  protected readonly radius = RING_RADIUS;
  protected readonly circumference = RING_CIRCUMFERENCE;
  protected readonly dashOffset = computed(
    () => RING_CIRCUMFERENCE * Math.min(1, Math.max(0, this.timer.progress())),
  );
  protected readonly durationMinutes = computed(() => Math.round(this.timer.durationMs() / 60_000));
  protected readonly statusLabel = computed(() => {
    switch (this.timer.status()) {
      case 'running':
        return 'In corso';
      case 'paused':
        return 'In pausa';
      case 'done':
        return 'Tempo scaduto!';
      default:
        return 'Pronto';
    }
  });
}
