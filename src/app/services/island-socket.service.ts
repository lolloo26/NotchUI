import { DestroyRef, Injectable, NgZone, inject, signal } from '@angular/core';

export type MediaStatus = 'playing' | 'paused' | 'stopped';
export type MediaCommand = 'play_pause' | 'next' | 'prev';
export type SocketStatus = 'connecting' | 'connected' | 'disconnected';
export type EqualizerPreset =
  'Flat' | 'Bass' | 'Treble' | 'Vocal' | 'Pop' | 'Rock' | 'Jazz' | 'Classic';

export type EqualizerName = EqualizerPreset | 'Custom';

export interface EqualizerState {
  preset: EqualizerName;
  bands_db: number[];
  saved: boolean;
  apo_installed: boolean;
  apo_error: string | null;
}

export const EQUALIZER_BANDS = [
  { label: '31', ariaLabel: '31 Hz' },
  { label: '63', ariaLabel: '63 Hz' },
  { label: '125', ariaLabel: '125 Hz' },
  { label: '250', ariaLabel: '250 Hz' },
  { label: '500', ariaLabel: '500 Hz' },
  { label: '1k', ariaLabel: '1 kHz' },
  { label: '2k', ariaLabel: '2 kHz' },
  { label: '4k', ariaLabel: '4 kHz' },
  { label: '8k', ariaLabel: '8 kHz' },
  { label: '16k', ariaLabel: '16 kHz' },
] as const;

