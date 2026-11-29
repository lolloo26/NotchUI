import { isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import {
  Component,
  DestroyRef,
  ElementRef,
  NgZone,
  OnInit,
  afterNextRender,
  computed,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { Equalizer } from './equalizer/equalizer';
import { MediaPlayer } from './media-player/media-player';
import { PcStats } from './pc-stats/pc-stats';
import { AppearanceSettings } from './settings/appearance-settings';
import { IslandSocketService } from './services/island-socket.service';
import { IslandPositionService } from './services/island-position.service';
import { NativeGlassService } from './services/native-glass.service';
import { ThemeSettingsService } from './services/theme-settings.service';

type TabId = 'music' | 'shelf' | 'notes' | 'stats' | 'settings';

@Component({
  imports: [AppearanceSettings, Equalizer, MediaPlayer, PcStats],
  selector: 'app-root',
  templateUrl: './app.html',
})
export class App implements OnInit {
  private readonly destroyRef = inject(DestroyRef);
  private readonly zone = inject(NgZone);

  private readonly nativeGlass = inject(NativeGlassService);
  private readonly island = viewChild<ElementRef<HTMLElement>>('island');

  protected readonly themeSettings = inject(ThemeSettingsService);
  protected readonly socket = inject(IslandSocketService);
  protected readonly islandPosition = inject(IslandPositionService);
  protected readonly expanded = signal(false);
  protected readonly activeTab = signal<TabId>('music');
  protected readonly equalizerVisible = signal(false);
  protected readonly activeTabIndex = computed(() =>
    Math.max(
      0,
      this.tabs.findIndex((tab) => tab.id === this.activeTab()),
    ),
  );
  protected readonly tabs: ReadonlyArray<{ id: TabId; label: string; icon: string }> = [
    { id: 'music', label: 'Musica', icon: '♫' },
    { id: 'shelf', label: 'Mensola', icon: '▤' },
    { id: 'notes', label: 'Appunti', icon: '✎' },
    { id: 'stats', label: 'PC Stats', icon: '▥' },
    { id: 'settings', label: 'Impostazioni', icon: '' },
  ];

  constructor() {
    afterNextRender(() => {
      const island = this.island();
      if (island) {
        this.nativeGlass.attach(island.nativeElement);
      }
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
  }

  protected selectTab(tab: TabId): void {
    this.activeTab.set(tab);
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
