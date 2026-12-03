import {
  Component,
  ElementRef,
  Injector,
  ViewChild,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { LyricsState, MediaCommand, MediaState } from '../services/island-socket.service';

@Component({
  selector: 'app-media-player',
  templateUrl: './media-player.html',
})
export class MediaPlayer {
  readonly media = input.required<MediaState>();
  readonly elapsedMs = input.required<number>();
  readonly connected = input.required<boolean>();
  readonly lyrics = input.required<LyricsState>();
  readonly error = input<string | null>(null);
  readonly command = output<MediaCommand>();
  readonly openEqualizer = output<void>();

  readonly statusState = computed(() => {
    if (!this.connected()) {
      return 'offline';
    }
    const media = this.media();
    return media.active ? media.status : 'idle';
  });
  readonly statusLabel = computed(() => {
    switch (this.statusState()) {
      case 'playing':
        return 'In riproduzione';
      case 'paused':
        return 'In pausa';
      case 'stopped':
        return 'Fermo';
      case 'offline':
        return 'Connessione in corso';
      default:
        return 'Niente in riproduzione';
    }
  });
  readonly progressPercent = computed(() => {
    const duration = this.media().duration_ms;
    return duration > 0 ? Math.min(100, Math.max(0, (this.elapsedMs() / duration) * 100)) : 0;
  });

  readonly lyricsPage = signal<0 | 1>(0);
  readonly dragging = signal(false);
  private readonly dragOffset = signal(0);
  readonly carouselTransform = computed(() => {
    const baseOffset = this.lyricsPage() === 0 ? 0 : -50;
    return `translate3d(calc(${baseOffset}% + ${this.dragOffset()}px), 0, 0)`;
  });
  readonly activeLineIndex = computed(() => {
    const lyrics = this.lyrics();
    if (!lyrics.synced || !lyrics.lines.length) {
      return -1;
    }

    const position = Math.max(0, this.elapsedMs());
    let low = 0;
    let high = lyrics.lines.length - 1;
    let activeIndex = -1;

    while (low <= high) {
      const middle = Math.floor((low + high) / 2);
      if (lyrics.lines[middle].time_ms <= position) {
        activeIndex = middle;
        low = middle + 1;
      } else {
        high = middle - 1;
      }
    }
    return activeIndex;
  });

  @ViewChild('lyricsViewport') private lyricsViewport?: ElementRef<HTMLElement>;

  private readonly injector = inject(Injector);
  private pointerId: number | null = null;
  private pointerStartX = 0;
  private pointerStartY = 0;
  private pointerStartPage: 0 | 1 = 0;

  formatTime(milliseconds: number): string {
    const totalSeconds = Math.floor(Math.max(0, milliseconds) / 1_000);
    const seconds = String(totalSeconds % 60).padStart(2, '0');
    const totalMinutes = Math.floor(totalSeconds / 60);
    if (totalMinutes >= 60) {
      const minutes = String(totalMinutes % 60).padStart(2, '0');
      return `${Math.floor(totalMinutes / 60)}:${minutes}:${seconds}`;
    }
    return `${totalMinutes}:${seconds}`;
  }

  constructor() {
    effect(() => {
      const page = this.lyricsPage();
      const activeIndex = this.activeLineIndex();
      if (page !== 1 || activeIndex < 0) {
        return;
      }

      afterNextRender(() => this.centerActiveLyric(), {
        injector: this.injector,
      });
    });
  }

  onPointerDown(event: PointerEvent): void {
    event.stopPropagation();
    if (!event.isPrimary || event.button !== 0) {
      return;
    }
    if (event.target instanceof Element && event.target.closest('button')) {
      return;
    }

    this.pointerId = event.pointerId;
    this.pointerStartX = event.clientX;
    this.pointerStartY = event.clientY;
    this.pointerStartPage = this.lyricsPage();
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  }

  onPointerMove(event: PointerEvent): void {
    event.stopPropagation();
    if (event.pointerId !== this.pointerId) {
      return;
    }

    const deltaX = event.clientX - this.pointerStartX;
    const deltaY = event.clientY - this.pointerStartY;
    if (Math.abs(deltaX) < 8 || Math.abs(deltaX) <= Math.abs(deltaY)) {
      return;
    }

    this.dragging.set(true);
    event.preventDefault();
    const width = (event.currentTarget as HTMLElement).clientWidth;
    const baseOffset = this.pointerStartPage === 0 ? 0 : -width;
    const nextOffset = Math.min(0, Math.max(-width, baseOffset + deltaX));
    this.dragOffset.set(nextOffset - baseOffset);
  }

  onPointerUp(event: PointerEvent): void {
    event.stopPropagation();
    if (event.pointerId !== this.pointerId) {
      return;
    }

    const deltaX = event.clientX - this.pointerStartX;
    const width = (event.currentTarget as HTMLElement).clientWidth;
    const didSwipe = this.dragging() && Math.abs(deltaX) >= Math.max(32, width * 0.15);
    this.pointerId = null;

    const target = event.currentTarget as HTMLElement;
    if (target.hasPointerCapture(event.pointerId)) {
      target.releasePointerCapture(event.pointerId);
    }

    if (didSwipe) {
      this.lyricsPage.set(deltaX < 0 ? 1 : 0);
    }
    this.dragging.set(false);
    this.dragOffset.set(0);
  }

  onPointerCancel(event: PointerEvent): void {
    event.stopPropagation();
    if (event.pointerId !== this.pointerId) {
      return;
    }

    this.pointerId = null;
    this.dragging.set(false);
    this.dragOffset.set(0);
  }

  selectPage(page: 0 | 1): void {
    this.lyricsPage.set(page);
    this.dragOffset.set(0);
  }

  private centerActiveLyric(): void {
    const viewport = this.lyricsViewport?.nativeElement;
    const activeLine = viewport?.querySelector<HTMLElement>('.lyrics-line--active');
    if (!viewport || !activeLine) {
      return;
    }

    const targetScroll =
      activeLine.offsetTop + activeLine.offsetHeight / 2 - viewport.clientHeight / 2;
    viewport.scrollTo({ top: Math.max(0, targetScroll), behavior: 'smooth' });
  }
}
