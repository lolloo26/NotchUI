import { DOCUMENT } from '@angular/common';
import { effect, Injectable, inject, signal } from '@angular/core';
import { invoke, isTauri } from '@tauri-apps/api/core';

export type AppearancePresetId =
  | 'island'
  | 'liquid'
  | 'dark'
  | 'opaque'
  | 'ice'
  | 'aurora'
  | 'sunset'
  | 'neon'
  | 'sakura'
  | 'custom';

export interface AppearanceSettings {
  preset: AppearancePresetId;
  color: string;
  /** Colore accento personalizzato; `null` = automatico in base allo sfondo. */
  accent: string | null;
  opacity: number;
  blur: number;
  borderOpacity: number;
  reflectionOpacity: number;
}

type PresetAppearance = Omit<AppearanceSettings, 'preset'>;
type BuiltInPreset = Exclude<AppearancePresetId, 'custom'>;

const STORAGE_KEY = 'notchui.appearance';

export const DEFAULT_APPEARANCE_SETTINGS: AppearanceSettings = {
  preset: 'island',
  color: '#000000',
  accent: '#f5f5f7',
  opacity: 1,
  blur: 0,
  borderOpacity: 0.08,
  reflectionOpacity: 0.04,
};

const PRESET_VALUES: Record<BuiltInPreset, PresetAppearance> = {
  island: {
    color: '#000000',
    accent: '#f5f5f7',
    opacity: 1,
    blur: 0,
    borderOpacity: 0.08,
    reflectionOpacity: 0.04,
  },
  liquid: {
    color: '#141a26',
    accent: null,
    opacity: 0.46,
    blur: 28,
    borderOpacity: 0.36,
    reflectionOpacity: 0.3,
  },
  dark: {
    color: '#171920',
    accent: null,
    opacity: 0.72,
    blur: 20,
    borderOpacity: 0.26,
    reflectionOpacity: 0.2,
  },
  opaque: {
    color: '#101217',
    accent: null,
    opacity: 0.95,
    blur: 0,
    borderOpacity: 0.2,
    reflectionOpacity: 0.1,
  },
  ice: {
    color: '#eaf2f8',
    accent: null,
    opacity: 0.56,
    blur: 26,
    borderOpacity: 0.5,
    reflectionOpacity: 0.44,
  },
  aurora: {
    color: '#0b2a2c',
    accent: '#5ee6c0',
    opacity: 0.58,
    blur: 26,
    borderOpacity: 0.34,
    reflectionOpacity: 0.26,
  },
  sunset: {
    color: '#3a1a24',
    accent: '#ffb070',
    opacity: 0.6,
    blur: 24,
    borderOpacity: 0.32,
    reflectionOpacity: 0.28,
  },
  neon: {
    color: '#120a24',
    accent: '#ff5fd2',
    opacity: 0.74,
    blur: 22,
    borderOpacity: 0.44,
    reflectionOpacity: 0.18,
  },
  sakura: {
    color: '#fbe4ec',
    accent: '#c2185b',
    opacity: 0.62,
    blur: 26,
    borderOpacity: 0.5,
    reflectionOpacity: 0.42,
  },
};

function isBuiltInPreset(value: unknown): value is BuiltInPreset {
  return typeof value === 'string' && Object.hasOwn(PRESET_VALUES, value);
}

