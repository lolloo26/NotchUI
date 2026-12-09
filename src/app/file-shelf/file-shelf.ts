import {
  Component,
  computed,
  DestroyRef,
  ElementRef,
  effect,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import { revealItemInDir } from '@tauri-apps/plugin-opener';
import * as QRCode from 'qrcode';
import { IslandSocketService, ShelfItem } from '../services/island-socket.service';

@Component({
  selector: 'app-file-shelf',
  templateUrl: './file-shelf.html',
})
export class FileShelf {
  protected readonly socket = inject(IslandSocketService);
  protected readonly actionError = signal<string | null>(null);
  protected readonly selectedIp = signal('');
  protected readonly sessionBusy = signal(false);
  protected readonly currentTime = signal(Date.now());
  protected readonly qrCanvas = viewChild<ElementRef<HTMLCanvasElement>>('qrCanvas');
  protected readonly sessionUrl = computed(() => {
    const session = this.socket.uploadSession();
    if (!session.active || !session.url) {
      return null;
    }

    const selectedIp = this.selectedIp() || session.ip;
    if (!selectedIp) {
      return session.url;
    }
    const url = new URL(session.url);
    url.hostname = selectedIp;
    return url.toString();
  });
  protected readonly remainingSeconds = computed(() => {
    const expiresAt = this.socket.uploadSession().expires_at;
    if (expiresAt === null) {
      return 0;
    }
    return Math.max(0, Math.ceil((expiresAt * 1_000 - this.currentTime()) / 1_000));
  });
  private readonly destroyRef = inject(DestroyRef);

  constructor() {
    const timer = setInterval(() => this.currentTime.set(Date.now()), 1_000);
    this.destroyRef.onDestroy(() => clearInterval(timer));

    effect(() => {
      const session = this.socket.uploadSession();
      if (session.active && session.ip && !this.selectedIp()) {
        this.selectedIp.set(session.ip);
      }

      const canvas = this.qrCanvas()?.nativeElement;
      const url = this.sessionUrl();
      if (canvas && url) {
        void QRCode.toCanvas(canvas, url, { width: 170, margin: 1 }).catch((error: unknown) => {
          console.error('Unable to render the phone upload QR code.', error);
          this.actionError.set('Impossibile generare il codice QR.');
        });
      }
    });

    void this.socket.readPhoneUploadSession().catch((error: unknown) => {
      console.error('Unable to read the phone upload session.', error);
    });
  }

  protected async startPhoneUploadSession(): Promise<void> {
    if (this.sessionBusy()) {
      return;
    }
    this.actionError.set(null);
    this.selectedIp.set('');
    this.sessionBusy.set(true);
    try {
      await this.socket.startPhoneUploadSession();
    } catch (error) {
      this.actionError.set(
        error instanceof Error
          ? error.message
          : 'Impossibile avviare la ricezione dal telefono.',
      );
    } finally {
      this.sessionBusy.set(false);
    }
  }

  protected async closePhoneUploadSession(): Promise<void> {
    if (this.sessionBusy()) {
      return;
    }
    this.actionError.set(null);
    this.sessionBusy.set(true);
    try {
      await this.socket.closePhoneUploadSession();
      this.selectedIp.set('');
    } catch (error) {
      this.actionError.set(
        error instanceof Error
          ? error.message
          : 'Impossibile chiudere la sessione di ricezione.',
      );
    } finally {
      this.sessionBusy.set(false);
    }
  }

  protected selectIp(event: Event): void {
    const target = event.target;
    if (target instanceof HTMLSelectElement) {
      this.selectedIp.set(target.value);
    }
  }

  protected formatRemainingTime(): string {
    const seconds = this.remainingSeconds();
    const minutes = Math.floor(seconds / 60);
    return `${minutes}:${String(seconds % 60).padStart(2, '0')}`;
  }

  protected async addFile(): Promise<void> {
    this.actionError.set(null);
    if (!isTauri()) {
      this.actionError.set('Il selettore file è disponibile solo nell’app desktop.');
      return;
    }

    try {
      const selected = await openDialog({ multiple: true, directory: false });
      if (selected === null) {
        return;
      }

      const paths = Array.isArray(selected) ? selected : [selected];
      if (!this.socket.addShelfFiles(paths)) {
        this.actionError.set(
          this.socket.shelfError() ?? 'Impossibile aggiungere i file alla mensola.',
        );
      }
    } catch (error) {
      console.error('Unable to open the file picker for the shelf.', error);
      this.actionError.set('Impossibile aprire il selettore file.');
    }
  }

  protected async openFile(item: ShelfItem): Promise<void> {
    await this.runFileAction(item, () =>
      invoke<void>('open_shelf_file', { path: item.path }),
    );
  }

  protected async revealFile(item: ShelfItem): Promise<void> {
    await this.runFileAction(item, () => revealItemInDir(item.path));
  }

  protected removeFile(item: ShelfItem): void {
    this.actionError.set(null);
    this.socket.removeShelfItem(item.id);
  }

  protected clearShelf(): void {
    this.actionError.set(null);
    this.socket.clearShelf();
  }

  protected refresh(): void {
    this.socket.refreshShelf();
  }

  private async runFileAction(item: ShelfItem, action: () => Promise<void>): Promise<void> {
    if (!item.available) {
      this.actionError.set(
        'Il file non è più disponibile. Potrebbe essere stato spostato o rimosso.',
      );
      this.refresh();
      return;
    }

    this.actionError.set(null);
    try {
      await action();
    } catch (error) {
      console.error('Unable to open a file from the shelf.', error);
      const detail = error instanceof Error ? error.message : String(error);
      this.actionError.set(
        detail
          ? `Impossibile aprire il file o la sua posizione: ${detail}`
          : 'Impossibile aprire il file o la sua posizione.',
      );
      this.refresh();
    }
  }
}
