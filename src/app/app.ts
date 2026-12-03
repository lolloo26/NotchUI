import { isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import {
  Component,
  DestroyRef,
  NgZone,
  OnInit,
  computed,
  effect,
  inject,
  signal,
} from '@angular/core';
import { Equalizer } from './equalizer/equalizer';
import { MediaPlayer } from './media-player/media-player';
import { Notes } from './notes/notes';
import { PcStats } from './pc-stats/pc-stats';
import { AppearanceSettings } from './settings/appearance-settings';
import { Shelf } from './shelf/shelf';
import { IslandSocketService } from './services/island-socket.service';
import { IslandPositionService } from './services/island-position.service';
import { dominantColor } from './services/media-color';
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
  /** Cosa mostra l'isola chiusa, come le "attività dal vivo" dell'iPhone. */
  protected readonly compactMode = computed<'timer' | 'music' | 'idle'>(() => {
    if (this.timer.visibleInCompact()) {
      return 'timer';
    }
    return this.socket.media().active ? 'music' : 'idle';
  });
  /** Colore dominante della copertina, per l'onda sonora. */
  protected readonly mediaRgb = signal('255 255 255');

  constructor() {
    let colorRequest = 0;
    effect(() => {
      const thumbnail = this.socket.media().thumbnail;
      const request = ++colorRequest;
      if (!thumbnail) {
        this.mediaRgb.set('255 255 255');
        return;
      }
      void dominantColor(thumbnail).then((color) => {
        if (request === colorRequest) {
          this.mediaRgb.set(color ?? '255 255 255');
        }
      });
    });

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
}
