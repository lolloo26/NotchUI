import { DestroyRef, Injectable, NgZone, inject, signal } from '@angular/core';
import {
  AutomationsSettings,
  SettingsDocument,
  SettingsPatch,
  isSettingsDocument,
} from './settings-model';
import { LayoutEntry, isLayoutState } from './layout-model';

export type MediaStatus = 'playing' | 'paused' | 'stopped';
export type MediaCommand = 'play_pause' | 'next' | 'prev' | 'seek';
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
  can_seek: boolean;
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

export interface ShelfItem {
  id: string;
  path: string;
  name: string;
  type: string;
  available: boolean;
}

export type QuickLaunchTile =
  | { id: string; type: 'link'; url: string; icon: string }
  | { id: string; type: 'app'; app_id: string; name: string; icon: string };

export interface InstalledApplication {
  id: string;
  name: string;
  icon: string;
}

export interface UploadSessionState {
  active: boolean;
  token: string | null;
  url: string | null;
  expires_at: number | null;
  ip: string | null;
  local_ips: string[];
}

export interface LyricsState {
  track_name: string;
  artist_name: string;
  synced: boolean;
  lines: LyricsLine[];
}

export interface BassLevel {
  level: number;
  beat: boolean;
}

interface ServerMessage {
  type: string;
  data?: unknown;
  success?: boolean;
  error?: string;
  message?: string;
  command?: string;
  request_id?: string;
}

function isBassLevel(value: unknown): value is BassLevel {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const data = value as Record<string, unknown>;
  return (
    typeof data['level'] === 'number' &&
    Number.isFinite(data['level']) &&
    data['level'] >= 0 &&
    data['level'] <= 1 &&
    typeof data['beat'] === 'boolean'
  );
}

