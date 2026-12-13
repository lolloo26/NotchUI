import { Component, computed, inject, signal } from '@angular/core';
import {
  InstalledApplication,
  IslandSocketService,
  QuickLaunchTile,
} from '../services/island-socket.service';

const MAX_QUICK_LAUNCH_ITEMS = 9;
const MAX_IMAGE_FILE_SIZE = 5 * 1024 * 1024;
const ACCEPTED_IMAGE_EXTENSIONS = /\.(png|jpe?g|svg|ico)$/i;

@Component({
  selector: 'app-quick-launch',
  templateUrl: './quick-launch.html',
})
export class QuickLaunch {
  protected readonly socket = inject(IslandSocketService);
  protected readonly tiles = computed(() => this.socket.quickLaunch() ?? []);
  protected readonly emptySlots = computed(() =>
    Array.from({ length: MAX_QUICK_LAUNCH_ITEMS - this.tiles().length }, (_, index) => index),
  );
  protected readonly editorOpen = signal(false);
  protected readonly editingId = signal<string | null>(null);
  protected readonly tileType = signal<'link' | 'app'>('link');
  protected readonly url = signal('');
  protected readonly appSearch = signal('');
  protected readonly selectedAppId = signal('');
  protected readonly icon = signal('');
  protected readonly formError = signal<string | null>(null);
  protected readonly contextMenuId = signal<string | null>(null);
  protected readonly iconBusy = signal(false);
  protected readonly filteredApps = computed(() => {
    const query = this.appSearch().trim().toLocaleLowerCase();
    return this.socket
      .quickLaunchApps()
      .filter((application) => application.name.toLocaleLowerCase().includes(query));
  });
  protected readonly selectedApp = computed(
    () => this.socket.quickLaunchApps().find((application) => application.id === this.selectedAppId()) ?? null,
  );
  private draggedTileId: string | null = null;

  protected addTile(): void {
    if (this.tiles().length >= MAX_QUICK_LAUNCH_ITEMS) {
      return;
    }
    this.editingId.set(null);
    this.tileType.set('link');
    this.url.set('');
    this.appSearch.set('');
    this.selectedAppId.set('');
    this.icon.set('');
    this.formError.set(null);
    this.contextMenuId.set(null);
    this.editorOpen.set(true);
    this.socket.refreshQuickLaunchApps();
  }

  protected editTile(tile: QuickLaunchTile): void {
    this.editingId.set(tile.id);
    this.tileType.set(tile.type);
    this.url.set(tile.type === 'link' ? tile.url : '');
    this.appSearch.set('');
    this.selectedAppId.set(tile.type === 'app' ? tile.app_id : '');
    this.icon.set(tile.icon);
    this.formError.set(null);
    this.contextMenuId.set(null);
    this.editorOpen.set(true);
    this.socket.refreshQuickLaunchApps();
  }

  protected cancelEdit(): void {
    this.editorOpen.set(false);
    this.formError.set(null);
  }

  protected setType(event: Event): void {
    const target = event.target;
    if (target instanceof HTMLSelectElement) {
      this.tileType.set(target.value === 'app' ? 'app' : 'link');
      this.formError.set(null);
    }
  }

  protected updateUrl(event: Event): void {
    const target = event.target;
    if (target instanceof HTMLInputElement) {
      this.url.set(target.value);
    }
  }

  protected updateSearch(event: Event): void {
    const target = event.target;
    if (target instanceof HTMLInputElement) {
      this.appSearch.set(target.value);
    }
  }

  protected selectApp(application: InstalledApplication): void {
    const previousAppId = this.selectedAppId();
    this.selectedAppId.set(application.id);
    if (previousAppId !== application.id) {
      this.icon.set(application.icon);
    }
    this.formError.set(null);
  }

  protected async readIcon(event: Event): Promise<void> {
    const target = event.target;
    if (!(target instanceof HTMLInputElement)) {
      return;
    }
    const file = target.files?.[0];
    target.value = '';
    if (!file) {
      return;
    }
    if (file.size > MAX_IMAGE_FILE_SIZE) {
      this.formError.set('L’immagine non può superare 5 MB.');
      return;
    }
    if (!ACCEPTED_IMAGE_EXTENSIONS.test(file.name)) {
      this.formError.set('Scegli un file PNG, JPG, SVG o ICO.');
      return;
    }

    this.iconBusy.set(true);
    this.formError.set(null);
    const imageUrl = URL.createObjectURL(file);
    try {
      const image = await this.loadImage(imageUrl);
      const canvas = document.createElement('canvas');
      canvas.width = 128;
      canvas.height = 128;
      const context = canvas.getContext('2d');
      if (!context) {
        throw new Error('Canvas non disponibile.');
      }
      const scale = Math.min(128 / image.naturalWidth, 128 / image.naturalHeight);
      const width = Math.max(1, Math.round(image.naturalWidth * scale));
      const height = Math.max(1, Math.round(image.naturalHeight * scale));
      context.drawImage(image, (128 - width) / 2, (128 - height) / 2, width, height);
      this.icon.set(await this.canvasToDataUrl(canvas));
    } catch (error) {
      console.error('Unable to decode and optimize a quick-launch icon.', error);
      this.formError.set('Impossibile leggere l’immagine. Prova con un altro file.');
    } finally {
      URL.revokeObjectURL(imageUrl);
      this.iconBusy.set(false);
    }
  }

