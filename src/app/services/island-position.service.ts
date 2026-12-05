import { DOCUMENT } from '@angular/common';
import { DestroyRef, Injectable, NgZone, inject, signal } from '@angular/core';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';

interface IslandPosition {
  x: number;
  y: number;
}

export interface IslandMonitor {
  id: string;
  name: string | null;
  x: number;
  y: number;
  width: number;
  height: number;
  scaleFactor: number;
}

const POSITION_STORAGE_KEY = 'notchui.islandPosition';
const LOCK_STORAGE_KEY = 'notchui.positionLocked';

function isPosition(value: unknown): value is IslandPosition {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  return (
    'x' in value && 'y' in value && Number.isInteger(value['x']) && Number.isInteger(value['y'])
  );
}

function readStoredPosition(document: Document): IslandPosition | null {
  try {
    const raw = document.defaultView?.localStorage.getItem(POSITION_STORAGE_KEY);
    if (!raw) {
      return null;
    }

    const value: unknown = JSON.parse(raw);
    if (!isPosition(value)) {
      throw new TypeError('Stored island position must contain integer x and y values.');
    }
    return { x: value.x, y: value.y };
  } catch (error) {
    console.warn('Unable to load the saved island position.', error);
    return null;
  }
}

function readStoredLock(document: Document): boolean {
  try {
    return document.defaultView?.localStorage.getItem(LOCK_STORAGE_KEY) === 'true';
  } catch (error) {
    console.warn('Unable to load the saved position lock.', error);
    return false;
  }
}

@Injectable({ providedIn: 'root' })
export class IslandPositionService {
  private readonly document = inject(DOCUMENT);
  private readonly destroyRef = inject(DestroyRef);
  private readonly zone = inject(NgZone);
  private readonly positionState = signal<IslandPosition | null>(readStoredPosition(this.document));
  private readonly lockState = signal(readStoredLock(this.document));
  private unlistenMoved?: () => void;
  private unlistenDragging?: () => void;
  private persistTimer?: ReturnType<typeof setTimeout>;
  private hideOnFullscreenApplied?: boolean;
  private hideOnFullscreenRequested?: boolean;
  private hideOnFullscreenRequestSequence = 0;
  private hideOnMaximizedApplied?: boolean;
  private hideOnMaximizedRequested?: boolean;
  private hideOnMaximizedRequestSequence = 0;
  private initialized = false;
  private dragging = false;
  private pointerReleased = false;

  readonly position = this.positionState.asReadonly();
  readonly locked = this.lockState.asReadonly();
  readonly error = signal<string | null>(null);
  readonly monitors = signal<IslandMonitor[]>([]);
  readonly supported = isTauri();

  private readonly onDragEnd = (): void => {
    if (!this.dragging) {
      return;
    }
    this.pointerReleased = true;
    void this.finishDragging();
  };

  constructor() {
    this.destroyRef.onDestroy(() => {
      this.unlistenMoved?.();
      this.unlistenDragging?.();
      this.document.removeEventListener('pointerup', this.onDragEnd, true);
      this.document.removeEventListener('mouseup', this.onDragEnd, true);
      if (this.persistTimer) {
        clearTimeout(this.persistTimer);
      }
    });
  }

  async initialize(): Promise<void> {
    if (!this.supported || this.initialized) {
      return;
    }
    this.initialized = true;

    const currentWindow = getCurrentWindow();
    try {
      this.monitors.set(await invoke<IslandMonitor[]>('get_island_monitors'));
    } catch (error) {
      this.reportError('Non riesco a rilevare i monitor disponibili.', error);
    }

    try {
      this.unlistenMoved = await currentWindow.onMoved(({ payload }) => {
        this.zone.run(() => this.positionState.set(payload));
        this.schedulePositionPersistence(payload);
      });
    } catch (error) {
      this.reportError("Non riesco a monitorare la posizione dell'isola.", error);
    }

    try {
      this.unlistenDragging = await listen<boolean>('island-dragging', ({ payload }) => {
        if (payload || !this.dragging) {
          return;
        }
        this.zone.run(() => {
          this.pointerReleased = true;
          void this.finishDragging();
        });
      });
    } catch (error) {
      this.reportError("Non riesco a monitorare il trascinamento dell'isola.", error);
    }

    try {
      const savedPosition = this.positionState();
      if (savedPosition) {
        await invoke<IslandPosition>('set_island_position', {
          x: savedPosition.x,
          y: savedPosition.y,
        });
      }
      const position = await invoke<IslandPosition>('get_island_position');
      this.savePosition(position);
    } catch (error) {
      this.reportError("Non riesco a ripristinare la posizione dell'isola.", error);
    }
  }

  setLocked(locked: boolean): void {
    this.lockState.set(locked);
    try {
      this.document.defaultView?.localStorage.setItem(LOCK_STORAGE_KEY, String(locked));
      this.error.set(null);
    } catch (error) {
      this.reportError('Non riesco a salvare il blocco della posizione.', error);
    }
  }

