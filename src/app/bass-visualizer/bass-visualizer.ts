import { DOCUMENT } from '@angular/common';
import {
  AfterViewInit,
  Component,
  ElementRef,
  Input,
  OnChanges,
  OnDestroy,
  inject,
} from '@angular/core';
import { BassLevel, IslandSocketService } from '../services/island-socket.service';

interface BassPulse {
  startedAt: number;
  strength: number;
}

@Component({
  selector: 'app-bass-visualizer',
  template: '<canvas aria-hidden="true"></canvas>',
  styles: [
    `
      :host {
        position: absolute;
        z-index: 2;
        inset: 0;
        pointer-events: none;
      }

      canvas {
        display: block;
        width: 100%;
        height: 100%;
        pointer-events: none;
      }
    `,
  ],
})
export class BassVisualizer implements AfterViewInit, OnChanges, OnDestroy {
  @Input() enabled = false;
  @Input() expanded = false;
  @Input() visible = true;

  private readonly document = inject(DOCUMENT);
  private readonly host = inject(ElementRef<HTMLElement>);
  private readonly socket = inject(IslandSocketService);
  private stage: HTMLElement | null = null;
  private island: HTMLElement | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private context: CanvasRenderingContext2D | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private motionQuery: MediaQueryList | null = null;
  private removeBassListener: (() => void) | null = null;
  private frameRequest: number | null = null;
  private initialized = false;
  private active = false;
  private readonly pulses: BassPulse[] = [];

  private readonly onMotionPreferenceChanged = (): void => {
    this.updateActivation();
  };

  ngAfterViewInit(): void {
    this.stage = this.host.nativeElement.parentElement;
    this.island = this.stage?.querySelector<HTMLElement>('.island') ?? null;
    this.canvas = this.host.nativeElement.querySelector('canvas');
    this.context = this.canvas?.getContext('2d') ?? null;
    if (!this.stage || !this.island || !this.canvas || !this.context) {
      console.error('Unable to initialize the bass visualizer canvas.');
      return;
    }

    this.resizeObserver = new ResizeObserver(() => this.resizeCanvas());
    this.resizeObserver.observe(this.stage);
    this.resizeObserver.observe(this.island);
    this.motionQuery = this.document.defaultView?.matchMedia(
      '(prefers-reduced-motion: reduce)',
    ) ?? null;
    this.motionQuery?.addEventListener('change', this.onMotionPreferenceChanged);
    this.removeBassListener = this.socket.setBassLevelHandler((state) => this.onBassLevel(state));
    this.initialized = true;
    this.resizeCanvas();
    this.updateActivation();
  }

  ngOnChanges(): void {
    if (this.initialized) {
      this.updateActivation();
    }
  }

  ngOnDestroy(): void {
    this.socket.setBassSubscription(false);
    this.removeBassListener?.();
    this.resizeObserver?.disconnect();
    this.motionQuery?.removeEventListener('change', this.onMotionPreferenceChanged);
    this.cancelFrames();
    this.clearCanvas();
  }

  private updateActivation(): void {
    const shouldBeActive =
      this.enabled &&
      this.visible &&
      !this.expanded &&
      this.motionQuery?.matches !== true;
    if (this.active === shouldBeActive) {
      return;
    }

    this.active = shouldBeActive;
    this.socket.setBassSubscription(shouldBeActive);
    if (!shouldBeActive) {
      this.pulses.length = 0;
      this.cancelFrames();
      this.clearCanvas();
    }
  }

  private onBassLevel(state: BassLevel): void {
    if (!this.active || !state.beat) {
      return;
    }
    this.pulses.push({
      startedAt: this.document.defaultView?.performance.now() ?? performance.now(),
      strength: Math.max(0, Math.min(1, state.level)),
    });
    this.requestFrame();
  }

