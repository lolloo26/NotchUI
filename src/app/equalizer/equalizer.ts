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
const ARC_DURATION_MS = 900;
const SWEEP_MS = 560;
const CURVE_STEPS = 10;
const THUMB_SIZE = 13;
const ARC_COLOR: readonly [number, number, number] = [125, 211, 252];
const PRESET_TRANSITION_MS = 360;
const EQUALIZER_APO_DOWNLOAD_URL =
  'https://sourceforge.net/projects/equalizerapo/files/latest/download';

interface ArcPoint {
  x: number;
  y: number;
}

interface CurveSample extends ArcPoint {
  position: number;
}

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
  private effectStartedAt = -ARC_DURATION_MS;
  private accentRgb: [number, number, number] = [176, 164, 255];
  private additive = true;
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

  protected fillFrom(index: number): string {
    const value = Math.min(0, this.bands()[index] ?? 0);
    return `${((value - BAND_MIN) / (BAND_MAX - BAND_MIN)) * 100}%`;
  }

  protected fillTo(index: number): string {
    const value = Math.max(0, this.bands()[index] ?? 0);
    return `${((value - BAND_MIN) / (BAND_MAX - BAND_MIN)) * 100}%`;
  }

  protected isAdjusted(index: number): boolean {
    return Math.abs(this.bands()[index] ?? 0) >= 0.05;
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
      this.scheduleFrame();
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
    this.refreshPalette();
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

    this.drawFrame(now);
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
    this.refreshPalette();
    this.scheduleFrame();
  }

  private refreshPalette(): void {
    const style = getComputedStyle(document.documentElement);
    const accent = this.parseChannels(style.getPropertyValue('--island-accent-rgb'));
    const text = this.parseChannels(style.getPropertyValue('--island-text-rgb'));
    if (accent) {
      this.accentRgb = accent;
    }
    this.additive = (text?.[0] ?? 255) > 128;
  }

  private parseChannels(value: string): [number, number, number] | null {
    const channels = value.trim().split(/\s+/).map(Number);
    if (channels.length !== 3 || channels.some((channel) => !Number.isFinite(channel))) {
      return null;
    }
    return [channels[0], channels[1], channels[2]];
  }

  private mixColor(ratio: number): [number, number, number] {
    const from = ARC_COLOR;
    const to = this.accentRgb;
    return [
      from[0] + (to[0] - from[0]) * ratio,
      from[1] + (to[1] - from[1]) * ratio,
      from[2] + (to[2] - from[2]) * ratio,
    ];
  }

  private rgba(color: readonly number[], alpha: number): string {
    return `rgba(${Math.round(color[0])}, ${Math.round(color[1])}, ${Math.round(color[2])}, ${Math.max(0, Math.min(1, alpha)).toFixed(3)})`;
  }

  private drawFrame(now: number): void {
    const canvas = this.arcCanvas?.nativeElement;
    const context = canvas?.getContext('2d');
    if (!canvas || !context) {
      return;
    }

    const bounds = canvas.getBoundingClientRect();
    context.clearRect(0, 0, bounds.width, bounds.height);
    const geometry = this.sliderGeometry(bounds);
    if (geometry.points.length !== EQUALIZER_BANDS.length) {
      return;
    }

    const curve = this.sampleCurve(geometry.points, bounds);
    this.drawResponse(context, curve, geometry.zeroY);

    const elapsed = now - this.effectStartedAt;
    if (elapsed >= 0 && elapsed < ARC_DURATION_MS) {
      this.drawElectricArc(context, geometry.points, curve, elapsed, now);
    }
  }

  private sampleCurve(points: ArcPoint[], bounds: DOMRect): CurveSample[] {
    const samples: CurveSample[] = [];
    const last = points.length - 1;
    for (let index = 0; index < last; index += 1) {
      const p0 = points[Math.max(0, index - 1)];
      const p1 = points[index];
      const p2 = points[index + 1];
      const p3 = points[Math.min(last, index + 2)];
      for (let step = 0; step < CURVE_STEPS; step += 1) {
        const t = step / CURVE_STEPS;
        const t2 = t * t;
        const t3 = t2 * t;
        const x =
          0.5 *
          (2 * p1.x +
            (-p0.x + p2.x) * t +
            (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2 +
            (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * t3);
        const y =
          0.5 *
          (2 * p1.y +
            (-p0.y + p2.y) * t +
            (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * t2 +
            (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * t3);
        samples.push({
          x,
          y: Math.max(2, Math.min(bounds.height - 2, y)),
          position: index + t,
        });
      }
    }
    samples.push({ x: points[last].x, y: points[last].y, position: last });
    return samples;
  }

  private drawResponse(
    context: CanvasRenderingContext2D,
    curve: CurveSample[],
    zeroY: number,
  ): void {
    if (curve.length < 2) {
      return;
    }

    const first = curve[0];
    const last = curve[curve.length - 1];
    const stroke = context.createLinearGradient(first.x, 0, last.x, 0);
    const fill = context.createLinearGradient(first.x, 0, last.x, 0);
    for (let stop = 0; stop <= 4; stop += 1) {
      const ratio = stop / 4;
      const color = this.mixColor(ratio);
      stroke.addColorStop(ratio, this.rgba(color, 0.55));
      fill.addColorStop(ratio, this.rgba(color, 0.14));
    }

    context.save();
    context.lineCap = 'round';
    context.lineJoin = 'round';
    context.beginPath();
    context.moveTo(first.x, zeroY);
    for (const sample of curve) {
      context.lineTo(sample.x, sample.y);
    }
    context.lineTo(last.x, zeroY);
    context.closePath();
    context.fillStyle = fill;
    context.fill();

    context.beginPath();
    context.moveTo(first.x, first.y);
    for (const sample of curve) {
      context.lineTo(sample.x, sample.y);
    }
    context.strokeStyle = stroke;
    context.lineWidth = 1.6;
    context.stroke();
    context.restore();
  }

  private drawElectricArc(
    context: CanvasRenderingContext2D,
    points: ArcPoint[],
    curve: CurveSample[],
    elapsed: number,
    now: number,
  ): void {
    const sweep = Math.min(1, elapsed / SWEEP_MS);
    const linearFade =
      elapsed <= SWEEP_MS ? 1 : 1 - (elapsed - SWEEP_MS) / (ARC_DURATION_MS - SWEEP_MS);
    const fade = linearFade * linearFade * (3 - 2 * linearFade);
    const jitter = 2.6 * fade;
    const first = curve[0];
    const last = curve[curve.length - 1];
    const path = this.jitterPath(curve, now, jitter);

    context.save();
    context.globalCompositeOperation = this.additive ? 'lighter' : 'source-over';
    context.lineCap = 'round';
    context.lineJoin = 'round';

    const pulseAt = (ratio: number): number => Math.exp(-(((ratio - sweep) / 0.16) ** 2));
    const glow = context.createLinearGradient(first.x, 0, last.x, 0);
    const body = context.createLinearGradient(first.x, 0, last.x, 0);
    const core = context.createLinearGradient(first.x, 0, last.x, 0);
    for (let stop = 0; stop <= 16; stop += 1) {
      const ratio = stop / 16;
      const pulse = pulseAt(ratio);
      const color = this.mixColor(ratio);
      glow.addColorStop(ratio, this.rgba(color, (0.16 + 0.34 * pulse) * fade));
      body.addColorStop(ratio, this.rgba(color, (0.55 + 0.45 * pulse) * fade));
      core.addColorStop(ratio, this.rgba([255, 255, 255], (0.5 + 0.5 * pulse) * fade));
    }

    this.strokePath(context, path, glow, 11);
    this.strokePath(context, path, body, 3.6);
    this.strokePath(context, path, core, 1.3);

    const headIndex = Math.min(curve.length - 1, Math.round(sweep * (curve.length - 1)));
    const head = path[headIndex];
    const halo = context.createRadialGradient(head.x, head.y, 0, head.x, head.y, 24);
    halo.addColorStop(0, this.rgba([255, 255, 255], 0.95 * fade));
    halo.addColorStop(0.25, this.rgba(ARC_COLOR, 0.55 * fade));
    halo.addColorStop(1, this.rgba(ARC_COLOR, 0));
    context.fillStyle = halo;
    context.fillRect(head.x - 24, head.y - 24, 48, 48);

    for (let index = 0; index < points.length; index += 1) {
      const distance = Math.abs(index - sweep * (points.length - 1));
      const intensity = Math.max(0, 1 - distance * 1.2) * fade;
      if (intensity > 0) {
        this.drawKnobGlow(context, points[index], intensity);
        this.drawSparks(context, points[index], index, intensity);
      }
    }
    context.restore();
  }

  private jitterPath(curve: CurveSample[], now: number, jitter: number): ArcPoint[] {
    return curve.map((sample, index) => {
      const previous = curve[Math.max(0, index - 1)];
      const next = curve[Math.min(curve.length - 1, index + 1)];
      const dx = next.x - previous.x;
      const dy = next.y - previous.y;
      const length = Math.hypot(dx, dy) || 1;
      const fraction = sample.position - Math.floor(sample.position);
      const taper = Math.sin(Math.PI * fraction) ** 0.6;
      const wave =
        Math.sin(sample.position * 29 + now * 0.028) * 0.65 +
        Math.sin(sample.position * 57 - now * 0.019) * 0.35;
      const offset = wave * jitter * taper;
      return { x: sample.x + (-dy / length) * offset, y: sample.y + (dx / length) * offset };
    });
  }

  private strokePath(
    context: CanvasRenderingContext2D,
    path: ArcPoint[],
    style: CanvasGradient,
    width: number,
  ): void {
    context.beginPath();
    context.moveTo(path[0].x, path[0].y);
    for (let index = 1; index < path.length; index += 1) {
      context.lineTo(path[index].x, path[index].y);
    }
    context.strokeStyle = style;
    context.lineWidth = width;
    context.stroke();
  }

  private drawKnobGlow(
    context: CanvasRenderingContext2D,
    point: ArcPoint,
    intensity: number,
  ): void {
    const glow = context.createRadialGradient(point.x, point.y, 0, point.x, point.y, 16);
    glow.addColorStop(0, this.rgba([255, 255, 255], 0.75 * intensity));
    glow.addColorStop(0.3, this.rgba(ARC_COLOR, 0.5 * intensity));
    glow.addColorStop(1, this.rgba(ARC_COLOR, 0));
    context.fillStyle = glow;
    context.fillRect(point.x - 16, point.y - 16, 32, 32);

    context.beginPath();
    context.arc(point.x, point.y, 8 + (1 - intensity) * 7, 0, Math.PI * 2);
    context.strokeStyle = this.rgba(ARC_COLOR, 0.45 * intensity);
    context.lineWidth = 1;
    context.stroke();
  }

  private drawSparks(
    context: CanvasRenderingContext2D,
    point: ArcPoint,
    index: number,
    intensity: number,
  ): void {
    for (let spark = 0; spark < 3; spark += 1) {
      const seed = Math.sin(index * 12.9898 + spark * 78.233) * 43758.5453;
      const angle = (seed - Math.floor(seed)) * Math.PI * 2;
      const distance = 4 + (1 - intensity) * 16 + spark * 2;
      context.beginPath();
      context.arc(
        point.x + Math.cos(angle) * distance,
        point.y + Math.sin(angle) * distance,
        1.1,
        0,
        Math.PI * 2,
      );
      context.fillStyle = this.rgba([255, 255, 255], 0.85 * intensity);
      context.fill();
    }
  }

  private sliderGeometry(canvasBounds: DOMRect): { points: ArcPoint[]; zeroY: number } {
    const canvas = this.arcCanvas?.nativeElement;
    const sliders = canvas?.parentElement?.querySelectorAll<HTMLInputElement>('.eq-band__input');
    if (!sliders || sliders.length !== EQUALIZER_BANDS.length) {
      return { points: [], zeroY: 0 };
    }

    const points = [...sliders].map((slider, index) => {
      const bounds = slider.getBoundingClientRect();
      const value = this.bands()[index] ?? 0;
      const rangeHeight = Math.max(0, bounds.height - THUMB_SIZE);
      const progress = (BAND_MAX - value) / (BAND_MAX - BAND_MIN);
      return {
        x: bounds.left - canvasBounds.left + bounds.width / 2,
        y: bounds.top - canvasBounds.top + THUMB_SIZE / 2 + rangeHeight * progress,
      };
    });
    const reference = sliders[0].getBoundingClientRect();
    const zeroY =
      reference.top -
      canvasBounds.top +
      THUMB_SIZE / 2 +
      Math.max(0, reference.height - THUMB_SIZE) / 2;
    return { points, zeroY };
  }

  private sameBands(first: readonly number[], second: readonly number[]): boolean {
    return (
      first.length === second.length &&
      first.every((value, index) => Math.abs(value - (second[index] ?? value)) < 0.051)
    );
  }
}
