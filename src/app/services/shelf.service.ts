import { DOCUMENT } from '@angular/common';
import { DestroyRef, Injectable, NgZone, computed, inject, signal } from '@angular/core';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { getCurrentWebview } from '@tauri-apps/api/webview';

export type ShelfItemKind =
  'folder' | 'image' | 'video' | 'audio' | 'document' | 'archive' | 'code' | 'app' | 'file';

export interface ShelfItem {
  id: string;
  path: string;
  name: string;
  extension: string;
  kind: ShelfItemKind;
  addedAt: number;
}

const STORAGE_KEY = 'notchui.shelf';
export const SHELF_LIMIT = 24;

const KIND_BY_EXTENSION: Record<string, ShelfItemKind> = {
  png: 'image',
  jpg: 'image',
  jpeg: 'image',
  gif: 'image',
  webp: 'image',
  svg: 'image',
  bmp: 'image',
  heic: 'image',
  mp4: 'video',
  mkv: 'video',
  mov: 'video',
  avi: 'video',
  webm: 'video',
  mp3: 'audio',
  wav: 'audio',
  flac: 'audio',
  ogg: 'audio',
  m4a: 'audio',
  pdf: 'document',
  doc: 'document',
  docx: 'document',
  xls: 'document',
  xlsx: 'document',
  ppt: 'document',
  pptx: 'document',
  txt: 'document',
  md: 'document',
  csv: 'document',
  zip: 'archive',
  rar: 'archive',
  '7z': 'archive',
  tar: 'archive',
  gz: 'archive',
  ts: 'code',
  js: 'code',
  py: 'code',
  rs: 'code',
  html: 'code',
  css: 'code',
  json: 'code',
  java: 'code',
  exe: 'app',
  msi: 'app',
  lnk: 'app',
  bat: 'app',
};

function splitName(path: string): { name: string; extension: string } {
  const trimmed = path.replace(/[\\/]+$/, '');
  const name = trimmed.split(/[\\/]/).pop() ?? trimmed;
  const dot = name.lastIndexOf('.');
  const extension = dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
  return { name, extension };
}

export function createShelfItem(path: string, now = Date.now()): ShelfItem {
  const { name, extension } = splitName(path);
  return {
    id: `${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    path,
    name,
    extension,
    kind: extension ? (KIND_BY_EXTENSION[extension] ?? 'file') : 'folder',
    addedAt: now,
  };
}

function isShelfItem(value: unknown): value is ShelfItem {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const item = value as Record<string, unknown>;
  return (
    typeof item['id'] === 'string' &&
    typeof item['path'] === 'string' &&
    typeof item['name'] === 'string' &&
    typeof item['extension'] === 'string' &&
    typeof item['kind'] === 'string' &&
    typeof item['addedAt'] === 'number'
  );
}

function readStoredItems(document: Document): ShelfItem[] {
  try {
    const raw = document.defaultView?.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return [];
    }
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter(isShelfItem).slice(0, SHELF_LIMIT) : [];
  } catch (error) {
    console.warn('Unable to load the saved shelf; starting empty.', error);
    return [];
  }
}

/**
 * Mensola: file trascinati sull'isola e tenuti a portata di mano.
 * Salva solo i percorsi in localStorage, i file restano dove sono.
 */
@Injectable({ providedIn: 'root' })
export class ShelfService {
  private readonly document = inject(DOCUMENT);
  private readonly destroyRef = inject(DestroyRef);
  private readonly zone = inject(NgZone);
  private readonly itemsState = signal<ShelfItem[]>(readStoredItems(this.document));
  private readonly hoveringState = signal(false);
  private readonly errorState = signal<string | null>(null);
  private readonly dropListeners = new Set<() => void>();
  private initialized = false;

  readonly items = this.itemsState.asReadonly();
  readonly hovering = this.hoveringState.asReadonly();
  readonly error = this.errorState.asReadonly();
  readonly count = computed(() => this.itemsState().length);
  readonly supported = isTauri();

  initialize(): void {
    if (this.initialized || !this.supported) {
      return;
    }
    this.initialized = true;

    void getCurrentWebview()
      .onDragDropEvent((event) => {
        this.zone.run(() => {
          const payload = event.payload;
          if (payload.type === 'enter') {
            this.hoveringState.set(true);
            this.dropListeners.forEach((listener) => listener());
          } else if (payload.type === 'leave') {
            this.hoveringState.set(false);
          } else if (payload.type === 'drop') {
            this.hoveringState.set(false);
            this.add(payload.paths);
          }
        });
      })
      .then((unlisten) => this.destroyRef.onDestroy(unlisten))
      .catch((error: unknown) => console.error('Unable to listen for file drops.', error));
  }

  /** Notifica quando l'utente inizia a trascinare file sull'isola. */
  onDragEnter(listener: () => void): () => void {
    this.dropListeners.add(listener);
    return () => this.dropListeners.delete(listener);
  }

  add(paths: readonly string[]): void {
    const existing = new Set(this.itemsState().map((item) => item.path.toLowerCase()));
    const now = Date.now();
    const fresh = paths
      .filter((path) => path.trim() !== '' && !existing.has(path.toLowerCase()))
      .map((path, index) => createShelfItem(path, now + index));
    if (fresh.length === 0) {
      return;
    }

    const merged = [...fresh, ...this.itemsState()];
    if (merged.length > SHELF_LIMIT) {
      this.errorState.set(`La mensola tiene al massimo ${SHELF_LIMIT} elementi.`);
    } else {
      this.errorState.set(null);
    }
    this.save(merged.slice(0, SHELF_LIMIT));
  }

  remove(id: string): void {
    this.errorState.set(null);
    this.save(this.itemsState().filter((item) => item.id !== id));
  }

  clear(): void {
    this.errorState.set(null);
    this.save([]);
  }

  async open(item: ShelfItem, reveal = false): Promise<void> {
    if (!this.supported) {
      this.errorState.set('Apri NotchUI come app desktop per usare la mensola.');
      return;
    }
    try {
      await invoke('open_shelf_item', { path: item.path, reveal });
      this.errorState.set(null);
    } catch (error) {
      const message = typeof error === 'string' ? error : 'Impossibile aprire il file.';
      this.errorState.set(`${item.name}: ${message}`);
    }
  }

  dismissError(): void {
    this.errorState.set(null);
  }

  private save(items: ShelfItem[]): void {
    this.itemsState.set(items);
    try {
      this.document.defaultView?.localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
    } catch (error) {
      console.error('Unable to save the shelf to local storage.', error);
    }
  }
}
