import { isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { Component, DestroyRef, NgZone, OnInit, computed, inject, signal } from '@angular/core';
import { Equalizer } from './equalizer/equalizer';
import { MediaPlayer } from './media-player/media-player';
import { Notes } from './notes/notes';
import { PcStats } from './pc-stats/pc-stats';
import { AppearanceSettings } from './settings/appearance-settings';
import { Shelf } from './shelf/shelf';
import { IslandSocketService } from './services/island-socket.service';
import { IslandPositionService } from './services/island-position.service';
import { ShelfService } from './services/shelf.service';
import { ThemeSettingsService } from './services/theme-settings.service';
import { TimerService } from './services/timer.service';
import { Timer } from './timer/timer';

type TabId = 'music' | 'shelf' | 'notes' | 'timer' | 'stats' | 'settings';

const ACTIVE_TAB_KEY = 'notchui.activeTab';
const TAB_IDS: readonly TabId[] = ['music', 'shelf', 'notes', 'timer', 'stats', 'settings'];

function readStoredTab(): TabId {
  try {
    const stored = globalThis.localStorage?.getItem(ACTIVE_TAB_KEY);
    return TAB_IDS.find((tab) => tab === stored) ?? 'music';
  } catch {
    return 'music';
  }
}

@Component({
  imports: [AppearanceSettings, Equalizer, MediaPlayer, Notes, PcStats, Shelf, Timer],
  selector: 'app-root',
  templateUrl: './app.html',
})
export class App implements OnInit {
  private readonly destroyRef = inject(DestroyRef);
  private readonly zone = inject(NgZone);

  protected readonly themeSettings = inject(ThemeSettingsService);
  protected readonly socket = inject(IslandSocketService);
  protected readonly islandPosition = inject(IslandPositionService);
  protected readonly shelf = inject(ShelfService);
  protected readonly timer = inject(TimerService);
  protected readonly expanded = signal(false);
  protected readonly activeTab = signal<TabId>(readStoredTab());
  protected readonly equalizerVisible = signal(false);
  protected readonly tabs: ReadonlyArray<{ id: TabId; label: string }> = [
    { id: 'music', label: 'Musica' },
    { id: 'shelf', label: 'Mensola' },
    { id: 'notes', label: 'Appunti' },
    { id: 'timer', label: 'Timer' },
    { id: 'stats', label: 'PC Stats' },
    { id: 'settings', label: 'Impostazioni' },
  ];
  protected readonly activeTabIndex = computed(() => TAB_IDS.indexOf(this.activeTab()));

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

  ngOnInit(): void {
    void this.islandPosition.initialize();
    this.shelf.initialize();
    const stopListening = this.shelf.onDragEnter(() => this.selectTab('shelf'));
    this.destroyRef.onDestroy(stopListening);
  }

  protected selectTab(tab: TabId): void {
    this.activeTab.set(tab);
    try {
      globalThis.localStorage?.setItem(ACTIVE_TAB_KEY, tab);
    } catch {
      // La scheda attiva è solo una comodità: se non si salva, pazienza.
    }
  }

  protected hideEqualizer(): void {
    this.equalizerVisible.set(false);
  }

  protected formatPlaybackTime(milliseconds: number): string {
    const totalSeconds = Math.floor(Math.max(0, milliseconds) / 1_000);
    const seconds = String(totalSeconds % 60).padStart(2, '0');
    const totalMinutes = Math.floor(totalSeconds / 60);
    if (totalMinutes >= 60) {
      const hours = Math.floor(totalMinutes / 60);
      const minutes = String(totalMinutes % 60).padStart(2, '0');
      return `${hours}:${minutes}:${seconds}`;
    }
    return `${totalMinutes}:${seconds}`;
  }
}
