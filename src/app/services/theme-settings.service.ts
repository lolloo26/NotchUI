import { DOCUMENT } from '@angular/common';
import { effect, Injectable, inject } from '@angular/core';
import { LayoutEntry } from './layout-model';
import {
  SettingsDocument,
  SettingsGlassTint,
  SettingsPatch,
  SettingsPosition,
  SettingsSize,
  SettingsTheme,
} from './settings-model';
import { IslandPositionService } from './island-position.service';
import { IslandSocketService } from './island-socket.service';

interface ThemeTokens {
  surface: string;
  border: string;
  card: string;
  cardBorder: string;
  hover: string;
  text: string;
  muted: string;
  faint: string;
  track: string;
  menu: string;
  shadow: string;
  backdrop: string;
  rgb: string;
  textRgb: string;
  mutedRgb: string;
  edgeRgb: string;
  light: boolean;
}

interface DockMetrics {
  height: number;
  padding: number;
  paddingX: number;
  gap: number;
  unit: number;
  radius: number;
  icon: number;
  font: number;
  small: number;
  large: number;
}

interface DockPlacementRequest {
  key: string;
  position: SettingsPosition;
  monitor: string | null;
  offset: number;
  dockHeight: number;
  dockWidth: number;
}

const DOCK_METRICS: Record<SettingsSize, DockMetrics> = {
  xs: {
    height: 34,
    padding: 3,
    paddingX: 6,
    gap: 4,
    unit: 76,
    radius: 17,
    icon: 20,
    font: 11,
    small: 9,
    large: 14,
  },
  compact: {
    height: 40,
    padding: 4,
    paddingX: 8,
    gap: 5,
    unit: 86,
    radius: 20,
    icon: 24,
    font: 12,
    small: 10,
    large: 15,
  },
  medium: {
    height: 48,
    padding: 5,
    paddingX: 10,
    gap: 6,
    unit: 100,
    radius: 22,
    icon: 30,
    font: 13,
    small: 11,
    large: 17,
  },
  large: {
    height: 58,
    padding: 6,
    paddingX: 12,
    gap: 7,
    unit: 116,
    radius: 22,
    icon: 36,
    font: 14,
    small: 12,
    large: 19,
  },
};

const OPAQUE_TILES: Partial<Record<SettingsTheme, string>> = {
  obsidian: '#141414',
  cobalt: '#233C96',
  purple: '#451B71',
  teal: '#2C6D6C',
  frost: '#E6E6E6',
  rose: '#D35077',
  orange: '#E46731',
  cerulean: '#137FA8',
};

const TINT_PALETTES: Record<SettingsGlassTint, readonly [string, string, string] | null> = {
  clear: null,
  azure: ['oklch(62% 0.19 250)', 'oklch(54% 0.21 262)', 'oklch(70% 0.15 228)'],
  violet: ['oklch(56% 0.25 295)', 'oklch(48% 0.26 288)', 'oklch(64% 0.22 315)'],
  mint: ['oklch(70% 0.17 162)', 'oklch(60% 0.16 168)', 'oklch(76% 0.14 150)'],
  smoke: ['oklch(40% 0.02 260)', 'oklch(24% 0.015 260)', 'oklch(32% 0.02 255)'],
  rose: ['oklch(66% 0.17 2)', 'oklch(58% 0.19 355)', 'oklch(72% 0.13 15)'],
  amber: ['oklch(74% 0.15 75)', 'oklch(64% 0.16 60)', 'oklch(80% 0.12 90)'],
  ocean: ['oklch(52% 0.12 215)', 'oklch(42% 0.11 230)', 'oklch(62% 0.10 200)'],
};

const GLASS_PRESETS: ReadonlyArray<{
  label: string;
  theme: SettingsTheme;
  glassFrostLevel: number;
  glassRefraction: number;
  glassTint: SettingsGlassTint;
}> = [
  {
    label: 'Calibrated',
    theme: 'liquid-glass',
    glassFrostLevel: 0.2,
    glassRefraction: 1,
    glassTint: 'clear',
  },
  {
    label: 'Optical',
    theme: 'liquid-glass',
    glassFrostLevel: 0,
    glassRefraction: 1.4,
    glassTint: 'clear',
  },
  {
    label: 'Frost',
    theme: 'liquid-glass',
    glassFrostLevel: 0.85,
    glassRefraction: 0.8,
    glassTint: 'clear',
  },
  {
    label: 'Smoked',
    theme: 'matte-glass',
    glassFrostLevel: 0.55,
    glassRefraction: 1,
    glassTint: 'smoke',
  },
  {
    label: 'Lagoon',
    theme: 'liquid-glass',
    glassFrostLevel: 0.3,
    glassRefraction: 1.2,
    glassTint: 'ocean',
  },
  {
    label: 'Blush',
    theme: 'liquid-glass',
    glassFrostLevel: 0.35,
    glassRefraction: 1.1,
    glassTint: 'rose',
  },
];