  private resizeCanvas(): void {
    if (!this.canvas || !this.context || !this.stage) {
      return;
    }
    const bounds = this.stage.getBoundingClientRect();
    const pixelRatio = this.document.defaultView?.devicePixelRatio ?? 1;
    const width = Math.max(1, Math.round(bounds.width * pixelRatio));
    const height = Math.max(1, Math.round(bounds.height * pixelRatio));
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
      this.context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    }
    if (this.pulses.length > 0) {
      this.requestFrame();
    }
  }

  private requestFrame(): void {
    const window = this.document.defaultView;
    if (!this.active || this.frameRequest !== null || !window) {
      return;
    }
    this.frameRequest = window.requestAnimationFrame((timestamp) => this.drawFrame(timestamp));
  }

  private drawFrame(timestamp: number): void {
    this.frameRequest = null;
    if (!this.active || !this.context || !this.canvas || !this.stage || !this.island) {
      this.clearCanvas();
      return;
    }

    const bounds = this.stage.getBoundingClientRect();
    const pixelRatio = this.document.defaultView?.devicePixelRatio ?? 1;
    this.context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    this.context.clearRect(0, 0, bounds.width, bounds.height);
    this.pulses.splice(
      0,
      this.pulses.length,
      ...this.pulses.filter((pulse) => timestamp - pulse.startedAt < 420),
    );

    const islandBounds = this.island.getBoundingClientRect();
    const stageLeft = bounds.left;
    const stageTop = bounds.top;
    const left = islandBounds.left - stageLeft;
    const right = islandBounds.right - stageLeft;
    const top = islandBounds.top - stageTop;
    const bottom = islandBounds.bottom - stageTop;
    const accent = getComputedStyle(this.stage).getPropertyValue('--island-accent-rgb').trim();
    const cornerRadius = Math.min(
      Number.parseFloat(getComputedStyle(this.island).borderTopLeftRadius) || 0,
      (right - left) / 2,
      (bottom - top) / 2,
    );
    const horizontalSegments = Math.max(2, Math.ceil((right - left - 2 * cornerRadius) / 36));
    const verticalSegments = Math.max(2, Math.ceil((bottom - top - 2 * cornerRadius) / 36));

    for (const pulse of this.pulses) {
      const progress = Math.max(0, Math.min(1, (timestamp - pulse.startedAt) / 420));
      const envelope = Math.sin(Math.PI * progress);
      const amplitude = (2 + 4 * pulse.strength) * envelope;
      const phase = progress * Math.PI * 4;
      this.context.lineWidth = 1.2;
      this.context.strokeStyle = `rgb(${accent} / ${0.55 * envelope})`;
      this.context.shadowColor = `rgb(${accent} / ${0.35 * envelope})`;
      this.context.shadowBlur = (2 + 4 * pulse.strength) * envelope;
      this.context.beginPath();
      this.context.moveTo(left + cornerRadius, top);
      this.traceEdge(
        this.context,
        left + cornerRadius,
        top,
        right - cornerRadius,
        top,
        0,
        -1,
        horizontalSegments,
        amplitude,
        phase,
      );
      this.context.quadraticCurveTo(right, top, right, top + cornerRadius);
      this.traceEdge(
        this.context,
        right,
        top + cornerRadius,
        right,
        bottom - cornerRadius,
        1,
        0,
        verticalSegments,
        amplitude,
        phase + 1.4,
      );
      this.context.quadraticCurveTo(right, bottom, right - cornerRadius, bottom);
      this.traceEdge(
        this.context,
        right - cornerRadius,
        bottom,
        left + cornerRadius,
        bottom,
        0,
        1,
        horizontalSegments,
        amplitude,
        phase + 2.8,
      );
      this.context.quadraticCurveTo(left, bottom, left, bottom - cornerRadius);
      this.traceEdge(
        this.context,
        left,
        bottom - cornerRadius,
        left,
        top + cornerRadius,
        -1,
        0,
        verticalSegments,
        amplitude,
        phase + 4.2,
      );
      this.context.quadraticCurveTo(left, top, left + cornerRadius, top);
      this.context.closePath();
      this.context.stroke();
    }
    this.context.shadowBlur = 0;

    if (this.pulses.length > 0) {
      this.requestFrame();
    } else {
      this.clearCanvas();
    }
  }

  private traceEdge(
    context: CanvasRenderingContext2D,
    startX: number,
    startY: number,
    endX: number,
    endY: number,
    normalX: number,
    normalY: number,
    segments: number,
    amplitude: number,
    phase: number,
  ): void {
    for (let index = 0; index < segments; index += 1) {
      const segmentStart = index / segments;
      const segmentEnd = (index + 1) / segments;
      const nextX = startX + (endX - startX) * segmentEnd;
      const nextY = startY + (endY - startY) * segmentEnd;
      const midpointX = startX + (endX - startX) * (segmentStart + segmentEnd) / 2;
      const midpointY = startY + (endY - startY) * (segmentStart + segmentEnd) / 2;
      const displacement = Math.sin(phase + index * 0.9) * amplitude;
      context.quadraticCurveTo(
        midpointX + normalX * displacement,
        midpointY + normalY * displacement,
        nextX,
        nextY,
      );
    }
  }

  private cancelFrames(): void {
    const window = this.document.defaultView;
    if (this.frameRequest !== null) {
      window?.cancelAnimationFrame(this.frameRequest);
      this.frameRequest = null;
    }
  }

  private clearCanvas(): void {
    if (!this.context || !this.canvas) {
      return;
    }
    this.context.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }
}
