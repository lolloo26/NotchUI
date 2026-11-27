import {
  AfterViewInit,
  Component,
  DestroyRef,
  ElementRef,
  NgZone,
  ViewChild,
  effect,
  inject,
  output,
  signal,
  untracked,
} from '@angular/core';
import {
  EQUALIZER_BANDS,
  EQUALIZER_PRESETS,
  EqualizerName,
  EqualizerPreset,
  EqualizerState,
  IslandSocketService,
} from '../services/island-socket.service';
import { open } from '@tauri-apps/plugin-shell';

const INITIAL_BANDS = EQUALIZER_PRESETS[0].bands_db;
const BAND_MIN = -12;
const BAND_MAX = 12;
const ARC_DURATION_MS = 760;
const PRESET_TRANSITION_MS = 360;
const EQUALIZER_APO_DOWNLOAD_URL =
  'https://sourceforge.net/projects/equalizerapo/files/latest/download';

@Component({
  selector: 'app-equalizer',
  templateUrl: './equalizer.html',
})
export class Equalizer implements AfterViewInit {
  @ViewChild('arcCanvas') private arcCanvas?: ElementRef<HTMLCanvasElement>;

  readonly close = output<void>();
  protected readonly socket = inject(IslandSocketService);
  protected readonly presets = EQUALIZER_PRESETS;
  protected readonly bandsInfo = EQUALIZER_BANDS;
  protected readonly bands = signal<number[]>([...INITIAL_BANDS]);
  protected readonly selectedPreset = signal<EqualizerName>('Flat');
  protected readonly saved = signal(true);
  protected readonly apoInstalled = signal(false);
  protected readonly apoError = signal<string | null>(null);
  protected readonly apoDownloadError = signal<string | null>(null);

  private readonly destroyRef = inject(DestroyRef);
  private readonly zone = inject(NgZone);
  private readonly syncStateEffect = effect(() => {
    const state = this.socket.equalizer();
    if (state) {
      this.applyServerState(state);
    }
  });
  private readonly reconnectEffect = effect(() => {
    if (this.socket.status() === 'connected') {
      this.sendPendingCommand();
    }
  });

  private resizeObserver: ResizeObserver | null = null;
  private frameId = 0;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private transition: { from: number[]; to: number[]; startedAt: number } | null = null;
  private pendingBands: number[] | null = null;
  private pendingPreset: EqualizerPreset | null = null;
  private pendingCommand: 'preset' | 'bands' | null = null;
  private effectStartedAt = 0;
  private viewReady = false;
  private receivedInitialState = false;

  constructor() {
    this.destroyRef.onDestroy(() => {
      if (this.frameId) {
        cancelAnimationFrame(this.frameId);
      }
      if (this.saveTimer !== null) {
        clearTimeout(this.saveTimer);
      }
      this.resizeObserver?.disconnect();
    });
  }

