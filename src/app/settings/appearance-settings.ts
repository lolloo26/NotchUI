import { DecimalPipe } from '@angular/common';
import { Component, inject, signal } from '@angular/core';
import { LayoutEntry, LayoutSpan } from '../services/layout-model';
import {
  SettingsGlassTint,
  SettingsPosition,
  SettingsSize,
  SettingsTheme,
} from '../services/settings-model';
import {
  SETTINGS_GLASS_PRESETS,
  SETTINGS_THEMES,
  ThemeSettingsService,
} from '../services/theme-settings.service';
import { IslandPositionService } from '../services/island-position.service';

@Component({
  imports: [DecimalPipe],
  selector: 'app-appearance-settings',
  templateUrl: './appearance-settings.html',
})
export class AppearanceSettings {
  private nextWidgetInstance = 0;
  protected readonly theme = inject(ThemeSettingsService);
  protected readonly position = inject(IslandPositionService);
  protected readonly activeSettingsView = signal<'appearance' | 'layout'>('appearance');
  protected readonly themes = SETTINGS_THEMES;
  protected readonly glassPresets = SETTINGS_GLASS_PRESETS;
  protected readonly sizes: ReadonlyArray<{ id: SettingsSize; label: string }> = [
    { id: 'xs', label: 'XS' },
    { id: 'compact', label: 'Compact' },
    { id: 'medium', label: 'Medium' },
    { id: 'large', label: 'Large' },
  ];
  protected readonly positions: ReadonlyArray<{ id: SettingsPosition; label: string }> = [
    { id: 'bottom', label: 'Bottom' },
    { id: 'top', label: 'Top' },
    { id: 'left', label: 'Left' },
    { id: 'right', label: 'Right' },
  ];
  protected readonly tints: ReadonlyArray<{ id: SettingsGlassTint; label: string }> = [
    { id: 'clear', label: 'Clear' },
    { id: 'azure', label: 'Azure' },
    { id: 'violet', label: 'Violet' },
    { id: 'mint', label: 'Mint' },
    { id: 'smoke', label: 'Smoke' },
    { id: 'rose', label: 'Rose' },
    { id: 'amber', label: 'Amber' },
    { id: 'ocean', label: 'Ocean' },
  ];
  protected readonly spans: readonly LayoutSpan[] = ['1x1', '2x1', '3x1', 'auto'];
  protected readonly editableWidgets: ReadonlyArray<{
    id: 'media' | 'cpu';
    label: string;
    span: LayoutSpan;
  }> = [
    { id: 'media', label: 'Media', span: '2x1' },
    { id: 'cpu', label: 'Statistiche PC', span: '1x1' },
  ];

  protected setTheme(theme: SettingsTheme): void {
    this.theme.setTheme(theme);
  }

  protected setSize(size: SettingsSize): void {
    this.theme.setSize(size);
  }

  protected setPosition(position: SettingsPosition): void {
    this.theme.setPosition(position);
  }

  protected applyGlassPreset(preset: (typeof SETTINGS_GLASS_PRESETS)[number]): void {
    this.theme.setGlassPreset(preset);
  }

  protected changeTint(event: Event): void {
    const input = event.target;
    if (!(input instanceof HTMLSelectElement)) {
      return;
    }
    const tint = this.tints.find((candidate) => candidate.id === input.value)?.id;
    if (tint) {
      this.theme.update({ glassTint: tint });
    }
  }

  protected changeAccent(event: Event): void {
    const input = event.target;
    if (input instanceof HTMLInputElement && /^#[\da-f]{6}$/i.test(input.value)) {
      this.theme.update({ accent: input.value.toUpperCase() });
    }
  }

