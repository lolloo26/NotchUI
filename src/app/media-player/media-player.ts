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
  untracked,
} from '@angular/core';
import {
  LyricsLine,
  LyricsState,
  MediaCommand,
  MediaState,
} from '../services/island-socket.service';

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
  readonly seek = output<number>();
  readonly openEqualizer = output<void>();

  readonly lyricsPage = signal<0 | 1>(0);
  readonly followActiveLyric = signal(false);
  readonly dragging = signal(false);
  readonly seekDragging = signal(false);
  readonly seekPositionMs = signal(0);
  readonly seekPreviewMs = signal(0);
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

    const position = this.displayedPositionMs();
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
  readonly canSeek = computed(() => {
    const media = this.media();
    return (
      this.connected() &&
      media.active &&
      media.can_seek &&
      Number.isFinite(media.duration_ms) &&
      media.duration_ms > 0
    );
  });
  readonly displayedPositionMs = computed(() =>
    this.clampPosition(this.seekDragging() ? this.seekPreviewMs() : this.seekPositionMs()),
  );
  readonly progressPercent = computed(() => {
    const duration = this.media().duration_ms;
    return duration > 0 ? (this.displayedPositionMs() / duration) * 100 : 0;
  });

  @ViewChild('lyricsViewport') private lyricsViewport?: ElementRef<HTMLElement>;
  @ViewChild('progressBar') private progressBar?: ElementRef<HTMLElement>;

  private readonly injector = inject(Injector);
  private pointerId: number | null = null;
  private seekPointerId: number | null = null;
  private currentTrack = '';
  private positionAnchorMs = 0;
  private positionAnchorTime = 0;
  private pointerStartX = 0;
  private pointerStartY = 0;
  private pointerStartPage: 0 | 1 = 0;
  private touchStartY: number | null = null;

  constructor() {
    effect((onCleanup) => {
      const media = this.media();
      const elapsedMs = this.elapsedMs();
      const track = `${media.app_id ?? ''}\u0000${media.title}\u0000${media.artist}`;

      if (this.currentTrack !== track) {
        this.currentTrack = track;
        this.seekDragging.set(false);
        this.seekPointerId = null;
        this.seekPositionMs.set(this.clampPosition(elapsedMs));
        this.seekPreviewMs.set(this.clampPosition(elapsedMs));
      }

      this.positionAnchorMs = this.clampPosition(elapsedMs);
      this.positionAnchorTime = performance.now();
      let frame = 0;

      const updatePosition = (): void => {
        const isSeeking = untracked(() => this.seekDragging());
        const nextPosition = isSeeking
          ? this.positionAnchorMs
          : media.status === 'playing'
            ? this.positionAnchorMs + performance.now() - this.positionAnchorTime
            : this.positionAnchorMs;
        if (!isSeeking) {
          this.seekPositionMs.set(this.clampPosition(nextPosition));
        }
        if (media.status === 'playing' && nextPosition < media.duration_ms) {
          frame = requestAnimationFrame(updatePosition);
        }
      };

      updatePosition();
      onCleanup(() => cancelAnimationFrame(frame));
    });

    effect(() => {
      const page = this.lyricsPage();
      const activeIndex = this.activeLineIndex();
      if (page !== 1 || activeIndex < 0 || !this.followActiveLyric()) {
        return;
      }

      afterNextRender(
        () => {
          if (this.lyricsPage() === 1 && this.followActiveLyric()) {
            this.scrollToActiveLyric();
          }
        },
        { injector: this.injector },
      );
    });
  }

  formatPlaybackTime(milliseconds: number): string {
    const totalSeconds = Math.floor(this.clampPosition(milliseconds) / 1_000);
    const seconds = String(totalSeconds % 60).padStart(2, '0');
    const totalMinutes = Math.floor(totalSeconds / 60);
    if (totalMinutes >= 60) {
      return `${Math.floor(totalMinutes / 60)}:${String(totalMinutes % 60).padStart(2, '0')}:${seconds}`;
    }
    return `${totalMinutes}:${seconds}`;
  }

  isLyricSeekable(line: LyricsLine): boolean {
    return (
      this.lyrics().synced &&
      line.text.trim().length > 0 &&
      Number.isFinite(line.time_ms) &&
      line.time_ms >= 0 &&
      this.canSeek()
    );
  }

  seekToLyric(line: LyricsLine): void {
    if (!this.isLyricSeekable(line)) {
      return;
    }

    this.followActiveLyric.set(true);
    const position = this.clampPosition(line.time_ms);
    this.seekPositionMs.set(position);
    this.seekPreviewMs.set(position);
    this.positionAnchorMs = position;
    this.positionAnchorTime = performance.now();
    this.seek.emit(position);
  }

  onLyricKeydown(event: KeyboardEvent, line: LyricsLine): void {
    if (event.key !== 'Enter' && event.key !== ' ') {
      return;
    }

    event.preventDefault();
    this.seekToLyric(line);
  }

  onLyricPointerDown(event: PointerEvent, line: LyricsLine): void {
    if (this.isLyricSeekable(line)) {
      event.stopPropagation();
    }
  }

  onLyricsWheel(event: WheelEvent): void {
    if (event.deltaX !== 0 || event.deltaY !== 0) {
      this.pauseLyricsFollow();
    }
  }

  onLyricsTouchStart(event: TouchEvent): void {
    this.touchStartY = event.touches[0]?.clientY ?? null;
  }

  onLyricsTouchMove(event: TouchEvent): void {
    const touchY = event.touches[0]?.clientY;
    if (
      this.touchStartY !== null &&
      touchY !== undefined &&
      Math.abs(touchY - this.touchStartY) > 2
    ) {
      this.pauseLyricsFollow();
    }
  }

  onLyricsKeydown(event: KeyboardEvent): void {
    if (
      !event.defaultPrevented &&
      ['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', 'Home', 'End', ' '].includes(event.key)
    ) {
      this.pauseLyricsFollow();
    }
  }

  pauseLyricsFollow(): void {
    if (this.lyricsPage() === 1) {
      this.followActiveLyric.set(false);
    }
  }

  onSeekPointerDown(event: PointerEvent): void {
    event.stopPropagation();
    if (!this.canSeek() || !event.isPrimary || event.button !== 0) {
      return;
    }

    this.seekPointerId = event.pointerId;
    this.seekDragging.set(true);
    this.updateSeekPreview(event);
    this.progressBar?.nativeElement.setPointerCapture(event.pointerId);
  }

  onSeekPointerMove(event: PointerEvent): void {
    event.stopPropagation();
    if (event.pointerId === this.seekPointerId) {
      event.preventDefault();
      this.updateSeekPreview(event);
    }
  }

  onSeekPointerUp(event: PointerEvent): void {
    event.stopPropagation();
    if (event.pointerId !== this.seekPointerId) {
      return;
    }

    this.updateSeekPreview(event);
    const position = this.seekPreviewMs();
    const element = this.progressBar?.nativeElement;
    if (element?.hasPointerCapture(event.pointerId)) {
      element.releasePointerCapture(event.pointerId);
    }

    this.seekPointerId = null;
    this.seekDragging.set(false);
    this.positionAnchorMs = position;
    this.positionAnchorTime = performance.now();
    this.seekPositionMs.set(position);
    this.seek.emit(position);
  }

  onSeekPointerCancel(event: PointerEvent): void {
    event.stopPropagation();
    if (event.pointerId !== this.seekPointerId) {
      return;
    }

    this.seekPointerId = null;
    this.seekDragging.set(false);
    this.seekPreviewMs.set(this.seekPositionMs());
  }

  onSeekKeydown(event: KeyboardEvent): void {
    if (!this.canSeek()) {
      return;
    }

    let position = this.displayedPositionMs();
    switch (event.key) {
      case 'ArrowLeft':
        position -= 5_000;
        break;
      case 'ArrowRight':
        position += 5_000;
        break;
      case 'Home':
        position = 0;
        break;
      case 'End':
        position = this.media().duration_ms;
        break;
      default:
        return;
    }

    event.preventDefault();
    this.seekPositionMs.set(this.clampPosition(position));
    this.positionAnchorMs = this.seekPositionMs();
    this.positionAnchorTime = performance.now();
    this.seek.emit(this.seekPositionMs());
  }

  private updateSeekPreview(event: PointerEvent): void {
    const bar = this.progressBar?.nativeElement;
    if (!bar) {
      return;
    }

    const bounds = bar.getBoundingClientRect();
    const ratio = bounds.width > 0 ? (event.clientX - bounds.left) / bounds.width : 0;
    this.seekPreviewMs.set(this.clampPosition(ratio * this.media().duration_ms));
  }

  private clampPosition(position: number): number {
    const duration = this.media().duration_ms;
    if (!Number.isFinite(position) || !Number.isFinite(duration) || duration <= 0) {
      return 0;
    }
    return Math.max(0, Math.min(position, duration));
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
      this.selectPage(deltaX < 0 ? 1 : 0);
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
    if (page === 1) {
      this.followActiveLyric.set(true);
    }
    this.lyricsPage.set(page);
    this.dragOffset.set(0);
  }

  returnToActiveLyric(): void {
    this.followActiveLyric.set(true);
    this.scrollToActiveLyric();
  }

  scrollToActiveLyric(): void {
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