export const SETTINGS_THEMES: ReadonlyArray<{
  id: SettingsTheme;
  label: string;
  preview: string;
}> = [
  {
    id: 'liquid-glass',
    label: 'Liquid glass',
    preview: 'linear-gradient(135deg, #586776, #101218 68%)',
  },
  {
    id: 'matte-glass',
    label: 'Matte glass',
    preview: 'linear-gradient(135deg, #52545b, #0e0f14 68%)',
  },
  {
    id: 'album',
    label: 'Album',
    preview: 'linear-gradient(135deg, #d65b78, #532e91 48%, #101218)',
  },
  { id: 'white', label: 'White', preview: '#f7f6f1' },
  { id: 'beige', label: 'Beige', preview: '#f0ebe4' },
  { id: 'black', label: 'Black', preview: '#000' },
  { id: 'obsidian', label: 'Obsidian', preview: '#141414' },
  { id: 'cobalt', label: 'Cobalt', preview: '#233c96' },
  { id: 'purple', label: 'Purple', preview: '#451b71' },
  { id: 'teal', label: 'Teal', preview: '#2c6d6c' },
  { id: 'frost', label: 'Frost', preview: '#e6e6e6' },
  { id: 'rose', label: 'Rose', preview: '#d35077' },
  { id: 'orange', label: 'Orange', preview: '#e46731' },
  { id: 'cerulean', label: 'Cerulean', preview: '#137fa8' },
  {
    id: 'transparent',
    label: 'Transparent',
    preview: 'repeating-conic-gradient(#767676 0% 25%, #aaa 0% 50%) 0 / 10px 10px',
  },
];

export const SETTINGS_GLASS_PRESETS = GLASS_PRESETS;

function rgbChannels(hex: string): [number, number, number] {
  return [
    Number.parseInt(hex.slice(1, 3), 16),
    Number.parseInt(hex.slice(3, 5), 16),
    Number.parseInt(hex.slice(5, 7), 16),
  ];
}

function rgbString(hex: string): string {
  return rgbChannels(hex).join(' ');
}

