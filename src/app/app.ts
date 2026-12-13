import { isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { Component, DestroyRef, NgZone, OnInit, computed, inject, signal } from '@angular/core';
import { Equalizer } from './equalizer/equalizer';
import { FileShelf } from './file-shelf/file-shelf';
import { QuickLaunch } from './quick-launch/quick-launch';
import { MediaPlayer } from './media-player/media-player';
import { PcStats } from './pc-stats/pc-stats';
import { AppearanceSettings } from './settings/appearance-settings';
import { BassVisualizer } from './bass-visualizer/bass-visualizer';
import { IslandSocketService } from './services/island-socket.service';
import { IslandPositionService } from './services/island-position.service';
import { ThemeSettingsService } from './services/theme-settings.service';

type TabId = 'music' | 'shelf' | 'quickLaunch' | 'stats' | 'settings';

@Component({
  imports: [
    AppearanceSettings,
    BassVisualizer,
    Equalizer,
    FileShelf,
    MediaPlayer,
    PcStats,
    QuickLaunch,
  ],
  selector: 'app-root',
  templateUrl: './app.html',
})
export class App implements OnInit {
  private readonly destroyRef = inject(DestroyRef);
  private readonly zone = inject(NgZone);

  protected readonly themeSettings = inject(ThemeSettingsService);
  protected readonly socket = inject(IslandSocketService);
  protected readonly islandPosition = inject(IslandPositionService);
  protected readonly expanded = signal(false);
  protected readonly windowVisible = signal(!isTauri());
  protected readonly activeTab = signal<TabId>('music');
  protected readonly currentTab = computed(() => {
    const activeTab = this.activeTab();
    return this.tabs().some((tab) => tab.id === activeTab)
      ? activeTab
      : (this.tabs()[0]?.id ?? 'settings');
  });
  protected readonly equalizerVisible = signal(false);
  private readonly tabItems: ReadonlyArray<{ id: TabId; label: string; icon: string }> = [
    { id: 'music', label: 'Musica', icon: '♫' },
    { id: 'shelf', label: 'Mensola', icon: '▤' },
    { id: 'quickLaunch', label: 'Tasti', icon: '▦' },
    { id: 'stats', label: 'PC Stats', icon: '▥' },
    { id: 'settings', label: 'Impostazioni', icon: '' },
  ];
  protected readonly tabs = computed(() => {
    const layout = this.socket.layout();
    const settings = this.socket.settings();
    const moduleIndexes = new Map(
      (layout ?? []).map((entry, index) => [entry.widgetId, index]),
    );
    const disabledModules = settings?.disabledModules ?? [];
    const visible = this.tabItems.filter((tab) => {
      if (tab.id === 'music') {
        return (
          !disabledModules.includes('media') &&
          (layout === null || moduleIndexes.has('media'))
        );
      }
      if (tab.id === 'stats') {
        return !disabledModules.includes('cpu') && (layout === null || moduleIndexes.has('cpu'));
      }
      return true;
    });
    const priority = (tab: (typeof this.tabItems)[number]): number => {
      if (tab.id === 'music') {
        return moduleIndexes.get('media') ?? Number.MAX_SAFE_INTEGER;
      }
      if (tab.id === 'stats') {
        return moduleIndexes.get('cpu') ?? Number.MAX_SAFE_INTEGER;
      }
      return this.tabItems.findIndex((item) => item.id === tab.id) + 1_000;
    };
    return [...visible].sort((left, right) => priority(left) - priority(right));
  });

  constructor() {
    if (!isTauri()) {
      return;
    }

    void listen<boolean>('island-state', ({ payload }) => {
      this.zone.run(() => this.expanded.set(payload));
    })
      .then((unlisten) => this.destroyRef.onDestroy(unlisten))
      .catch((error: unknown) => console.error('Unable to listen for island-state events.', error));

    let visibilityEvents = 0;
    void listen<boolean>('island-visibility', ({ payload }) => {
      visibilityEvents += 1;
      this.zone.run(() => this.windowVisible.set(payload));
    })
      .then((unlisten) => {
        this.destroyRef.onDestroy(unlisten);
        const eventSequence = visibilityEvents;
        void getCurrentWindow()
          .isVisible()
          .then((visible) => {
            if (visibilityEvents === eventSequence) {
              this.zone.run(() => this.windowVisible.set(visible));
            }
          })
          .catch((error: unknown) =>
            console.error('Unable to read initial island visibility.', error),
          );
      })
      .catch((error: unknown) =>
        console.error('Unable to listen for island-visibility events.', error),
      );

    void getCurrentWindow()
      .onDragDropEvent(({ payload }) => {
        this.zone.run(() => {
          switch (payload.type) {
            case 'enter':
              this.activeTab.set('shelf');
              this.socket.setShelfDragActive(true);
              this.socket.refreshShelf();
              break;
            case 'over':
              this.socket.setShelfDragActive(true);
              break;
            case 'drop':
              this.activeTab.set('shelf');
              this.socket.setShelfDragActive(false);
              this.socket.addShelfFiles(payload.paths);
              break;
            case 'leave':
              this.socket.setShelfDragActive(false);
              break;
          }
        });
      })
      .then((unlisten) => this.destroyRef.onDestroy(unlisten))
      .catch((error: unknown) => console.error('Unable to listen for file drops.', error));
  }

  ngOnInit(): void {
    void this.islandPosition.initialize();
  }

  protected selectTab(tab: TabId): void {
    this.activeTab.set(tab);
    if (tab === 'shelf') {
      this.socket.refreshShelf();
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
