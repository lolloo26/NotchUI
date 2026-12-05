import { Component, inject, signal } from '@angular/core';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import { revealItemInDir } from '@tauri-apps/plugin-opener';
import { IslandSocketService, ShelfItem } from '../services/island-socket.service';

@Component({
  selector: 'app-file-shelf',
  templateUrl: './file-shelf.html',
})
export class FileShelf {
  protected readonly socket = inject(IslandSocketService);
  protected readonly actionError = signal<string | null>(null);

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