function isServerMessage(value: unknown): value is ServerMessage {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  const message = value as Record<string, unknown>;
  const validMessage =
    typeof message['type'] === 'string' &&
    (message['success'] === undefined || typeof message['success'] === 'boolean') &&
    (message['error'] === undefined || typeof message['error'] === 'string') &&
    (message['message'] === undefined || typeof message['message'] === 'string') &&
    (message['command'] === undefined || typeof message['command'] === 'string') &&
    (message['request_id'] === undefined || typeof message['request_id'] === 'string');
  if (!validMessage) {
    return false;
  }
  if (message['type'] === 'bass_level') {
    return isBassLevel(message['data']);
  }
  return true;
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
  can_seek: false,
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
    typeof media['can_seek'] === 'boolean' &&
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

function isShelfItem(value: unknown): value is ShelfItem {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const item = value as Record<string, unknown>;
  return (
    typeof item['id'] === 'string' &&
    typeof item['path'] === 'string' &&
    typeof item['name'] === 'string' &&
    typeof item['type'] === 'string' &&
    typeof item['available'] === 'boolean'
  );
}

function isShelfState(value: unknown): value is ShelfItem[] {
  return (
    Array.isArray(value) &&
    value.length <= 100 &&
    value.every(isShelfItem)
  );
}

function isUploadSessionState(value: unknown): value is UploadSessionState {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const session = value as Record<string, unknown>;
  return (
    typeof session['active'] === 'boolean' &&
    (typeof session['token'] === 'string' || session['token'] === null) &&
    (typeof session['url'] === 'string' || session['url'] === null) &&
    (typeof session['expires_at'] === 'number' || session['expires_at'] === null) &&
    (typeof session['ip'] === 'string' || session['ip'] === null) &&
    Array.isArray(session['local_ips']) &&
    session['local_ips'].every((address) => typeof address === 'string') &&
    (!session['active'] ||
      (typeof session['token'] === 'string' &&
        typeof session['url'] === 'string' &&
        typeof session['expires_at'] === 'number' &&
        typeof session['ip'] === 'string'))
  );
}

function isReceivedFile(value: unknown): value is { name: string; path: string } {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const file = value as Record<string, unknown>;
  return typeof file['name'] === 'string' && typeof file['path'] === 'string';
}

function isQuickLaunchTile(value: unknown): value is QuickLaunchTile {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const tile = value as Record<string, unknown>;
  return (
    typeof tile['id'] === 'string' &&
    typeof tile['icon'] === 'string' &&
    (tile['type'] === 'link'
      ? typeof tile['url'] === 'string'
      : tile['type'] === 'app' &&
        typeof tile['app_id'] === 'string' &&
        typeof tile['name'] === 'string')
  );
}

function isQuickLaunchState(value: unknown): value is QuickLaunchTile[] {
  return Array.isArray(value) && value.length <= 9 && value.every(isQuickLaunchTile);
}

function isInstalledApplication(value: unknown): value is InstalledApplication {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const application = value as Record<string, unknown>;
  return (
    typeof application['id'] === 'string' &&
    typeof application['name'] === 'string' &&
    typeof application['icon'] === 'string'
  );
}

const EMPTY_UPLOAD_SESSION: UploadSessionState = {
  active: false,
  token: null,
  url: null,
  expires_at: null,
  ip: null,
  local_ips: [],
};

@Injectable({ providedIn: 'root' })
export class IslandSocketService {
  private readonly zone = inject(NgZone);
  private readonly destroyRef = inject(DestroyRef);
  private socket: WebSocket | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private playbackTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectAttempts = 0;
  private destroyed = false;
  private settingsRequestSequence = 0;
  private layoutRequestSequence = 0;
  private shelfRequestSequence = 0;
  private quickLaunchRequestSequence = 0;
  private quickLaunchAppsRequestPending = false;
  private readonly pendingSettingsRequests = new Set<string>();
  private readonly pendingLayoutRequests = new Set<string>();
  private readonly pendingShelfRequests = new Set<string>();
  private readonly pendingShelfDrops: string[][] = [];
  private bassSubscriptionActive = false;
  private bassLevelHandler: ((state: BassLevel) => void) | null = null;

  readonly media = signal<MediaState>(EMPTY_MEDIA);
  readonly lyrics = signal<LyricsState>(EMPTY_LYRICS);
  readonly elapsedMs = signal(0);
  readonly stats = signal<SystemStats | null>(null);
  readonly equalizer = signal<EqualizerState | null>(null);
  readonly equalizerError = signal<string | null>(null);
  private readonly settingsState = signal<SettingsDocument | null>(null);
  readonly settings = this.settingsState.asReadonly();
  readonly settingsSyncStatus = signal<'loading' | 'saved' | 'saving' | 'error'>('loading');
  readonly settingsError = signal<string | null>(null);
  private readonly layoutState = signal<LayoutEntry[] | null>(null);
  readonly layout = this.layoutState.asReadonly();
  readonly layoutSyncStatus = signal<'loading' | 'saved' | 'saving' | 'error'>('loading');
  readonly layoutError = signal<string | null>(null);
  readonly shelf = signal<ShelfItem[] | null>(null);
  readonly shelfSyncStatus = signal<'loading' | 'saved' | 'saving' | 'error'>('loading');
  readonly shelfError = signal<string | null>(null);
  readonly shelfDragActive = signal(false);
  readonly quickLaunch = signal<QuickLaunchTile[] | null>(null);
  readonly quickLaunchApps = signal<InstalledApplication[]>([]);
  readonly quickLaunchSyncStatus = signal<'loading' | 'saved' | 'saving' | 'error'>('loading');
  readonly quickLaunchError = signal<string | null>(null);
  readonly uploadSession = signal<UploadSessionState>(EMPTY_UPLOAD_SESSION);
  readonly uploadSessionError = signal<string | null>(null);
  readonly receivedFile = signal<{ name: string; path: string } | null>(null);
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

  seek(positionMs: number): boolean {
    if (
      this.socket?.readyState !== WebSocket.OPEN ||
      !Number.isFinite(positionMs) ||
      !this.media().can_seek
    ) {
      return false;
    }

    const message = {
      type: 'command',
      command: 'seek',
      position_ms: Math.max(0, Math.min(positionMs, this.media().duration_ms)),
    };
    this.socket.send(JSON.stringify(message));
    return true;
  }

  setBassSubscription(active: boolean): void {
    if (this.bassSubscriptionActive === active) {
      return;
    }
    this.bassSubscriptionActive = active;
    this.sendBassSubscription();
  }

  setBassLevelHandler(handler: ((state: BassLevel) => void) | null): () => void {
    this.bassLevelHandler = handler;
    return () => {
      if (this.bassLevelHandler === handler) {
        this.bassLevelHandler = null;
      }
    };
  }

  sendEqualizerPreset(preset: EqualizerPreset): boolean {
    return this.sendEqualizerMessage({ type: 'eq_set_preset', preset });
  }

  sendEqualizerBands(bands_db: readonly number[]): boolean {
    return this.sendEqualizerMessage({ type: 'eq_set_bands', bands_db: [...bands_db] });
  }

  updateSettings(patch: SettingsPatch): boolean {
    if (this.socket?.readyState !== WebSocket.OPEN) {
      this.settingsSyncStatus.set('error');
      this.settingsError.set('Connessione al backend non disponibile.');
      return false;
    }

    const requestId = `settings-${Date.now()}-${++this.settingsRequestSequence}`;
    this.pendingSettingsRequests.add(requestId);
    this.settingsSyncStatus.set('saving');
    this.settingsError.set(null);
    const current = this.settingsState();
    if (current !== null) {
      this.settingsState.set(mergeSettingsPatch(current, patch));
    }
    try {
      this.socket.send(JSON.stringify({ type: 'settings_patch', request_id: requestId, patch }));
    } catch (error) {
      this.pendingSettingsRequests.delete(requestId);
      if (current !== null) {
        this.settingsState.set(current);
      }
      this.settingsSyncStatus.set('error');
      this.settingsError.set('Impossibile inviare le impostazioni al backend.');
      console.error('Unable to send settings to the local media backend.', error);
      return false;
    }
    return true;
  }

  private queueShelfDrop(paths: string[]): void {
    if (paths.length === 0) {
      this.shelfSyncStatus.set('error');
      this.shelfError.set('Il rilascio non contiene file.');
      return;
    }
    this.pendingShelfDrops.push(paths);
    this.shelfSyncStatus.set('saving');
    this.shelfError.set('File in attesa della connessione al backend.');
  }

  private flushPendingShelfDrops(): void {
    while (
      this.pendingShelfDrops.length > 0 &&
      this.socket?.readyState === WebSocket.OPEN
    ) {
      const paths = this.pendingShelfDrops[0];
      if (!paths || !this.updateShelf({ type: 'shelf_add', paths })) {
        return;
      }
      this.pendingShelfDrops.shift();
    }
  }

  updateLayout(layout: readonly LayoutEntry[]): boolean {
    if (this.socket?.readyState !== WebSocket.OPEN) {
      this.layoutSyncStatus.set('error');
      this.layoutError.set('Connessione al backend non disponibile.');
      return false;
    }

    const snapshot = layout.map((entry) => ({ ...entry }));
    if (!isLayoutState(snapshot)) {
      this.layoutSyncStatus.set('error');
      this.layoutError.set('Il layout contiene voci non valide.');
      return false;
    }

    const requestId = `layout-${Date.now()}-${++this.layoutRequestSequence}`;
    const previous = this.layoutState();
    this.pendingLayoutRequests.add(requestId);
    this.layoutSyncStatus.set('saving');
    this.layoutError.set(null);
    this.layoutState.set(snapshot);
    try {
      this.socket.send(
        JSON.stringify({ type: 'layout_update', request_id: requestId, layout: snapshot }),
      );
    } catch (error) {
      this.pendingLayoutRequests.delete(requestId);
      this.layoutState.set(previous);
      this.layoutSyncStatus.set('error');
      this.layoutError.set('Impossibile inviare il layout al backend.');
      console.error('Unable to send widget layout to the local media backend.', error);
      return false;
    }
    return true;
  }

  setShelfDragActive(active: boolean): void {
    this.shelfDragActive.set(active);
  }

  refreshShelf(): void {
    if (this.socket?.readyState === WebSocket.OPEN) {
      try {
        this.socket.send(JSON.stringify({ type: 'shelf_get' }));
      } catch (error) {
        this.shelfSyncStatus.set('error');
        this.shelfError.set('Impossibile aggiornare la mensola.');
        console.error('Unable to refresh the file shelf through the local media backend.', error);
      }
    }
  }

  addShelfFiles(paths: readonly string[]): boolean {
    const snapshot = [...paths];
    if (snapshot.length === 0) {
      this.queueShelfDrop(snapshot);
      return false;
    }
    if (this.socket?.readyState === WebSocket.OPEN) {
      const sent = this.updateShelf({ type: 'shelf_add', paths: snapshot });
      if (!sent && this.socket?.readyState !== WebSocket.OPEN) {
        this.queueShelfDrop(snapshot);
      }
      return sent;
    }

    this.queueShelfDrop(snapshot);
    return true;
  }

  removeShelfItem(id: string): boolean {
    return this.updateShelf({ type: 'shelf_remove', id });
  }

  clearShelf(): boolean {
    return this.updateShelf({ type: 'shelf_clear' });
  }

  refreshQuickLaunchApps(): void {
    if (this.socket?.readyState !== WebSocket.OPEN) {
      this.quickLaunchAppsRequestPending = true;
      this.quickLaunchError.set('Connessione al backend non disponibile.');
      return;
    }
    try {
      this.socket.send(JSON.stringify({ type: 'quick_launch_apps_get' }));
      this.quickLaunchAppsRequestPending = false;
    } catch (error) {
      this.quickLaunchAppsRequestPending = true;
      this.quickLaunchError.set('Impossibile caricare le applicazioni installate.');
      console.error('Unable to request installed applications from the local backend.', error);
    }
  }

  saveQuickLaunch(items: readonly QuickLaunchTile[]): boolean {
    if (this.socket?.readyState !== WebSocket.OPEN) {
      this.quickLaunchSyncStatus.set('error');
      this.quickLaunchError.set('Connessione al backend non disponibile.');
      return false;
    }
    const requestId = `quick-launch-${Date.now()}-${++this.quickLaunchRequestSequence}`;
    this.quickLaunchSyncStatus.set('saving');
    this.quickLaunchError.set(null);
    try {
      this.socket.send(
        JSON.stringify({ type: 'quick_launch_update', request_id: requestId, items }),
      );
    } catch (error) {
      this.quickLaunchSyncStatus.set('error');
      this.quickLaunchError.set('Impossibile salvare i tasti.');
      console.error('Unable to update quick-launch tiles through the local backend.', error);
      return false;
    }
    return true;
  }

  openQuickLaunch(id: string): boolean {
    if (this.socket?.readyState !== WebSocket.OPEN) {
      this.quickLaunchError.set('Connessione al backend non disponibile.');
      return false;
    }
    const requestId = `quick-launch-open-${Date.now()}-${++this.quickLaunchRequestSequence}`;
    this.quickLaunchError.set(null);
    try {
      this.socket.send(JSON.stringify({ type: 'quick_launch_open', request_id: requestId, id }));
    } catch (error) {
      this.quickLaunchError.set('Impossibile aprire il tasto selezionato.');
      console.error('Unable to open a quick-launch tile through the local backend.', error);
      return false;
    }
    return true;
  }

  async startPhoneUploadSession(): Promise<UploadSessionState> {
    return this.requestPhoneUploadSession('POST');
  }

  async readPhoneUploadSession(): Promise<UploadSessionState> {
    return this.requestPhoneUploadSession('GET');
  }

  async closePhoneUploadSession(): Promise<UploadSessionState> {
    return this.requestPhoneUploadSession('DELETE');
  }

  private async requestPhoneUploadSession(
    method: 'GET' | 'POST' | 'DELETE',
  ): Promise<UploadSessionState> {
    let response: Response;
    try {
      response = await fetch('http://127.0.0.1:8765/upload/session', { method });
    } catch (error) {
      this.zone.run(() =>
        this.uploadSessionError.set(
          'Il backend locale non è raggiungibile. Verifica che NotchUI sia in esecuzione.',
        ),
      );
      throw new Error('Il backend locale non è raggiungibile.', { cause: error });
    }

    let body: unknown;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    if (!response.ok) {
      const detail =
        typeof body === 'object' &&
        body !== null &&
        !Array.isArray(body) &&
        typeof (body as Record<string, unknown>)['detail'] === 'string'
          ? (body as Record<string, string>)['detail']
          : 'Impossibile gestire la sessione di ricezione.';
      this.zone.run(() => this.uploadSessionError.set(detail));
      throw new Error(detail);
    }
    if (!isUploadSessionState(body)) {
      this.zone.run(() =>
        this.uploadSessionError.set('Il backend ha restituito uno stato di sessione non valido.'),
      );
      throw new Error('Stato sessione non valido.');
    }

    this.zone.run(() => {
      this.uploadSession.set(body);
      this.uploadSessionError.set(null);
    });
    return body;
  }

  private updateShelf(
    message:
      | { type: 'shelf_add'; paths: string[] }
      | { type: 'shelf_remove'; id: string }
      | { type: 'shelf_clear' },
  ): boolean {
    if (this.socket?.readyState !== WebSocket.OPEN) {
      this.shelfSyncStatus.set('error');
      this.shelfError.set('Connessione al backend non disponibile.');
      return false;
    }

    const requestId = `shelf-${Date.now()}-${++this.shelfRequestSequence}`;
    this.pendingShelfRequests.add(requestId);
    this.shelfSyncStatus.set('saving');
    this.shelfError.set(null);
    try {
      this.socket.send(JSON.stringify({ ...message, request_id: requestId }));
    } catch (error) {
      this.pendingShelfRequests.delete(requestId);
      this.shelfSyncStatus.set(this.pendingShelfRequests.size > 0 ? 'saving' : 'error');
      this.shelfError.set('Impossibile inviare le modifiche alla mensola.');
      console.error('Unable to update the file shelf through the local media backend.', error);
      return false;
    }
    return true;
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
    this.zone.runOutsideAngular(() => {
      const socket = new WebSocket('ws://127.0.0.1:8765/ws');
      this.socket = socket;

      socket.addEventListener('open', () => {
        this.reconnectAttempts = 0;
        this.zone.run(() => {
          this.status.set('connected');
          this.error.set(null);
        });
        this.sendBassSubscription(socket);
        this.zone.run(() => this.flushPendingShelfDrops());
        if (this.quickLaunchAppsRequestPending) {
          this.zone.run(() => this.refreshQuickLaunchApps());
        }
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
        if (this.pendingSettingsRequests.size > 0) {
          this.pendingSettingsRequests.clear();
          this.zone.run(() => {
            this.settingsSyncStatus.set('error');
            this.settingsError.set('Connessione interrotta prima del salvataggio.');
          });
        }
        if (this.pendingLayoutRequests.size > 0) {
          this.pendingLayoutRequests.clear();
          this.zone.run(() => {
            this.layoutSyncStatus.set('error');
            this.layoutError.set('Connessione interrotta prima del salvataggio del layout.');
          });
        }
        if (this.pendingShelfRequests.size > 0) {
          this.pendingShelfRequests.clear();
          this.zone.run(() => {
            this.shelfSyncStatus.set('error');
            this.shelfError.set('Connessione interrotta prima del salvataggio della mensola.');
          });
        }
        this.scheduleReconnect();
      });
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
      if (
        message.type === 'upload_session_state' ||
        message.type === 'upload_session_opened' ||
        message.type === 'upload_session_updated' ||
        message.type === 'upload_session_closed' ||
        message.type === 'upload_session_expired'
      ) {
        if (!isUploadSessionState(data)) {
          console.error('Received an invalid phone upload session from the local media backend.');
          return;
        }
        this.zone.run(() => {
          this.uploadSession.set(data);
          this.uploadSessionError.set(null);
        });
      } else if (message.type === 'file_received') {
        if (!isReceivedFile(data)) {
          console.error('Received an invalid phone upload result from the local media backend.');
          return;
        }
        this.zone.run(() => this.receivedFile.set(data));
      } else if (message.type === 'bass_level') {
        if (isBassLevel(data)) {
          this.bassLevelHandler?.(data);
        } else {
          console.error('Received an invalid bass level from the local media backend.');
        }
      } else if (message.type === 'shelf_state' || message.type === 'shelf_changed') {
        if (!isShelfState(data)) {
          console.error('Received an invalid file shelf from the local media backend.');
          return;
        }
        this.zone.run(() => {
          this.shelf.set(data);
          if (message.request_id) {
            this.pendingShelfRequests.delete(message.request_id);
          }
          this.shelfSyncStatus.set(
            this.pendingShelfRequests.size > 0 ? 'saving' : 'saved',
          );
          this.shelfError.set(message.message ?? null);
        });
      } else if (message.type === 'shelf_error') {
        this.zone.run(() => {
          if (isShelfState(data)) {
            this.shelf.set(data);
          }
          if (message.request_id) {
            this.pendingShelfRequests.delete(message.request_id);
          }
          this.shelfSyncStatus.set('error');
          this.shelfError.set(message.message ?? 'Impossibile salvare la mensola.');
        });
      } else if (
        message.type === 'quick_launch_state' ||
        message.type === 'quick_launch_changed'
      ) {
        if (!isQuickLaunchState(data)) {
          console.error('Received an invalid quick-launch grid from the local backend.');
          return;
        }
        this.zone.run(() => {
          this.quickLaunch.set(data);
          this.quickLaunchSyncStatus.set('saved');
          this.quickLaunchError.set(null);
        });
      } else if (message.type === 'quick_launch_error') {
        this.zone.run(() => {
          if (isQuickLaunchState(data)) {
            this.quickLaunch.set(data);
          }
          this.quickLaunchSyncStatus.set('error');
          this.quickLaunchError.set(message.message ?? 'Impossibile salvare i tasti.');
        });
      } else if (message.type === 'quick_launch_apps') {
        if (
          !Array.isArray(data) ||
          !data.every(isInstalledApplication)
        ) {
          console.error('Received an invalid installed-app list from the local backend.');
          return;
        }
        this.zone.run(() => {
          this.quickLaunchApps.set(data);
          this.quickLaunchError.set(null);
        });
      } else if (
        message.type === 'quick_launch_apps_error' ||
        message.type === 'quick_launch_action_result'
      ) {
        this.zone.run(() =>
          this.quickLaunchError.set(
            message.success === true ? null : (message.message ?? 'Operazione non riuscita.'),
          ),
        );
      } else if (message.type === 'layout_state' || message.type === 'layout_changed') {
        if (!isLayoutState(data)) {
          console.error('Received an invalid widget layout from the local media backend.');
          return;
        }
        this.zone.run(() => {
          this.layoutState.set(data);
          if (message.request_id) {
            this.pendingLayoutRequests.delete(message.request_id);
          }
          this.layoutSyncStatus.set(
            this.pendingLayoutRequests.size > 0 ? 'saving' : 'saved',
          );
          this.layoutError.set(null);
        });
      } else if (message.type === 'layout_error') {
        this.zone.run(() => {
          if (isLayoutState(data)) {
            this.layoutState.set(data);
          }
          if (message.request_id) {
            this.pendingLayoutRequests.delete(message.request_id);
          }
          this.layoutSyncStatus.set('error');
          this.layoutError.set(message.message ?? 'Impossibile salvare il layout.');
        });
      } else if (message.type === 'settings_state' || message.type === 'settings_changed') {
        if (!isSettingsDocument(data)) {
          console.error('Received an invalid settings document from the local media backend.');
          return;
        }
        this.zone.run(() => {
          this.settingsState.set(data);
          if (message.request_id) {
            this.pendingSettingsRequests.delete(message.request_id);
          }
          this.settingsSyncStatus.set(
            this.pendingSettingsRequests.size > 0 ? 'saving' : 'saved',
          );
          this.settingsError.set(null);
        });
      } else if (message.type === 'settings_error') {
        this.zone.run(() => {
          if (isSettingsDocument(data)) {
            this.settingsState.set(data);
          }
          if (message.request_id) {
            this.pendingSettingsRequests.delete(message.request_id);
          }
          this.settingsSyncStatus.set('error');
          this.settingsError.set(message.message ?? 'Impossibile salvare le impostazioni.');
        });
      } else if (message.type === 'media_update' && isMediaState(data)) {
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

  private sendBassSubscription(socket: WebSocket | null = this.socket): void {
    if (socket?.readyState !== WebSocket.OPEN) {
      return;
    }
    try {
      socket.send(JSON.stringify({ type: 'bass_subscribe', active: this.bassSubscriptionActive }));
    } catch (error) {
      console.error('Unable to update the bass visualizer subscription.', error);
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

function mergeSettingsPatch(
  current: SettingsDocument,
  patch: SettingsPatch,
): SettingsDocument {
  const automations: AutomationsSettings = {
    preMeetingPause: {
      ...current.automations.preMeetingPause,
      ...patch.automations?.preMeetingPause,
    },
    aiLimitWarning: {
      ...current.automations.aiLimitWarning,
      ...patch.automations?.aiLimitWarning,
    },
    revenueMilestone: {
      ...current.automations.revenueMilestone,
      ...patch.automations?.revenueMilestone,
    },
    renewalReminder: {
      ...current.automations.renewalReminder,
      ...patch.automations?.renewalReminder,
    },
  };
  return {
    ...current,
    ...patch,
    automations,
    providers: { ...current.providers, ...patch.providers },
    prayer: { ...current.prayer, ...patch.prayer },
  };
}
