import { Injectable } from '@angular/core';
import { invoke, isTauri } from '@tauri-apps/api/core';

@Injectable({ providedIn: 'root' })
export class NativeGlassService {
  private observer: ResizeObserver | null = null;
  private element: HTMLElement | null = null;
  private frameId = 0;
  private disabled = false;

  attach(element: HTMLElement): void {
    if (!isTauri() || typeof ResizeObserver === 'undefined') {
      return;
    }

    this.element = element;
    this.observer?.disconnect();
    this.observer = new ResizeObserver(() => this.schedule());
    this.observer.observe(element);
    window.addEventListener('resize', () => this.schedule());
    this.schedule();
  }

  private schedule(): void {
    if (this.frameId || this.disabled) {
      return;
    }
    this.frameId = requestAnimationFrame(() => {
      this.frameId = 0;
      void this.push();
    });
  }

  private async push(): Promise<void> {
    const element = this.element;
    if (!element) {
      return;
    }

    const scale = window.devicePixelRatio || 1;
    const bounds = element.getBoundingClientRect();
    const radius = Number.parseFloat(getComputedStyle(element).borderTopLeftRadius) || 0;
    const inset = 1;
    try {
      await invoke('set_island_shape', {
        x: Math.round(bounds.left * scale) + inset,
        y: Math.round(bounds.top * scale) + inset,
        width: Math.round(bounds.width * scale) - inset * 2,
        height: Math.round(bounds.height * scale) - inset * 2,
        radius: Math.round(radius * scale),
      });
    } catch (error) {
      this.disabled = true;
      console.warn('Native glass blur is unavailable; using the CSS-only glass.', error);
    }
  }
}