  ngAfterViewInit(): void {
    this.viewReady = true;
    const canvas = this.arcCanvas?.nativeElement;
    if (!canvas) {
      return;
    }

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.resizeCanvas());
      this.resizeObserver.observe(canvas.parentElement ?? canvas);
    }
    this.resizeCanvas();
  }

  protected formatDb(value: number): string {
    const rounded = Number(value.toFixed(1));
    return `${rounded > 0 ? '+' : ''}${rounded.toFixed(1)}`;
  }

  protected fillPercent(index: number): string {
    const value = this.bands()[index] ?? 0;
    return `${((value - BAND_MIN) / (BAND_MAX - BAND_MIN)) * 100}%`;
  }

  protected applyPreset(preset: { name: EqualizerPreset; bands_db: readonly number[] }): void {
    const target = [...preset.bands_db];
    this.selectedPreset.set(preset.name);
    this.saved.set(false);
    this.pendingBands = target;
    this.pendingPreset = preset.name;
    this.pendingCommand = 'preset';
    this.animateTo(target);
    this.sendPendingCommand();
  }

  protected changeBand(index: number, event: Event): void {
    const input = event.currentTarget;
    if (!(input instanceof HTMLInputElement)) {
      return;
    }

    const next = [...this.bands()];
    next[index] = Math.max(BAND_MIN, Math.min(BAND_MAX, input.valueAsNumber));
    this.bands.set(next);
    this.selectedPreset.set('Custom');
    this.saved.set(false);
    this.pendingBands = next;
    this.pendingPreset = null;
    this.pendingCommand = 'bands';
    this.transition = null;
    this.startArc();
    this.scheduleBandSave();
  }

  protected statusTooltip(): string | null {
    if (!this.apoInstalled()) {
      return 'Valori salvati localmente; Equalizer APO non rilevato.';
    }
    return this.apoError();
  }

  protected async downloadEqualizerApo(): Promise<void> {
    this.apoDownloadError.set(null);
    try {
      await open(EQUALIZER_APO_DOWNLOAD_URL);
    } catch {
      this.apoDownloadError.set(
        'Impossibile aprire il browser. Visita equalizerapo.com/download.html.',
      );
    }
  }

  private applyServerState(state: EqualizerState): void {
    this.saved.set(state.saved);
    this.apoInstalled.set(state.apo_installed);
    this.apoError.set(state.apo_error);

    if (!this.receivedInitialState) {
      this.receivedInitialState = true;
      this.selectedPreset.set(state.preset);
      this.bands.set([...state.bands_db]);
      return;
    }

    const pending = this.pendingBands;
    if (pending) {
      if (this.sameBands(state.bands_db, pending)) {
        this.pendingBands = null;
        this.pendingPreset = null;
        this.pendingCommand = null;
        if (this.saveTimer !== null) {
          clearTimeout(this.saveTimer);
          this.saveTimer = null;
        }
        this.selectedPreset.set(state.preset);
        return;
      }
      return;
    }

    const currentBands = untracked(() => this.bands());
    this.selectedPreset.set(state.preset);
    if (!this.sameBands(state.bands_db, currentBands)) {
      this.animateTo(state.bands_db);
    }
  }

  private scheduleBandSave(): void {
    if (this.saveTimer !== null) {
      clearTimeout(this.saveTimer);
    }
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.sendPendingCommand();
    }, 100);
  }

  private sendPendingCommand(): void {
    if (this.saveTimer !== null || !this.pendingCommand) {
      return;
    }

    if (this.pendingCommand === 'preset' && this.pendingPreset) {
      this.socket.sendEqualizerPreset(this.pendingPreset);
    } else if (this.pendingBands) {
      this.socket.sendEqualizerBands(this.pendingBands);
    }
  }

  private animateTo(target: number[]): void {
    this.transition = {
      from: [...this.bands()],
      to: [...target],
      startedAt: performance.now(),
    };
    this.startArc();
  }

  private startArc(): void {
    this.effectStartedAt = performance.now();
    if (this.frameId) {
      cancelAnimationFrame(this.frameId);
      this.frameId = 0;
    }
    this.scheduleFrame();
  }

  private scheduleFrame(): void {
    if (!this.frameId) {
      this.frameId = this.zone.runOutsideAngular(() => requestAnimationFrame(this.renderFrame));
    }
  }

  private readonly renderFrame = (now: number): void => {
    this.frameId = 0;
    const transition = this.transition;
    if (transition) {
      const progress = Math.min(1, (now - transition.startedAt) / PRESET_TRANSITION_MS);
      const eased = 1 - (1 - progress) ** 3;
      const next = transition.from.map(
        (value, index) => value + ((transition.to[index] ?? value) - value) * eased,
      );
      this.zone.run(() => this.bands.set(next));
      if (progress === 1) {
        this.transition = null;
      }
    }

    this.drawArc(now);
    if (this.transition || now - this.effectStartedAt < ARC_DURATION_MS) {
      this.scheduleFrame();
    }
  };

  private resizeCanvas(): void {
    const canvas = this.arcCanvas?.nativeElement;
    if (!canvas) {
      return;
    }

    const bounds = canvas.getBoundingClientRect();
    const scale = window.devicePixelRatio || 1;
    canvas.width = Math.max(1, Math.round(bounds.width * scale));
    canvas.height = Math.max(1, Math.round(bounds.height * scale));
    const context = canvas.getContext('2d');
    context?.setTransform(scale, 0, 0, scale, 0, 0);
  }

  private drawArc(now: number): void {
    const canvas = this.arcCanvas?.nativeElement;
    const context = canvas?.getContext('2d');
    if (!canvas || !context || now - this.effectStartedAt >= ARC_DURATION_MS) {
      if (canvas && context) {
        const bounds = canvas.getBoundingClientRect();
        context.clearRect(0, 0, bounds.width, bounds.height);
      }
      return;
    }

    const bounds = canvas.getBoundingClientRect();
    const points = this.sliderPoints(bounds);
    if (points.length !== EQUALIZER_BANDS.length) {
      return;
    }

    const elapsed = Math.max(0, now - this.effectStartedAt);
    const sweep = Math.min(1, elapsed / 480);
    const fade = elapsed <= 480 ? 1 : 1 - (elapsed - 480) / (ARC_DURATION_MS - 480);
    const jitter = 1.8 * fade;
    context.clearRect(0, 0, bounds.width, bounds.height);
    context.save();
    context.globalAlpha = fade;
    context.lineCap = 'round';
    context.lineJoin = 'round';
    this.traceArc(context, points, now, jitter);

    context.strokeStyle = '#7dd3fc';
    context.lineWidth = 4;
    context.shadowColor = '#60a5fa';
    context.shadowBlur = 15;
    context.stroke();

    context.strokeStyle = 'rgba(255, 255, 255, 0.96)';
    context.lineWidth = 1.35;
    context.shadowColor = '#bae6fd';
    context.shadowBlur = 7;
    context.stroke();

    const glow = this.pointAlongArc(points, sweep);
    const halo = context.createRadialGradient(glow.x, glow.y, 0, glow.x, glow.y, 20);
    halo.addColorStop(0, 'rgba(255, 255, 255, 0.92)');
    halo.addColorStop(0.25, 'rgba(125, 211, 252, 0.52)');
    halo.addColorStop(1, 'rgba(96, 165, 250, 0)');
    context.fillStyle = halo;
    context.fillRect(glow.x - 20, glow.y - 20, 40, 40);

    for (let index = 0; index < points.length; index += 1) {
      const distance = Math.abs(index - sweep * (points.length - 1));
      const intensity = Math.max(0, 1 - distance * 1.4);
      if (intensity > 0) {
        this.drawKnobGlow(context, points[index], intensity);
      }
    }
    context.restore();
  }

  private traceArc(
    context: CanvasRenderingContext2D,
    points: Array<{ x: number; y: number }>,
    now: number,
    jitter: number,
  ): void {
    context.beginPath();
    context.moveTo(points[0].x, points[0].y);
    for (let index = 0; index < points.length - 1; index += 1) {
      const from = points[index];
      const to = points[index + 1];
      const dx = to.x - from.x;
      const dy = to.y - from.y;
      const length = Math.hypot(dx, dy) || 1;
      const normalX = -dy / length;
      const normalY = dx / length;

      for (let step = 1; step <= 5; step += 1) {
        const ratio = step / 5;
        const wave =
          Math.sin((index + ratio) * 29 + now * 0.028) * 0.65 +
          Math.sin((index + ratio) * 57 - now * 0.019) * 0.35;
        context.lineTo(
          from.x + dx * ratio + normalX * wave * jitter,
          from.y + dy * ratio + normalY * wave * jitter,
        );
      }
    }
  }

  private drawKnobGlow(
    context: CanvasRenderingContext2D,
    point: { x: number; y: number },
    intensity: number,
  ): void {
    const glow = context.createRadialGradient(point.x, point.y, 0, point.x, point.y, 14);
    glow.addColorStop(0, `rgba(255, 255, 255, ${0.72 * intensity})`);
    glow.addColorStop(0.3, `rgba(125, 211, 252, ${0.48 * intensity})`);
    glow.addColorStop(1, 'rgba(96, 165, 250, 0)');
    context.fillStyle = glow;
    context.fillRect(point.x - 14, point.y - 14, 28, 28);
  }

  private sliderPoints(canvasBounds: DOMRect): Array<{ x: number; y: number }> {
    const canvas = this.arcCanvas?.nativeElement;
    const sliders = canvas?.parentElement?.querySelectorAll<HTMLInputElement>('.eq-band__input');
    if (!sliders || sliders.length !== EQUALIZER_BANDS.length) {
      return [];
    }

    return [...sliders].map((slider, index) => {
      const bounds = slider.getBoundingClientRect();
      const value = this.bands()[index] ?? 0;
      const rangeHeight = Math.max(0, bounds.height - 12);
      const progress = (BAND_MAX - value) / (BAND_MAX - BAND_MIN);
      return {
        x: bounds.left - canvasBounds.left + bounds.width / 2,
        y: bounds.top - canvasBounds.top + 6 + rangeHeight * progress,
      };
    });
  }

  private pointAlongArc(
    points: Array<{ x: number; y: number }>,
    progress: number,
  ): { x: number; y: number } {
    const position = progress * (points.length - 1);
    const index = Math.min(points.length - 2, Math.floor(position));
    const segmentProgress = position - index;
    const from = points[index];
    const to = points[index + 1];
    return {
      x: from.x + (to.x - from.x) * segmentProgress,
      y: from.y + (to.y - from.y) * segmentProgress,
    };
  }

  private sameBands(first: readonly number[], second: readonly number[]): boolean {
    return (
      first.length === second.length &&
      first.every((value, index) => Math.abs(value - (second[index] ?? value)) < 0.051)
    );
  }
}