  async resetToCenter(): Promise<void> {
    if (!this.supported) {
      return;
    }
    try {
      const position = await invoke<IslandPosition>('reset_island_position');
      this.savePosition(position);
    } catch (error) {
      this.reportError("Non riesco a riportare l'isola al centro in alto.", error);
    }
  }

  setHideOnFullscreen(enabled: boolean): void {
    if (!this.supported) {
      return;
    }
    if (this.hideOnFullscreenRequested === enabled) {
      return;
    }
    if (this.hideOnFullscreenRequested === undefined && this.hideOnFullscreenApplied === enabled) {
      return;
    }

    const requestSequence = ++this.hideOnFullscreenRequestSequence;
    this.hideOnFullscreenRequested = enabled;
    void invoke<void>('set_hide_on_fullscreen', { enabled })
      .then(() => {
        if (requestSequence === this.hideOnFullscreenRequestSequence) {
          this.hideOnFullscreenApplied = enabled;
          this.hideOnFullscreenRequested = undefined;
        }
      })
      .catch((error: unknown) => {
        if (requestSequence === this.hideOnFullscreenRequestSequence) {
          this.hideOnFullscreenRequested = undefined;
          this.reportError('Non riesco ad applicare il comportamento a schermo intero.', error);
        }
      });
  }

  setHideOnMaximized(enabled: boolean): void {
    if (!this.supported) {
      return;
    }
    if (this.hideOnMaximizedRequested === enabled) {
      return;
    }
    if (this.hideOnMaximizedRequested === undefined && this.hideOnMaximizedApplied === enabled) {
      return;
    }

    const requestSequence = ++this.hideOnMaximizedRequestSequence;
    this.hideOnMaximizedRequested = enabled;
    void invoke<void>('set_hide_on_maximized', { enabled })
      .then(() => {
        if (requestSequence === this.hideOnMaximizedRequestSequence) {
          this.hideOnMaximizedApplied = enabled;
          this.hideOnMaximizedRequested = undefined;
        }
      })
      .catch((error: unknown) => {
        if (requestSequence === this.hideOnMaximizedRequestSequence) {
          this.hideOnMaximizedRequested = undefined;
          this.reportError(
            'Non riesco ad applicare il comportamento per le finestre massimizzate.',
            error,
          );
        }
      });
  }

  async applyDockPlacement(
    position: 'bottom' | 'top' | 'left' | 'right',
    monitor: string | null,
    offset: number,
    dockHeight: number,
    dockWidth: number,
  ): Promise<boolean> {
    if (!this.supported) {
      return true;
    }
    try {
      const currentPosition = await invoke<IslandPosition>('set_island_layout', {
        position,
        monitor,
        offset,
        dockHeight,
        dockWidth,
      });
      this.savePosition(currentPosition);
      return true;
    } catch (error) {
      this.reportError("Non riesco ad applicare la posizione dell'isola.", error);
      return false;
    }
  }

  async startDragging(event: MouseEvent): Promise<void> {
    event.preventDefault();
    event.stopPropagation();
    if (!this.supported || this.locked() || this.dragging) {
      return;
    }

    this.dragging = true;
    this.pointerReleased = false;
    this.error.set(null);
    this.document.addEventListener('pointerup', this.onDragEnd, true);
    this.document.addEventListener('mouseup', this.onDragEnd, true);

    const stateUpdate = invoke<void>('set_island_dragging', { dragging: true });
    const nativeDrag = getCurrentWindow().startDragging();
    try {
      await Promise.all([stateUpdate, nativeDrag]);
      if (this.pointerReleased) {
        await this.finishDragging();
      }
    } catch (error) {
      this.pointerReleased = true;
      this.reportError('Non riesco a spostare l’isola.', error);
      await this.finishDragging();
    }
  }

  private schedulePositionPersistence(position: IslandPosition): void {
    if (this.persistTimer) {
      clearTimeout(this.persistTimer);
    }
    this.persistTimer = setTimeout(() => this.savePosition(position), 180);
  }

  private async finishDragging(): Promise<void> {
    if (!this.dragging) {
      return;
    }
    this.dragging = false;
    this.document.removeEventListener('pointerup', this.onDragEnd, true);
    this.document.removeEventListener('mouseup', this.onDragEnd, true);

    try {
      await invoke<void>('set_island_dragging', { dragging: false });
      const position = await invoke<IslandPosition>('get_island_position');
      this.savePosition(position);
    } catch (error) {
      this.reportError("Non riesco a salvare la posizione dell'isola.", error);
    }
  }

  private savePosition(position: IslandPosition): void {
    this.positionState.set(position);
    try {
      this.document.defaultView?.localStorage.setItem(
        POSITION_STORAGE_KEY,
        JSON.stringify(position),
      );
      this.error.set(null);
    } catch (error) {
      this.reportError("Non riesco a salvare la posizione dell'isola.", error);
    }
  }

  private reportError(message: string, error: unknown): void {
    console.error(message, error);
    this.zone.run(() => this.error.set(message));
  }
}
