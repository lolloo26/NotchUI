import { isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { Component, DestroyRef, NgZone, inject, signal } from '@angular/core';
import { PcStats } from './pc-stats/pc-stats';
import { IslandSocketService } from './services/island-socket.service';

type TabId = 'music' | 'shelf' | 'notes' | 'stats';

@Component({
  imports: [PcStats],
  selector: 'app-root',
  styleUrl: './app.css',
  templateUrl: './app.html',
})
export class App {
  private readonly destroyRef = inject(DestroyRef);
  private readonly zone = inject(NgZone);

  protected readonly socket = inject(IslandSocketService);
  protected readonly expanded = signal(false);
  protected readonly activeTab = signal<TabId>('music');
  protected readonly tabs: ReadonlyArray<{ id: TabId; label: string; icon: string }> = [
    { id: 'music', label: 'Musica', icon: '♫' },
    { id: 'shelf', label: 'Mensola', icon: '▤' },
    { id: 'notes', label: 'Appunti', icon: '✎' },
    { id: 'stats', label: 'PC Stats', icon: '▥' },
  ];

  constructor() {
    if (!isTauri()) {
      return;
    }

    void listen<boolean>('island-state', ({ payload }) => {
      this.zone.run(() => this.expanded.set(payload));
    })
      .then((unlisten) => this.destroyRef.onDestroy(unlisten))
      .catch((error: unknown) => console.error('Unable to listen for island-state events.', error));
  }

  protected selectTab(tab: TabId): void {
    this.activeTab.set(tab);
  }
}