  protected async suggestFavicon(): Promise<void> {
    const candidate = this.normalizeUrl(this.url());
    if (!candidate) {
      this.formError.set('Inserisci prima un URL valido.');
      return;
    }
    this.iconBusy.set(true);
    this.formError.set(null);
    try {
      const origin = new URL(candidate).origin;
      const faviconUrl = `https://www.google.com/s2/favicons?domain_url=${encodeURIComponent(origin)}&sz=128`;
      const image = await this.loadImage(faviconUrl, true);
      const canvas = document.createElement('canvas');
      canvas.width = 128;
      canvas.height = 128;
      const context = canvas.getContext('2d');
      if (!context) {
        throw new Error('Canvas non disponibile.');
      }
      context.drawImage(image, 0, 0, 128, 128);
      this.icon.set(await this.canvasToDataUrl(canvas));
    } catch (error) {
      console.error('Unable to load a favicon suggestion for a quick-launch link.', error);
      this.formError.set('Non è stato possibile recuperare il favicon. Puoi caricare un’immagine.');
    } finally {
      this.iconBusy.set(false);
    }
  }

  protected saveTile(): void {
    this.formError.set(null);
    const id = this.editingId() ?? crypto.randomUUID();
    let tile: QuickLaunchTile;

    if (this.tileType() === 'link') {
      const url = this.normalizeUrl(this.url());
      if (!url) {
        this.formError.set('Inserisci un URL HTTP o HTTPS valido.');
        return;
      }
      tile = { id, type: 'link', url, icon: this.icon() };
    } else {
      const application = this.selectedApp();
      const previous = this.tiles().find((item) => item.id === id);
      if (!application && !(previous?.type === 'app' && previous.app_id === this.selectedAppId())) {
        this.formError.set('Seleziona un’applicazione installata.');
        return;
      }
      const appId = application?.id ?? (previous?.type === 'app' ? previous.app_id : '');
      const name = application?.name ?? (previous?.type === 'app' ? previous.name : '');
      tile = {
        id,
        type: 'app',
        app_id: appId,
        name,
        icon: this.icon() || application?.icon || '',
      };
    }

    const next = [...this.tiles()];
    const existingIndex = next.findIndex((item) => item.id === id);
    if (existingIndex < 0 && next.length >= MAX_QUICK_LAUNCH_ITEMS) {
      this.formError.set('La griglia è già completa.');
      return;
    }
    if (existingIndex >= 0) {
      next[existingIndex] = tile;
    } else {
      next.push(tile);
    }
    if (this.socket.saveQuickLaunch(next)) {
      this.editorOpen.set(false);
    } else {
      this.formError.set(this.socket.quickLaunchError() ?? 'Impossibile salvare il tasto.');
    }
  }

  protected removeTile(tileId: string): void {
    this.contextMenuId.set(null);
    this.socket.saveQuickLaunch(this.tiles().filter((tile) => tile.id !== tileId));
  }

  protected openTile(tile: QuickLaunchTile): void {
    this.contextMenuId.set(null);
    this.socket.openQuickLaunch(tile.id);
  }

  protected showContextMenu(event: MouseEvent, tileId: string): void {
    event.preventDefault();
    this.contextMenuId.set(this.contextMenuId() === tileId ? null : tileId);
  }

  protected beginReorder(event: DragEvent, tileId: string): void {
    this.draggedTileId = tileId;
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', tileId);
    }
  }

  protected endReorder(): void {
    this.draggedTileId = null;
  }

  protected allowDrop(event: DragEvent): void {
    event.preventDefault();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = 'move';
    }
  }

  protected reorder(event: DragEvent, targetId: string): void {
    event.preventDefault();
    const sourceId = this.draggedTileId ?? event.dataTransfer?.getData('text/plain');
    this.draggedTileId = null;
    if (!sourceId || sourceId === targetId) {
      return;
    }
    const next = [...this.tiles()];
    const sourceIndex = next.findIndex((tile) => tile.id === sourceId);
    const targetIndex = next.findIndex((tile) => tile.id === targetId);
    if (sourceIndex < 0 || targetIndex < 0) {
      return;
    }
    const [tile] = next.splice(sourceIndex, 1);
    if (tile) {
      next.splice(targetIndex, 0, tile);
      this.socket.saveQuickLaunch(next);
    }
  }

  protected appIcon(application: InstalledApplication): string {
    return application.icon || '';
  }

  private normalizeUrl(value: string): string | null {
    const trimmed = value.trim();
    if (!trimmed) {
      return null;
    }
    try {
      const parsed = new URL(/^[a-z][a-z\d+.-]*:/i.test(trimmed) ? trimmed : `https://${trimmed}`);
      if (
        (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
        !parsed.hostname ||
        parsed.username ||
        parsed.password
      ) {
        return null;
      }
      return parsed.toString();
    } catch {
      return null;
    }
  }

  private loadImage(source: string, crossOrigin = false): Promise<HTMLImageElement> {
    return new Promise((resolve, reject) => {
      const image = new Image();
      if (crossOrigin) {
        image.crossOrigin = 'anonymous';
      }
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('Immagine non valida o non disponibile.'));
      image.src = source;
    });
  }

  private canvasToDataUrl(canvas: HTMLCanvasElement): Promise<string> {
    return new Promise((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (!blob) {
          reject(new Error('Impossibile codificare l’immagine.'));
          return;
        }
        const reader = new FileReader();
        reader.onload = () => {
          if (typeof reader.result === 'string') {
            resolve(reader.result);
          } else {
            reject(new Error('Impossibile leggere l’immagine codificata.'));
          }
        };
        reader.onerror = () => reject(reader.error ?? new Error('Lettura immagine non riuscita.'));
        reader.readAsDataURL(blob);
      }, 'image/png');
    });
  }
}