  protected changeSlider(
    setting: 'glassFrostLevel' | 'dockRadius' | 'glassRefraction' | 'dockOffset',
    event: Event,
  ): void {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || !Number.isFinite(input.valueAsNumber)) {
      return;
    }
    const value = input.valueAsNumber;
    switch (setting) {
      case 'glassFrostLevel':
        this.theme.update({ glassFrostLevel: value });
        break;
      case 'dockRadius':
        this.theme.update({ dockRadius: value });
        break;
      case 'glassRefraction':
        this.theme.update({ glassRefraction: value });
        break;
      case 'dockOffset':
        this.theme.update({ dockOffset: value });
        break;
    }
  }

  protected setBoolean(
    setting:
      | 'clearMode'
      | 'musicAmbiance'
      | 'glassBulge'
      | 'autoHideDock'
      | 'dockAllMonitors'
      | 'hideOnFullscreen'
      | 'hideOnMaximized'
      | 'bassVisualizer',
    event: Event,
  ): void {
    const input = event.target;
    if (!(input instanceof HTMLInputElement)) {
      return;
    }
    switch (setting) {
      case 'clearMode':
        this.theme.update({ clearMode: input.checked });
        break;
      case 'musicAmbiance':
        this.theme.update({ musicAmbiance: input.checked });
        break;
      case 'glassBulge':
        this.theme.update({ glassBulge: input.checked });
        break;
      case 'autoHideDock':
        this.theme.update(
          input.checked
            ? { windowOverlap: 'float', autoHideDock: true }
            : { autoHideDock: false },
        );
        break;
      case 'dockAllMonitors':
        this.theme.update({
          dockAllMonitors: !input.checked,
          monitor: input.checked ? null : this.theme.settings()?.monitor ?? null,
          monitorPinned: input.checked ? false : this.theme.settings()?.monitorPinned ?? false,
        });
        break;
      case 'hideOnFullscreen':
        this.theme.update({ hideOnFullscreen: input.checked });
        break;
      case 'hideOnMaximized':
        this.theme.update({ hideOnMaximized: input.checked });
        break;
      case 'bassVisualizer':
        this.theme.update({ bassVisualizer: input.checked });
        break;
    }
  }

  protected selectMonitor(event: Event): void {
    const input = event.target;
    if (input instanceof HTMLSelectElement) {
      this.theme.update({
        monitor: input.value || null,
        monitorPinned: input.value.length > 0,
      });
    }
  }

  protected resetAppearance(): void {
    this.theme.update({
      theme: 'beige',
      size: 'medium',
      position: 'bottom',
      glassTint: 'clear',
      glassFrostLevel: 0.2,
      glassRefraction: 1,
      accent: '#0A84FF',
      dockRadius: 22,
      dockOffset: 10,
      clearMode: false,
      musicAmbiance: false,
      glassBulge: true,
      bassVisualizer: false,
    });
  }

  protected setSettingsView(view: 'appearance' | 'layout'): void {
    this.activeSettingsView.set(view);
  }

  protected layoutLabel(widgetId: string): string {
    return this.editableWidgets.find((widget) => widget.id === widgetId)?.label ?? widgetId;
  }

  protected moveLayoutEntry(index: number, offset: -1 | 1): void {
    const layout = this.theme.layout();
    if (!layout) {
      return;
    }
    const target = index + offset;
    if (target < 0 || target >= layout.length) {
      return;
    }
    const reordered = [...layout];
    [reordered[index], reordered[target]] = [reordered[target], reordered[index]];
    this.theme.updateLayout(reordered);
  }

  protected removeLayoutEntry(instanceId: string): void {
    const layout = this.theme.layout();
    if (layout) {
      this.theme.updateLayout(layout.filter((entry) => entry.instanceId !== instanceId));
    }
  }

  protected changeLayoutSpan(instanceId: string, event: Event): void {
    const input = event.target;
    if (!(input instanceof HTMLSelectElement)) {
      return;
    }
    const span = this.spans.find((candidate) => candidate === input.value);
    const layout = this.theme.layout();
    if (!span || !layout) {
      return;
    }
    this.theme.updateLayout(
      layout.map((entry) => (entry.instanceId === instanceId ? { ...entry, span } : entry)),
    );
  }

  protected addWidget(widgetId: 'media' | 'cpu'): void {
    const layout = this.theme.layout();
    const widget = this.editableWidgets.find((candidate) => candidate.id === widgetId);
    if (!layout || !widget || layout.some((entry) => entry.widgetId === widgetId)) {
      return;
    }
    const entry: LayoutEntry = {
      instanceId: `${widgetId}-${Date.now()}-${++this.nextWidgetInstance}`,
      widgetId,
      span: widget.span,
    };
    this.theme.updateLayout([...layout, entry]);
  }

  protected isWidgetAvailable(widgetId: 'media' | 'cpu'): boolean {
    return !this.theme.layout()?.some((entry) => entry.widgetId === widgetId);
  }
}
