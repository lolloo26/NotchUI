import { DOCUMENT } from '@angular/common';
import { effect, Injectable, inject, signal } from '@angular/core';

export type AppearancePresetId = 'liquid' | 'dark' | 'opaque' | 'ice' | 'custom';

export interface AppearanceSettings {
  preset: AppearancePresetId;
  color: string;
  opacity: number;
  blur: number;
  borderOpacity: number;
  reflectionOpacity: number;
}

type PresetAppearance = Omit<AppearanceSettings, 'preset'>;
type BuiltInPreset = Exclude<AppearancePresetId, 'custom'>;

const STORAGE_KEY = 'notchui.appearance';

export const DEFAULT_APPEARANCE_SETTINGS: AppearanceSettings = {
  preset: 'liquid',
  color: '#141a26',
  opacity: 0.46,
  blur: 28,
  borderOpacity: 0.36,
  reflectionOpacity: 0.3,
};

const PRESET_VALUES: Record<BuiltInPreset, PresetAppearance> = {
  liquid: {
    color: '#141a26',
    opacity: 0.46,
    blur: 28,
    borderOpacity: 0.36,
    reflectionOpacity: 0.3,
  },
  dark: {
    color: '#171920',
    opacity: 0.72,
    blur: 20,
    borderOpacity: 0.26,
    reflectionOpacity: 0.2,
  },
  opaque: {
    color: '#101217',
    opacity: 0.95,
    blur: 0,
    borderOpacity: 0.2,
    reflectionOpacity: 0.1,
  },
  ice: {
    color: '#eaf2f8',
    opacity: 0.56,
    blur: 26,
    borderOpacity: 0.5,
    reflectionOpacity: 0.44,
  },
};

export const APPEARANCE_PRESETS: ReadonlyArray<{
  id: BuiltInPreset;
  label: string;
  description: string;
  color: string;
}> = [
  { id: 'liquid', label: 'Liquid Glass', description: 'Chiaro e riflettente', color: '#141a26' },
  { id: 'dark', label: 'Vetro Scuro', description: 'Equilibrato', color: '#171920' },
  { id: 'opaque', label: 'Opaco', description: 'Compatto e discreto', color: '#101217' },
  { id: 'ice', label: 'Ghiaccio', description: 'Freddo e luminoso', color: '#eaf2f8' },
];

export const APPEARANCE_COLORS: ReadonlyArray<{
  name: string;
  value: string;
}> = [
  { name: 'Nero', value: '#090b10' },
  { name: 'Grafite', value: '#20232b' },
  { name: 'Blu notte', value: '#0c1930' },
  { name: 'Viola scuro', value: '#24182f' },
  { name: 'Bianco ghiaccio', value: '#eaf3fb' },
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isColor(value: unknown): value is string {
  return typeof value === 'string' && /^#[\da-f]{6}$/i.test(value);
}

function clampNumber(value: unknown, minimum: number, maximum: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.min(maximum, Math.max(minimum, value));
}

function readStoredSettings(document: Document): AppearanceSettings {
  try {
    const raw = document.defaultView?.localStorage.getItem(STORAGE_KEY);
    if (raw === null || raw === undefined) {
      return { ...DEFAULT_APPEARANCE_SETTINGS };
    }

    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) {
      throw new TypeError('Stored appearance settings must be an object.');
    }

    const preset = parsed['preset'];
    const knownPreset =
      preset === 'liquid' || preset === 'dark' || preset === 'opaque' || preset === 'ice';
    return {
      preset: knownPreset ? preset : 'custom',
      color: isColor(parsed['color']) ? parsed['color'] : DEFAULT_APPEARANCE_SETTINGS.color,
      opacity: clampNumber(parsed['opacity'], 0.15, 0.95, DEFAULT_APPEARANCE_SETTINGS.opacity),
      blur: clampNumber(parsed['blur'], 0, 32, DEFAULT_APPEARANCE_SETTINGS.blur),
      borderOpacity: clampNumber(
        parsed['borderOpacity'],
        0.08,
        0.72,
        DEFAULT_APPEARANCE_SETTINGS.borderOpacity,
      ),
      reflectionOpacity: clampNumber(
        parsed['reflectionOpacity'],
        0.04,
        0.72,
        DEFAULT_APPEARANCE_SETTINGS.reflectionOpacity,
      ),
    };
  } catch (error) {
    console.warn('Unable to load saved appearance settings; using defaults.', error);
    return { ...DEFAULT_APPEARANCE_SETTINGS };
  }
}

