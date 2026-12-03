import { DOCUMENT } from '@angular/common';
import { DestroyRef, Injectable, NgZone, computed, inject, signal } from '@angular/core';

export type TimerStatus = 'idle' | 'running' | 'paused' | 'done';

interface StoredTimer {
  durationMs: number;
  remainingMs: number;
  endsAt: number | null;
  status: TimerStatus;
}

const STORAGE_KEY = 'notchui.timer';
const MINUTE = 60_000;
export const TIMER_MIN_MS = MINUTE;
export const TIMER_MAX_MS = 180 * MINUTE;
export const TIMER_PRESETS_MIN: readonly number[] = [5, 10, 15, 25, 45, 60];

const DEFAULT_TIMER: StoredTimer = {
  durationMs: 25 * MINUTE,
  remainingMs: 25 * MINUTE,
  endsAt: null,
  status: 'idle',
};

function clampDuration(value: number): number {
  return Math.min(TIMER_MAX_MS, Math.max(TIMER_MIN_MS, Math.round(value / MINUTE) * MINUTE));
}

export function formatCountdown(milliseconds: number): string {
  const totalSeconds = Math.ceil(Math.max(0, milliseconds) / 1_000);
  const seconds = String(totalSeconds % 60).padStart(2, '0');
  const totalMinutes = Math.floor(totalSeconds / 60);
  if (totalMinutes >= 60) {
    const minutes = String(totalMinutes % 60).padStart(2, '0');
    return `${Math.floor(totalMinutes / 60)}:${minutes}:${seconds}`;
  }
  return `${totalMinutes}:${seconds}`;
}

function readStoredTimer(document: Document): StoredTimer {
  try {
    const raw = document.defaultView?.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return { ...DEFAULT_TIMER };
    }
    const parsed = JSON.parse(raw) as Partial<StoredTimer>;
    const durationMs = clampDuration(Number(parsed.durationMs));
    const status: TimerStatus =
      parsed.status === 'running' || parsed.status === 'paused' || parsed.status === 'done'
        ? parsed.status
        : 'idle';
    const remainingMs = Number.isFinite(parsed.remainingMs)
      ? Math.min(durationMs, Math.max(0, Number(parsed.remainingMs)))
      : durationMs;
    const endsAt = typeof parsed.endsAt === 'number' ? parsed.endsAt : null;
    if (status === 'running' && endsAt === null) {
      return { durationMs, remainingMs, endsAt: null, status: 'paused' };
    }
    return { durationMs, remainingMs, endsAt, status };
  } catch (error) {
    console.warn('Unable to load the saved timer; using defaults.', error);
    return { ...DEFAULT_TIMER };
  }
}

/** Timer/conto alla rovescia che continua anche cambiando scheda. */
@Injectable({ providedIn: 'root' })
export class TimerService {
  private readonly document = inject(DOCUMENT);
  private readonly zone = inject(NgZone);
  private readonly state = signal<StoredTimer>(readStoredTimer(this.document));
  private readonly now = signal(Date.now());
  private ticker?: ReturnType<typeof setInterval>;

  readonly status = computed(() => this.state().status);
  readonly durationMs = computed(() => this.state().durationMs);
  readonly remainingMs = computed(() => {
    const { status, endsAt, remainingMs } = this.state();
    return status === 'running' && endsAt !== null ? Math.max(0, endsAt - this.now()) : remainingMs;
  });
  readonly progress = computed(() => {
    const duration = this.state().durationMs;
    return duration > 0 ? 1 - this.remainingMs() / duration : 0;
  });
  readonly label = computed(() => formatCountdown(this.remainingMs()));
  /** Vero quando il timer va mostrato anche nell'isola compatta. */
  readonly visibleInCompact = computed(() => {
    const status = this.state().status;
    return status === 'running' || status === 'done';
  });

  constructor() {
    inject(DestroyRef).onDestroy(() => this.stopTicker());
    if (this.state().status === 'running') {
      this.startTicker();
    }
  }

  setDuration(minutes: number): void {
    if (this.state().status === 'running') {
      return;
    }
    const durationMs = clampDuration(minutes * MINUTE);
    this.save({ durationMs, remainingMs: durationMs, endsAt: null, status: 'idle' });
  }

  adjust(minutes: number): void {
    this.setDuration(this.state().durationMs / MINUTE + minutes);
  }

  start(): void {
    const current = this.state();
    if (current.status === 'running') {
      return;
    }
    const remainingMs =
      current.status === 'done' || current.remainingMs <= 0
        ? current.durationMs
        : current.remainingMs;
    this.now.set(Date.now());
    this.save({ ...current, remainingMs, endsAt: Date.now() + remainingMs, status: 'running' });
    this.startTicker();
  }

  pause(): void {
    const current = this.state();
    if (current.status !== 'running') {
      return;
    }
    this.stopTicker();
    this.save({ ...current, remainingMs: this.remainingMs(), endsAt: null, status: 'paused' });
  }

  toggle(): void {
    if (this.state().status === 'running') {
      this.pause();
    } else {
      this.start();
    }
  }

  reset(): void {
    this.stopTicker();
    const durationMs = this.state().durationMs;
    this.save({ durationMs, remainingMs: durationMs, endsAt: null, status: 'idle' });
  }

  private startTicker(): void {
    this.stopTicker();
    this.zone.runOutsideAngular(() => {
      this.ticker = setInterval(() => this.zone.run(() => this.tick()), 250);
    });
    this.tick();
  }

  private stopTicker(): void {
    if (this.ticker !== undefined) {
      clearInterval(this.ticker);
      this.ticker = undefined;
    }
  }

  private tick(): void {
    this.now.set(Date.now());
    const current = this.state();
    if (current.status === 'running' && current.endsAt !== null && current.endsAt <= Date.now()) {
      this.stopTicker();
      this.save({ ...current, remainingMs: 0, endsAt: null, status: 'done' });
      this.playChime();
    }
  }

  private playChime(): void {
    const AudioContextClass = this.document.defaultView?.AudioContext;
    if (!AudioContextClass) {
      return;
    }
    try {
      const context = new AudioContextClass();
      const notes = [880, 1174.66, 1567.98];
      notes.forEach((frequency, index) => {
        const oscillator = context.createOscillator();
        const gain = context.createGain();
        const startAt = context.currentTime + index * 0.18;
        oscillator.type = 'sine';
        oscillator.frequency.value = frequency;
        gain.gain.setValueAtTime(0.0001, startAt);
        gain.gain.exponentialRampToValueAtTime(0.18, startAt + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, startAt + 0.5);
        oscillator.connect(gain).connect(context.destination);
        oscillator.start(startAt);
        oscillator.stop(startAt + 0.55);
      });
      setTimeout(() => void context.close(), 1_500);
    } catch (error) {
      console.warn('Unable to play the timer chime.', error);
    }
  }

  private save(timer: StoredTimer): void {
    this.state.set(timer);
    try {
      this.document.defaultView?.localStorage.setItem(STORAGE_KEY, JSON.stringify(timer));
    } catch (error) {
      console.error('Unable to save the timer to local storage.', error);
    }
  }
}