function isLightColor(hex: string): boolean {
  const [red, green, blue] = rgbChannels(hex).map((channel) => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue > 0.42;
}

function getThemeTokens(theme: SettingsTheme): ThemeTokens {
  if (theme === 'album') {
    return getThemeTokens('liquid-glass');
  }
  if (theme === 'liquid-glass') {
    return {
      surface: 'rgba(16, 18, 24, 0.30)',
      border: 'rgb(255 255 255 / 0.2)',
      card: 'rgb(255 255 255 / 0.045)',
      cardBorder: 'rgb(255 255 255 / 0.14)',
      hover: 'rgb(255 255 255 / 0.09)',
      text: '#F5F5F7',
      muted: 'rgba(235, 235, 245, 0.7)',
      faint: 'rgba(235, 235, 245, 0.4)',
      track: 'rgb(255 255 255 / 0.16)',
      menu: 'linear-gradient(180deg, rgb(255 255 255 / 0.1), rgb(255 255 255 / 0.02) 42%, transparent), rgba(28, 30, 36, 0.8)',
      shadow: '0 10px 36px rgb(0 0 0 / 0.3), inset 0 1px 0 rgb(255 255 255 / 0.2)',
      backdrop: 'saturate(180%)',
      rgb: '16 18 24',
      textRgb: '245 245 247',
      mutedRgb: '235 235 245',
      edgeRgb: '255 255 255',
      light: false,
    };
  }
  if (theme === 'matte-glass') {
    return {
      surface: 'rgba(14, 15, 20, 0.42)',
      border: 'rgb(255 255 255 / 0.14)',
      card: 'rgb(255 255 255 / 0.06)',
      cardBorder: 'rgb(255 255 255 / 0.09)',
      hover: 'rgb(255 255 255 / 0.12)',
      text: '#F2F2F5',
      muted: 'rgba(232, 232, 240, 0.66)',
      faint: 'rgba(232, 232, 240, 0.38)',
      track: 'rgb(255 255 255 / 0.13)',
      menu: 'linear-gradient(180deg, rgb(255 255 255 / 0.06), transparent), rgba(26, 27, 32, 0.88)',
      shadow: '0 10px 40px rgb(0 0 0 / 0.36), inset 0 1px 0 rgb(255 255 255 / 0.12)',
      backdrop: 'saturate(160%)',
      rgb: '14 15 20',
      textRgb: '242 242 245',
      mutedRgb: '232 232 240',
      edgeRgb: '255 255 255',
      light: false,
    };
  }
  if (theme === 'white' || theme === 'beige') {
    const white = theme === 'white';
    return {
      surface: white ? 'oklch(98% 0.004 95 / 0.92)' : '#F0EBE4',
      border: white ? 'rgb(0 0 0 / 0.07)' : 'rgb(60 40 20 / 0.09)',
      card: white ? 'oklch(94.5% 0.005 95 / 0.9)' : 'oklch(88.6% 0.017 70)',
      cardBorder: white ? 'rgb(0 0 0 / 0.04)' : 'rgb(60 40 20 / 0.06)',
      hover: white ? 'oklch(91% 0.006 95 / 0.95)' : 'oklch(85.5% 0.02 70)',
      text: white ? '#111113' : '#1d1813',
      muted: white ? 'rgba(60, 60, 67, 0.7)' : 'rgb(70 55 40 / 0.72)',
      faint: white ? 'rgba(60, 60, 67, 0.4)' : 'rgb(70 55 40 / 0.42)',
      track: white ? 'rgb(0 0 0 / 0.08)' : 'rgb(60 40 20 / 0.09)',
      menu: white ? 'oklch(98.5% 0.004 95 / 0.97)' : '#F0EBE4',
      shadow: white
        ? '0 8px 28px rgb(0 0 0 / 0.12), inset 0 1px 0 rgb(255 255 255 / 0.85)'
        : '0 8px 28px rgb(60 40 20 / 0.14), inset 0 1px 0 rgb(255 255 255 / 0.8)',
      backdrop: white ? 'blur(20px) saturate(160%)' : 'blur(20px) saturate(140%)',
      rgb: white ? '250 249 245' : '240 235 228',
      textRgb: '17 17 19',
      mutedRgb: white ? '60 60 67' : '70 55 40',
      edgeRgb: '60 40 20',
      light: true,
    };
  }
  if (theme === 'black') {
    return {
      surface: '#000000',
      border: 'transparent',
      card: '#000000',
      cardBorder: 'transparent',
      hover: 'rgb(255 255 255 / 0.12)',
      text: '#F4F4F5',
      muted: 'rgba(228, 228, 231, 0.6)',
      faint: 'rgba(228, 228, 231, 0.32)',
      track: 'rgb(255 255 255 / 0.12)',
      menu: '#000000',
      shadow: 'none',
      backdrop: 'none',
      rgb: '0 0 0',
      textRgb: '244 244 245',
      mutedRgb: '228 228 231',
      edgeRgb: '255 255 255',
      light: false,
    };
  }
  if (theme === 'transparent') {
    return {
      surface: 'transparent',
      border: 'rgb(255 255 255 / 0.18)',
      card: 'rgb(255 255 255 / 0.06)',
      cardBorder: 'rgb(255 255 255 / 0.1)',
      hover: 'rgb(255 255 255 / 0.1)',
      text: '#FFFFFF',
      muted: 'rgb(255 255 255 / 0.82)',
      faint: 'rgb(255 255 255 / 0.55)',
      track: 'rgb(255 255 255 / 0.28)',
      menu: 'linear-gradient(180deg in oklch, rgb(255 255 255 / 0.08), rgb(255 255 255 / 0) 42%), rgba(24, 26, 32, 0.86)',
      shadow: 'none',
      backdrop: 'none',
      rgb: '0 0 0',
      textRgb: '255 255 255',
      mutedRgb: '255 255 255',
      edgeRgb: '255 255 255',
      light: false,
    };
  }

  const tile = OPAQUE_TILES[theme] ?? '#141414';
  const light = isLightColor(tile);
  const text = light ? '#111113' : '#F5F5F7';
  const textRgb = rgbString(text);
  return {
    surface: tile,
    border: 'transparent',
    card: `color-mix(in oklch, ${tile}, ${light ? 'black 5%' : 'white 8%'})`,
    cardBorder: 'transparent',
    hover: `color-mix(in oklch, ${tile}, ${light ? 'black 9%' : 'white 14%'})`,
    text,
    muted: `color-mix(in srgb, ${text} 72%, transparent)`,
    faint: `color-mix(in srgb, ${text} 42%, transparent)`,
    track: light ? 'rgb(0 0 0 / 0.09)' : 'rgb(255 255 255 / 0.12)',
    menu: tile,
    shadow: light ? '0 8px 28px rgb(0 0 0 / 0.14)' : '0 10px 36px rgb(0 0 0 / 0.4)',
    backdrop: 'blur(20px) saturate(140%)',
    rgb: rgbString(tile),
    textRgb,
    mutedRgb: textRgb,
    edgeRgb: textRgb,
    light,
  };
}

@Injectable({ providedIn: 'root' })
export class ThemeSettingsService {
  private readonly document = inject(DOCUMENT);
  private readonly socket = inject(IslandSocketService);
  private readonly position = inject(IslandPositionService);
  private appliedPlacement = '';
  private desiredPlacement: DockPlacementRequest | null = null;
  private placementInFlight = false;
  private albumColor = '#596579';
  private sampledThumbnail: string | null = null;

  readonly settings = this.socket.settings;
  readonly saveStatus = this.socket.settingsSyncStatus.asReadonly();
  readonly saveError = this.socket.settingsError.asReadonly();
  readonly layout = this.socket.layout;
  readonly layoutSaveStatus = this.socket.layoutSyncStatus.asReadonly();
  readonly layoutError = this.socket.layoutError.asReadonly();
  readonly monitors = this.position.monitors;

  constructor() {
    effect(() => this.applySettings(this.settings(), this.layout(), this.socket.media()));
  }

  update(patch: SettingsPatch): boolean {
    return this.socket.updateSettings(patch);
  }

  updateLayout(layout: readonly LayoutEntry[]): boolean {
    return this.socket.updateLayout(layout);
  }

  setTheme(theme: SettingsTheme): boolean {
    return this.update({ theme });
  }

  setSize(size: SettingsSize): boolean {
    return this.update({ size });
  }

  setPosition(position: SettingsPosition): boolean {
    return this.update({ position });
  }

  setGlassPreset(preset: (typeof GLASS_PRESETS)[number]): boolean {
    return this.update({
      theme: preset.theme,
      glassFrostLevel: preset.glassFrostLevel,
      glassRefraction: preset.glassRefraction,
      glassTint: preset.glassTint,
    });
  }

  private applySettings(
    settings: SettingsDocument | null,
    layout: readonly LayoutEntry[] | null,
    media: ReturnType<IslandSocketService['media']>,
  ): void {
    const theme = settings?.theme ?? 'beige';
    this.sampleAlbumColor(media.thumbnail);
    const palette = getThemeTokens(theme);
    const albumRgb = rgbString(this.albumColor);
    const size = settings?.size ?? 'medium';
    const metrics = DOCK_METRICS[size];
    const radius = Math.min(settings?.dockRadius ?? metrics.radius, metrics.height / 2);
    const tint = TINT_PALETTES[settings?.glassTint ?? 'clear'];
    const frost = settings?.glassFrostLevel ?? 0.2;
    const mediaSlot = layout?.find((entry) => entry.widgetId === 'media');
    const dockWidth = mediaSlot
      ? mediaSlot.span === '1x1'
        ? metrics.unit
        : mediaSlot.span === '3x1'
          ? 3 * metrics.unit + 2 * metrics.gap
          : 2 * metrics.unit + metrics.gap
      : metrics.unit;
    const nativeDockWidth =
      settings?.position === 'left' || settings?.position === 'right'
        ? Math.min(dockWidth, 300)
        : dockWidth;
    const root = this.document.documentElement;
    root.dataset['theme'] = theme;
    root.dataset['size'] = size;
    root.style.colorScheme = palette.light ? 'light' : 'dark';
    root.dir = settings?.language === 'ar' || settings?.language === 'fa' ? 'rtl' : 'ltr';

    const variables: Record<string, string> = {
      '--dock-surface':
        theme === 'album'
          ? `color-mix(in srgb, ${this.albumColor} 24%, rgba(16, 18, 24, 0.82))`
          : palette.surface,
      '--dock-border':
        theme === 'album'
          ? `color-mix(in srgb, ${this.albumColor} 42%, rgb(255 255 255 / 0.2))`
          : palette.border,
      '--dock-card':
        theme === 'album'
          ? `color-mix(in srgb, ${this.albumColor} 14%, rgb(255 255 255 / 0.045))`
          : palette.card,
      '--dock-card-border':
        theme === 'album'
          ? `color-mix(in srgb, ${this.albumColor} 32%, rgb(255 255 255 / 0.14))`
          : palette.cardBorder,
      '--dock-card-hover':
        theme === 'album'
          ? `color-mix(in srgb, ${this.albumColor} 22%, rgb(255 255 255 / 0.09))`
          : palette.hover,
      '--dock-text': palette.text,
      '--dock-text-muted': palette.muted,
      '--dock-text-faint': palette.faint,
      '--dock-track': palette.track,
      '--dock-menu':
        theme === 'album'
          ? `color-mix(in srgb, ${this.albumColor} 20%, rgba(28, 30, 36, 0.92))`
          : palette.menu,
      '--dock-shadow': palette.shadow,
      '--dock-backdrop': palette.backdrop,
      '--dock-backdrop-filter':
        theme === 'liquid-glass'
          ? `blur(${Math.round(8 + frost * 162)}px) saturate(180%)`
          : theme === 'matte-glass'
            ? `blur(${Math.round(8 + frost * 162)}px) saturate(160%)`
            : palette.backdrop,
      '--dock-surface-sheen':
        theme === 'transparent' || theme === 'black'
          ? 'none'
          : 'linear-gradient(165deg, rgb(255 255 255 / 0.08), transparent 42%)',
      '--dock-highlight':
        theme === 'transparent' || theme === 'black'
          ? 'none'
          : 'linear-gradient(180deg, rgb(255 255 255 / 0.22), rgb(255 255 255 / 0.06) 1px, transparent 38%)',
      '--dock-text-shadow':
        theme === 'transparent' ? '0 1px 2px rgb(0 0 0 / 0.55), 0 0 1px rgb(0 0 0 / 0.4)' : 'none',
      '--dock-icon-shadow':
        theme === 'transparent' ? 'drop-shadow(0 1px 1.5px rgb(0 0 0 / 0.5))' : 'none',
      '--dock-height': `${metrics.height}px`,
      '--dock-padding': `${metrics.padding}px`,
      '--dock-padding-x': `${metrics.paddingX}px`,
      '--dock-gap': `${metrics.gap}px`,
      '--dock-unit': `${metrics.unit}px`,
      '--dock-radius': `${radius}px`,
      '--dock-card-radius': `${Math.max(8, radius - metrics.padding - 1)}px`,
      '--dock-icon-size': `${metrics.icon}px`,
      '--dock-font-size': `${metrics.font}px`,
      '--dock-small-size': `${metrics.small}px`,
      '--dock-large-size': `${metrics.large}px`,
      '--dock-width': `${nativeDockWidth}px`,
      '--glass-frost': String(frost),
      '--glass-blur': `${Math.round(8 + frost * 162)}px`,
      '--glass-refraction': String(settings?.glassRefraction ?? 1),
      '--glass-tint-layer':
        theme === 'album'
          ? `linear-gradient(130deg, color-mix(in srgb, ${this.albumColor} 28%, transparent), transparent 72%)`
          : tint
            ? `linear-gradient(130deg, color-mix(in srgb, ${tint[0]} 18%, transparent) 0%, color-mix(in srgb, ${tint[1]} 18%, transparent) 52%, color-mix(in srgb, ${tint[2]} 18%, transparent) 100%)`
            : 'none',
      '--island-bg-rgb': theme === 'album' ? albumRgb : palette.rgb,
      '--island-opacity': '1',
      '--island-blur': `${Math.round(8 + frost * 162)}px`,
      '--island-border-opacity': '1',
      '--island-reflection-opacity': theme === 'transparent' ? '0' : '0.2',
      '--island-text-rgb': palette.textRgb,
      '--island-muted-rgb': palette.mutedRgb,
      '--island-edge-rgb': palette.edgeRgb,
      '--island-highlight-rgb': '255 255 255',
      '--island-accent-rgb':
        theme === 'album'
          ? albumRgb
          : /^#[\da-f]{6}$/i.test(settings?.accent ?? '')
            ? rgbString(settings?.accent ?? '#0A84FF')
            : '10 132 255',
      '--island-positive-rgb': palette.light ? '30 123 88' : '48 209 88',
      '--island-info-rgb': palette.light ? '42 118 140' : '10 132 255',
      '--island-warning-rgb': '255 179 64',
      '--island-danger-rgb': palette.light ? '163 48 59' : '255 69 58',
      '--island-purple-rgb': '191 90 242',
    };

    for (const [name, value] of Object.entries(variables)) {
      root.style.setProperty(name, value);
    }

    if (settings !== null) {
      this.position.setHideOnFullscreen(settings.hideOnFullscreen);
      this.position.setHideOnMaximized(settings.hideOnMaximized);
      const placementKey = [
        settings.position,
        settings.monitor ?? '',
        settings.dockOffset,
        metrics.height,
        nativeDockWidth,
      ].join(':');
      this.desiredPlacement = {
        key: placementKey,
        position: settings.position,
        monitor: settings.monitor,
        offset: settings.dockOffset,
        dockHeight: metrics.height,
        dockWidth: nativeDockWidth,
      };
      this.reconcilePlacement();
    }
  }

  private sampleAlbumColor(thumbnail: string | null): void {
    if (thumbnail === this.sampledThumbnail) {
      return;
    }

    this.sampledThumbnail = thumbnail;
    this.albumColor = '#596579';
    if (!thumbnail?.startsWith('data:image/')) {
      return;
    }

    const image = this.document.createElement('img');
    image.onload = () => {
      const canvas = this.document.createElement('canvas');
      canvas.width = 24;
      canvas.height = 24;
      const context = canvas.getContext('2d', { willReadFrequently: true });
      if (!context) {
        console.warn('Unable to sample the album artwork color: canvas is unavailable.');
        return;
      }

      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      try {
        const color = this.findAlbumColor(
          context.getImageData(0, 0, canvas.width, canvas.height).data,
        );
        if (color && thumbnail === this.sampledThumbnail) {
          this.albumColor = color;
          this.applySettings(this.settings(), this.layout(), this.socket.media());
        }
      } catch (error) {
        console.warn('Unable to sample the album artwork color.', error);
      }
    };
    image.onerror = () => {
      console.warn('Unable to load album artwork for dynamic theme.');
    };
    image.src = thumbnail;
  }

  private findAlbumColor(pixels: Uint8ClampedArray): string | null {
    const buckets = new Map<number, { count: number; red: number; green: number; blue: number }>();
    for (let index = 0; index < pixels.length; index += 4) {
      const red = pixels[index];
      const green = pixels[index + 1];
      const blue = pixels[index + 2];
      const maximum = Math.max(red, green, blue);
      const minimum = Math.min(red, green, blue);
      const saturation = maximum === 0 ? 0 : (maximum - minimum) / maximum;
      if (saturation < 0.2 || maximum < 40 || maximum > 242) {
        continue;
      }

      const key = ((red >> 5) << 6) | ((green >> 5) << 3) | (blue >> 5);
      const bucket = buckets.get(key) ?? { count: 0, red: 0, green: 0, blue: 0 };
      bucket.count += 1;
      bucket.red += red;
      bucket.green += green;
      bucket.blue += blue;
      buckets.set(key, bucket);
    }

    let dominant: { count: number; red: number; green: number; blue: number } | null = null;
    for (const bucket of buckets.values()) {
      if (dominant === null || bucket.count > dominant.count) {
        dominant = bucket;
      }
    }
    if (!dominant) {
      return null;
    }

    const channel = (total: number): string =>
      Math.round(total / dominant.count)
        .toString(16)
        .padStart(2, '0');
    return `#${channel(dominant.red)}${channel(dominant.green)}${channel(dominant.blue)}`;
  }

  private reconcilePlacement(): void {
    const request = this.desiredPlacement;
    if (request === null || this.placementInFlight || request.key === this.appliedPlacement) {
      return;
    }

    this.placementInFlight = true;
    void this.position
      .applyDockPlacement(
        request.position,
        request.monitor,
        request.offset,
        request.dockHeight,
        request.dockWidth,
      )
      .then((applied) => {
        this.placementInFlight = false;
        if (applied) {
          this.appliedPlacement = request.key;
        }
        if (this.desiredPlacement?.key !== request.key) {
          this.reconcilePlacement();
        }
      });
  }
}
