import { DecimalPipe } from '@angular/common';
import { Component, inject } from '@angular/core';
import {
  ACCENT_COLORS,
  APPEARANCE_COLORS,
  APPEARANCE_PRESETS,
  ThemeSettingsService,
} from '../services/theme-settings.service';
import { IslandPositionService } from '../services/island-position.service';

@Component({
  imports: [DecimalPipe],
  selector: 'app-appearance-settings',
  styleUrl: './appearance-settings.css',
  templateUrl: './appearance-settings.html',
})
export class AppearanceSettings {
  protected readonly theme = inject(ThemeSettingsService);
  protected readonly position = inject(IslandPositionService);
  protected readonly presets = APPEARANCE_PRESETS;
  protected readonly colors = APPEARANCE_COLORS;
  protected readonly accents = ACCENT_COLORS;

  protected changeOpacity(event: Event): void {
    const input = event.target;
    if (input instanceof HTMLInputElement) {
      this.theme.setOpacity(input.valueAsNumber);
    }
  }

  protected changeGlassIntensity(event: Event): void {
    const input = event.target;
    if (input instanceof HTMLInputElement) {
      this.theme.setGlassIntensity(input.valueAsNumber);
    }
  }

  protected changeColor(event: Event): void {
    const input = event.target;
    if (input instanceof HTMLInputElement) {
      this.theme.setColor(input.value);
    }
  }

  protected changeAccent(event: Event): void {
    const input = event.target;
    if (input instanceof HTMLInputElement) {
      this.theme.setAccent(input.value);
    }
  }

  protected changePositionLock(event: Event): void {
    const input = event.target;
    if (input instanceof HTMLInputElement) {
      this.position.setLocked(input.checked);
    }
  }
}