export const APPEARANCE_PRESETS: ReadonlyArray<{
  id: BuiltInPreset;
  label: string;
  description: string;
  color: string;
}> = [
  {
    id: 'island',
    label: 'Dynamic Island',
    description: 'Nero pieno, come su iPhone',
    color: '#000000',
  },
  { id: 'liquid', label: 'Liquid Glass', description: 'Chiaro e riflettente', color: '#141a26' },
  { id: 'dark', label: 'Vetro Scuro', description: 'Equilibrato', color: '#171920' },
  { id: 'opaque', label: 'Opaco', description: 'Compatto e discreto', color: '#101217' },
  { id: 'ice', label: 'Ghiaccio', description: 'Freddo e luminoso', color: '#eaf2f8' },
  { id: 'aurora', label: 'Aurora', description: 'Verde acqua boreale', color: '#0b2a2c' },
  { id: 'sunset', label: 'Tramonto', description: 'Caldo e ambrato', color: '#3a1a24' },
  { id: 'neon', label: 'Neon', description: 'Cyber notturno', color: '#120a24' },
  { id: 'sakura', label: 'Sakura', description: 'Rosa chiaro', color: '#fbe4ec' },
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

export const ACCENT_COLORS: ReadonlyArray<{
  name: string;
  value: string;
}> = [
  { name: 'Lavanda', value: '#b0a4ff' },
  { name: 'Azzurro', value: '#5ab8ff' },
  { name: 'Menta', value: '#5ee6c0' },
  { name: 'Ambra', value: '#ffb070' },
  { name: 'Fucsia', value: '#ff5fd2' },
  { name: 'Corallo', value: '#ff6b6b' },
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
    return {
      preset: isBuiltInPreset(preset) ? preset : 'custom',
      color: isColor(parsed['color']) ? parsed['color'] : DEFAULT_APPEARANCE_SETTINGS.color,
      accent: isColor(parsed['accent']) ? parsed['accent'] : null,
      opacity: clampNumber(parsed['opacity'], 0.15, 1, DEFAULT_APPEARANCE_SETTINGS.opacity),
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

function mixChannels(
  channels: [number, number, number],
  target: number,
  amount: number,
): [number, number, number] {
  return channels.map((channel) => Math.round(channel + (target - channel) * amount)) as [
    number,
    number,
    number,
  ];
}

/**
 * Adatta l'accento scelto allo sfondo: su superfici chiare scurisce gli accenti
 * troppo luminosi, su superfici scure schiarisce quelli troppo cupi.
 */
function readableAccent(hex: string, lightSurface: boolean): [number, number, number] {
  let channels = rgbChannels(hex);
  for (let step = 0; step < 6; step += 1) {
    const value = luminance(channels);
    if (lightSurface && value > 0.22) {
      channels = mixChannels(channels, 0, 0.18);
    } else if (!lightSurface && value < 0.18) {
      channels = mixChannels(channels, 255, 0.18);
    } else {
      break;
    }
  }
  return channels;
}

@Injectable({ providedIn: 'root' })
export class ThemeSettingsService {
  private readonly document = inject(DOCUMENT);
  private readonly appearance = signal(readStoredSettings(this.document));

  readonly settings = this.appearance.asReadonly();

  private nativeBlurEnabled: boolean | null = null;

  constructor() {
    effect(() => {
      const settings = this.appearance();
      this.applyCssVariables(settings);
      this.applyNativeBlur(settings.blur > 0);
    });
  }

  setPreset(preset: BuiltInPreset): void {
    this.save({ preset, ...PRESET_VALUES[preset] });
  }

  setOpacity(opacity: number): void {
    this.save({
      ...this.appearance(),
      preset: 'custom',
      opacity: clampNumber(opacity, 0.15, 1, this.appearance().opacity),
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

  setAccent(accent: string | null): void {
    if (accent !== null && !isColor(accent)) {
      console.error('Ignoring invalid accent color.', accent);
      return;
    }
    this.save({ ...this.appearance(), preset: 'custom', accent });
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

  /**
   * Il blur CSS sfoca solo il contenuto della pagina: per sfocare le app che
   * stanno dietro l'isola serve la sfocatura nativa di Windows.
   */
  private applyNativeBlur(enabled: boolean): void {
    if (!isTauri() || this.nativeBlurEnabled === enabled) {
      return;
    }
    this.nativeBlurEnabled = enabled;
    invoke('set_native_blur', { enabled }).catch((error: unknown) => {
      this.nativeBlurEnabled = null;
      console.warn('Native blur is not available on this system.', error);
    });
  }

  private applyCssVariables(settings: AppearanceSettings): void {
    const root = this.document.documentElement;
    const base = rgbChannels(settings.color);
    const blended = base.map(
      (channel) => channel * settings.opacity + 128 * (1 - settings.opacity),
    );
    const lightSurface = luminance(blended) > 0.4;
    const accent = settings.accent
      ? readableAccent(settings.accent, lightSurface).join(' ')
      : lightSurface
        ? '85 69 165'
        : '176 164 255';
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
      '--island-accent-rgb': accent,
      // Colori di sistema in stile iOS (versioni scure su sfondi chiari).
      '--island-positive-rgb': lightSurface ? '36 138 61' : '48 209 88',
      '--island-info-rgb': lightSurface ? '0 113 164' : '100 210 255',
      '--island-danger-rgb': lightSurface ? '215 0 21' : '255 69 58',
      '--island-warning-rgb': lightSurface ? '201 52 0' : '255 159 10',
    };

    for (const [name, value] of Object.entries(variables)) {
      root.style.setProperty(name, value);
    }
  }
}