function rgbChannels(hex: string): [number, number, number] {
  return [
    Number.parseInt(hex.slice(1, 3), 16),
    Number.parseInt(hex.slice(3, 5), 16),
    Number.parseInt(hex.slice(5, 7), 16),
  ];
}

function luminance(channels: number[]): number {
  const linear = channels.map((channel) => {
    const normalized = channel / 255;
    return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
}

@Injectable({ providedIn: 'root' })
export class ThemeSettingsService {
  private readonly document = inject(DOCUMENT);
  private readonly appearance = signal(readStoredSettings(this.document));

  readonly settings = this.appearance.asReadonly();

  constructor() {
    effect(() => this.applyCssVariables(this.appearance()));
  }

  setPreset(preset: BuiltInPreset): void {
    this.save({ preset, ...PRESET_VALUES[preset] });
  }

  setOpacity(opacity: number): void {
    this.save({
      ...this.appearance(),
      preset: 'custom',
      opacity: clampNumber(opacity, 0.15, 0.95, this.appearance().opacity),
    });
  }

  setGlassIntensity(blur: number): void {
    const intensity = clampNumber(blur, 0, 32, this.appearance().blur);
    this.save({
      ...this.appearance(),
      preset: 'custom',
      blur: intensity,
      borderOpacity: 0.16 + (intensity / 32) * 0.28,
      reflectionOpacity: 0.08 + (intensity / 32) * 0.36,
    });
  }

  setColor(color: string): void {
    if (!isColor(color)) {
      console.error('Ignoring invalid appearance color.', color);
      return;
    }
    this.save({ ...this.appearance(), preset: 'custom', color });
  }

  reset(): void {
    this.save({ ...DEFAULT_APPEARANCE_SETTINGS });
  }

  private save(settings: AppearanceSettings): void {
    this.appearance.set(settings);
    try {
      this.document.defaultView?.localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
    } catch (error) {
      console.error('Unable to save appearance settings to local storage.', error);
    }
  }

  private applyCssVariables(settings: AppearanceSettings): void {
    const root = this.document.documentElement;
    const base = rgbChannels(settings.color);
    const blended = base.map(
      (channel) => channel * settings.opacity + 128 * (1 - settings.opacity),
    );
    const lightSurface = luminance(blended) > 0.4;
    const variables: Record<string, string> = {
      '--island-bg-rgb': base.join(' '),
      '--island-opacity': String(settings.opacity),
      '--island-blur': `${settings.blur}px`,
      '--island-border-opacity': String(settings.borderOpacity),
      '--island-reflection-opacity': String(settings.reflectionOpacity),
      '--island-text-rgb': lightSurface ? '24 31 42' : '248 248 252',
      '--island-muted-rgb': lightSurface ? '66 77 91' : '181 184 197',
      '--island-edge-rgb': lightSurface ? '38 49 62' : '255 255 255',
      '--island-highlight-rgb': '255 255 255',
      '--island-accent-rgb': lightSurface ? '85 69 165' : '176 164 255',
      '--island-positive-rgb': lightSurface ? '30 123 88' : '104 214 161',
      '--island-info-rgb': lightSurface ? '42 118 140' : '80 171 182',
      '--island-danger-rgb': lightSurface ? '163 48 59' : '255 154 154',
    };

    for (const [name, value] of Object.entries(variables)) {
      root.style.setProperty(name, value);
    }
  }
}