export const EQUALIZER_PRESETS: ReadonlyArray<{
  name: EqualizerPreset;
  bands_db: readonly number[];
}> = [
  { name: 'Flat', bands_db: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { name: 'Bass', bands_db: [6, 5, 4, 2, 0, -1, -2, -2, -2, -2] },
  { name: 'Treble', bands_db: [-2, -2, -1, 0, 1, 2, 4, 5, 6, 6] },
  { name: 'Vocal', bands_db: [-3, -2, 0, 2, 4, 4, 2, 1, -1, -2] },
  { name: 'Pop', bands_db: [-1, 2, 4, 2, -1, -1, 2, 3, 2, 1] },
  { name: 'Rock', bands_db: [4, 3, -2, -4, -1, 2, 4, 5, 5, 5] },
  { name: 'Jazz', bands_db: [3, 2, 1, 2, -2, -2, 0, 2, 3, 4] },
  { name: 'Classic', bands_db: [4, 3, 2, 1, -1, -1, 0, 2, 3, 4] },
];

export interface MediaState {
  active: boolean;
  title: string;
  artist: string;
  status: MediaStatus;
  thumbnail: string | null;
  app_id: string | null;
  position_ms: number;
  duration_ms: number;
  last_updated_at: number;
}

export interface SystemStats {
  cpu_percent: number;
  ram_percent: number;
  ram_used_gb: number;
  ram_total_gb: number;
  gpu_name: string | null;
  gpu_util: number | null;
  gpu_temp: number | null;
  gpu_vram_used_gb: number | null;
  gpu_vram_total_gb: number | null;
}

export interface LyricsLine {
  time_ms: number;
  text: string;
}

export interface LyricsState {
  track_name: string;
  artist_name: string;
  synced: boolean;
  lines: LyricsLine[];
}

interface ServerMessage {
  type: string;
  data?: unknown;
  success?: boolean;
  error?: string;
  message?: string;
  command?: string;
}

function isServerMessage(value: unknown): value is ServerMessage {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  const message = value as Record<string, unknown>;
  return (
    typeof message['type'] === 'string' &&
    (message['success'] === undefined || typeof message['success'] === 'boolean') &&
    (message['error'] === undefined || typeof message['error'] === 'string') &&
    (message['message'] === undefined || typeof message['message'] === 'string') &&
    (message['command'] === undefined || typeof message['command'] === 'string')
  );
}

const EMPTY_MEDIA: MediaState = {
  active: false,
  title: '',
  artist: '',
  status: 'stopped',
  thumbnail: null,
  app_id: null,
  position_ms: 0,
  duration_ms: 0,
  last_updated_at: 0,
};

const EMPTY_LYRICS: LyricsState = {
  track_name: '',
  artist_name: '',
  synced: false,
  lines: [],
};

function isMediaState(value: unknown): value is MediaState {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  const media = value as Record<string, unknown>;
  return (
    typeof media['active'] === 'boolean' &&
    typeof media['title'] === 'string' &&
    typeof media['artist'] === 'string' &&
    (media['status'] === 'playing' ||
      media['status'] === 'paused' ||
      media['status'] === 'stopped') &&
    (typeof media['thumbnail'] === 'string' || media['thumbnail'] === null) &&
    (typeof media['app_id'] === 'string' || media['app_id'] === null) &&
    typeof media['position_ms'] === 'number' &&
    Number.isFinite(media['position_ms']) &&
    typeof media['duration_ms'] === 'number' &&
    Number.isFinite(media['duration_ms']) &&
    typeof media['last_updated_at'] === 'number' &&
    Number.isFinite(media['last_updated_at'])
  );
}

function isSystemStats(value: unknown): value is SystemStats {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  const stats = value as Record<string, unknown>;
  const isFiniteNumber = (field: unknown): field is number =>
    typeof field === 'number' && Number.isFinite(field);
  const isNullableNumber = (field: unknown): field is number | null =>
    field === null || isFiniteNumber(field);

  return (
    isFiniteNumber(stats['cpu_percent']) &&
    isFiniteNumber(stats['ram_percent']) &&
    isFiniteNumber(stats['ram_used_gb']) &&
    isFiniteNumber(stats['ram_total_gb']) &&
    (typeof stats['gpu_name'] === 'string' || stats['gpu_name'] === null) &&
    isNullableNumber(stats['gpu_util']) &&
    isNullableNumber(stats['gpu_temp']) &&
    isNullableNumber(stats['gpu_vram_used_gb']) &&
    isNullableNumber(stats['gpu_vram_total_gb'])
  );
}

function isLyricsState(value: unknown): value is LyricsState {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  const lyrics = value as Record<string, unknown>;
  const lines = lyrics['lines'];
  return (
    typeof lyrics['track_name'] === 'string' &&
    typeof lyrics['artist_name'] === 'string' &&
    typeof lyrics['synced'] === 'boolean' &&
    Array.isArray(lines) &&
    lines.every(isLyricsLine)
  );
}

function isLyricsLine(value: unknown): value is LyricsLine {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  const line = value as Record<string, unknown>;
  return (
    typeof line['time_ms'] === 'number' &&
    Number.isInteger(line['time_ms']) &&
    line['time_ms'] >= 0 &&
    typeof line['text'] === 'string'
  );
}

function isEqualizerState(value: unknown): value is EqualizerState {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  const state = value as Record<string, unknown>;
  const validPreset =
    state['preset'] === 'Custom' ||
    EQUALIZER_PRESETS.some((preset) => preset.name === state['preset']);
  const bands = state['bands_db'];
  return (
    validPreset &&
    Array.isArray(bands) &&
    bands.length === EQUALIZER_BANDS.length &&
    bands.every(
      (band) => typeof band === 'number' && Number.isFinite(band) && band >= -12 && band <= 12,
    ) &&
    typeof state['saved'] === 'boolean' &&
    typeof state['apo_installed'] === 'boolean' &&
    (typeof state['apo_error'] === 'string' || state['apo_error'] === null)
  );
}

@Injectable({ providedIn: 'root' })
export class IslandSocketService {
  private readonly zone = inject(NgZone);
  private readonly destroyRef = inject(DestroyRef);
  private socket: WebSocket | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private playbackTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectAttempts = 0;
  private destroyed = false;

  readonly media = signal<MediaState>(EMPTY_MEDIA);
  readonly lyrics = signal<LyricsState>(EMPTY_LYRICS);
  readonly elapsedMs = signal(0);
  readonly stats = signal<SystemStats | null>(null);
  readonly equalizer = signal<EqualizerState | null>(null);
  readonly equalizerError = signal<string | null>(null);
  readonly status = signal<SocketStatus>('connecting');
  readonly error = signal<string | null>(null);

  constructor() {
    this.destroyRef.onDestroy(() => {
      this.destroyed = true;
      this.clearReconnectTimer();
      this.clearPlaybackTimer();
      this.socket?.close();
      this.socket = null;
    });
    this.connect();
  }

  sendCommand(command: MediaCommand): void {
    if (this.socket?.readyState !== WebSocket.OPEN) {
      return;
    }

    this.socket.send(JSON.stringify({ type: 'command', command }));
  }

  sendEqualizerPreset(preset: EqualizerPreset): boolean {
    return this.sendEqualizerMessage({ type: 'eq_set_preset', preset });
  }

  sendEqualizerBands(bands_db: readonly number[]): boolean {
    return this.sendEqualizerMessage({ type: 'eq_set_bands', bands_db: [...bands_db] });
  }

  private sendEqualizerMessage(message: Record<string, unknown>): boolean {
    if (this.socket?.readyState !== WebSocket.OPEN) {
      this.equalizerError.set('Connessione al backend non disponibile.');
      return false;
    }

    this.equalizerError.set(null);
    this.socket.send(JSON.stringify(message));
    return true;
  }

  private connect(): void {
    if (this.destroyed) {
      return;
    }

    this.zone.run(() => this.status.set(this.reconnectAttempts ? 'disconnected' : 'connecting'));
    const socket = new WebSocket('ws://127.0.0.1:8765/ws');
    this.socket = socket;

    socket.addEventListener('open', () => {
      this.reconnectAttempts = 0;
      this.zone.run(() => {
        this.status.set('connected');
        this.error.set(null);
      });
    });

    socket.addEventListener('message', (event: MessageEvent<string>) => {
      this.handleMessage(event.data);
    });

    socket.addEventListener('error', () => {
      socket.close();
    });

    socket.addEventListener('close', () => {
      if (this.socket === socket) {
        this.socket = null;
      }
      this.zone.run(() => this.status.set('disconnected'));
      this.scheduleReconnect();
    });
  }

  private handleMessage(raw: string): void {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!isServerMessage(parsed)) {
        console.error('Received an invalid message from the local media backend.');
        return;
      }

      const message = parsed;
      const data = message.data;
      if (message.type === 'media_update' && isMediaState(data)) {
        this.zone.run(() => {
          this.media.set(data);
          this.syncPlaybackTimer(data);
        });
      } else if (message.type === 'lyrics_update' && isLyricsState(data)) {
        this.zone.run(() => this.lyrics.set(data));
      } else if (message.type === 'stats_update' && isSystemStats(data)) {
        this.zone.run(() => this.stats.set(data));
      } else if (message.type === 'equalizer_state' && isEqualizerState(data)) {
        this.zone.run(() => {
          this.equalizer.set(data);
          this.equalizerError.set(null);
        });
      } else if (message.type === 'command_result') {
        this.zone.run(() =>
          this.error.set(message.success ? null : (message.error ?? 'Comando non riuscito.')),
        );
      } else if (message.type === 'error') {
        const detail = message.message ?? 'Comando non supportato.';
        console.error('Local media backend error:', detail);
        this.zone.run(() => {
          if (message.command?.startsWith('eq_set_')) {
            this.equalizerError.set(detail);
          } else {
            this.error.set(detail);
          }
        });
      }
    } catch (error) {
      console.error('Unable to parse a message from the local media backend.', error);
    }
  }

  private scheduleReconnect(): void {
    if (this.destroyed || this.reconnectTimer !== null) {
      return;
    }

    const delay = Math.min(1_000 * 2 ** this.reconnectAttempts, 15_000);
    this.reconnectAttempts += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private syncPlaybackTimer(media: MediaState): void {
    const latency =
      media.status === 'playing' && media.last_updated_at > 0
        ? Math.max(0, Date.now() - media.last_updated_at)
        : 0;
    const position = Math.max(0, media.position_ms + latency);
    this.elapsedMs.set(media.duration_ms > 0 ? Math.min(position, media.duration_ms) : position);

    if (!media.active || media.status !== 'playing') {
      this.clearPlaybackTimer();
      return;
    }

    if (this.playbackTimer === null) {
      this.playbackTimer = setInterval(() => {
        this.zone.run(() => {
          const duration = this.media().duration_ms;
          const nextPosition = this.elapsedMs() + 1_000;
          if (duration > 0 && nextPosition >= duration) {
            this.elapsedMs.set(duration);
            this.clearPlaybackTimer();
            return;
          }
          this.elapsedMs.set(nextPosition);
        });
      }, 1_000);
    }
  }

  private clearPlaybackTimer(): void {
    if (this.playbackTimer !== null) {
      clearInterval(this.playbackTimer);
      this.playbackTimer = null;
    }
  }
}
