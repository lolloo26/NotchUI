export type SettingsTheme =
  | 'liquid-glass'
  | 'matte-glass'
  | 'white'
  | 'beige'
  | 'black'
  | 'obsidian'
  | 'cobalt'
  | 'purple'
  | 'teal'
  | 'frost'
  | 'rose'
  | 'orange'
  | 'cerulean'
  | 'transparent'
  | 'album';

export type SettingsSize = 'xs' | 'compact' | 'medium' | 'large';
export type SettingsPosition = 'bottom' | 'top' | 'left' | 'right';
export type SettingsGlassTint =
  'clear' | 'azure' | 'violet' | 'mint' | 'smoke' | 'rose' | 'amber' | 'ocean';

export interface PreMeetingPauseSettings {
  enabled: boolean;
  minutes: number;
}

export interface AiLimitWarningSettings {
  enabled: boolean;
  thresholdPercent: number;
  criticalPercent: number;
  horizonHours: number;
}

export interface RevenueMilestoneSettings {
  enabled: boolean;
  milestones: number[];
}

export interface RenewalReminderSettings {
  enabled: boolean;
  hours: number;
  keywords: string[];
}

export interface AutomationsSettings {
  preMeetingPause: PreMeetingPauseSettings;
  aiLimitWarning: AiLimitWarningSettings;
  revenueMilestone: RevenueMilestoneSettings;
  renewalReminder: RenewalReminderSettings;
}

export interface ProvidersSettings {
  leetcodeUsername: string;
  githubUsername: string;
  xUsername: string;
  youtubeChannelId: string;
  instagramUserId: string;
  tiktokUsername: string;
  gmailAddress: string;
  apiCounterUrl: string;
  apiCounterJsonPath: string;
  apiCounterLabel: string;
  weatherLatitude: number;
  weatherLongitude: number;
  weatherCity: string;
  weatherFahrenheit: boolean;
  revenueGoal: number;
  deepseekBudget: number;
  grokBudget: number;
  useLocalCliCredentials: boolean;
  pollMinutes: number;
}

export type PrayerAlert = 'fajr' | 'sunrise' | 'dhuhr' | 'asr' | 'maghrib' | 'isha';

export interface PrayerSettings {
  source: 'mawaqit' | 'city';
  mosqueSlug: string;
  mosqueName: string;
  city: string;
  latitude: number;
  longitude: number;
  method: 2 | 3 | 4 | 12;
  reminderMinutes: 0 | 5 | 10 | 15;
  alerts: PrayerAlert[];
  chime: boolean;
  nativeToasts: boolean;
}

export interface WorldClockSettings {
  label: string;
  timeZone: string;
}

export interface SettingsDocument {
  schema: 8;
  hasCompletedSetup: boolean;
  theme: SettingsTheme;
  size: SettingsSize;
  position: SettingsPosition;
  monitor: string | null;
  monitorPinned: boolean;
  taskbarMode: 'native' | 'auto_hide' | 'completely_hidden';
  hideOnFullscreen: boolean;
  hideOnMaximized: boolean;
  bassVisualizer: boolean;
  fullscreenDwellReveal: boolean;
  autoHideDock: boolean;
  dockAllMonitors: boolean;
  glassAllMonitors: boolean;
  macosWindowAnimation: boolean;
  windowAnimationStyle: 'genie' | 'pop' | 'glide' | 'windows' | 'none';
  windowAnimationSpeed: 'fast' | 'normal' | 'smooth';
  glassTint: SettingsGlassTint;
  simulation: boolean;
  doNotDisturb: boolean;
  launchAtLogin: boolean;
  ecoMode: boolean;
  accent: string;
  language:
    'fr' | 'en' | 'es' | 'ar' | 'de' | 'tr' | 'ja' | 'pt' | 'it' | 'ru' | 'ko' | 'zh' | 'nl' | 'fa';
  glassFrostLevel: number;
  clearMode: boolean;
  musicAmbiance: boolean;
  glassBulge: boolean;
  captureVisible: boolean;
  disabledModules: string[];
  appsScope: 'all' | 'monitor';
  appOrder: string[];
  appsMax: 0 | 4 | 6 | 8 | 10 | 12;
  appVolumeStep: 1 | 2 | 5;
  winKeySearch: boolean;
  winKeyMenu: boolean;
  searchHotkey: boolean;
  windowOverlap: 'float' | 'reserve';
  dockOffset: number;
  timeFormat: 'auto' | '12h' | '24h';
  startButtonImagePath: string | null;
  startButtonWidth: number;
  startButtonFit: 'cover' | 'contain';
  customCss: string;
  dockRadius: number;
  glassRefraction: number;
  pomodoroFocusMinutes: number;
  pomodoroBreakMinutes: number;
  worldClocks: WorldClockSettings[];
  automations: AutomationsSettings;
  providers: ProvidersSettings;
  prayer: PrayerSettings;
}

export interface AutomationsPatch {
  preMeetingPause?: Partial<PreMeetingPauseSettings>;
  aiLimitWarning?: Partial<AiLimitWarningSettings>;
  revenueMilestone?: Partial<RevenueMilestoneSettings>;
  renewalReminder?: Partial<RenewalReminderSettings>;
}

export type SettingsPatch = Partial<
  Omit<SettingsDocument, 'automations' | 'providers' | 'prayer'>
> & {
  automations?: AutomationsPatch;
  providers?: Partial<ProvidersSettings>;
  prayer?: Partial<PrayerSettings>;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function fieldsMatch(
  record: Record<string, unknown>,
  fields: readonly string[],
  predicate: (value: unknown) => boolean,
): boolean {
  return fields.every((field) => predicate(record[field]));
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

function isBoolean(value: unknown): value is boolean {
  return typeof value === 'boolean';
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(isString);
}

function isOneOf(value: unknown, choices: readonly string[]): boolean {
  return isString(value) && choices.includes(value);
}

function isInRange(value: unknown, minimum: number, maximum: number): boolean {
  return isFiniteNumber(value) && value >= minimum && value <= maximum;
}

export function isSettingsDocument(value: unknown): value is SettingsDocument {
  if (!isRecord(value)) {
    return false;
  }
  const automations = value['automations'];
  const providers = value['providers'];
  const prayer = value['prayer'];
  const aiLimitWarning = isRecord(automations) ? automations['aiLimitWarning'] : null;
  const preMeetingPause = isRecord(automations) ? automations['preMeetingPause'] : null;
  const revenueMilestone = isRecord(automations) ? automations['revenueMilestone'] : null;
  const renewalReminder = isRecord(automations) ? automations['renewalReminder'] : null;
  const maxApps = [0, 4, 6, 8, 10, 12];
  const volumeSteps = [1, 2, 5];
  const prayerMethods = [2, 3, 4, 12];
  const prayerReminderMinutes = [0, 5, 10, 15];
  const prayerAlerts = ['fajr', 'sunrise', 'dhuhr', 'asr', 'maghrib', 'isha'];

  return (
    value['schema'] === 8 &&
    isOneOf(value['theme'], [
      'liquid-glass',
      'matte-glass',
      'white',
      'beige',
      'black',
      'obsidian',
      'cobalt',
      'purple',
      'teal',
      'frost',
      'rose',
      'orange',
      'cerulean',
      'transparent',
      'album',
    ]) &&
    isOneOf(value['size'], ['xs', 'compact', 'medium', 'large']) &&
    isOneOf(value['position'], ['bottom', 'top', 'left', 'right']) &&
    fieldsMatch(
      value,
      [
        'hasCompletedSetup',
        'monitorPinned',
        'hideOnFullscreen',
        'hideOnMaximized',
        'bassVisualizer',
        'fullscreenDwellReveal',
        'autoHideDock',
        'dockAllMonitors',
        'glassAllMonitors',
        'macosWindowAnimation',
        'simulation',
        'doNotDisturb',
        'launchAtLogin',
        'ecoMode',
        'clearMode',
        'musicAmbiance',
        'glassBulge',
        'captureVisible',
        'winKeySearch',
        'winKeyMenu',
        'searchHotkey',
      ],
      isBoolean,
    ) &&
    (value['monitor'] === null || isString(value['monitor'])) &&
    fieldsMatch(
      value,
      [
        'accent',
        'language',
        'taskbarMode',
        'windowAnimationStyle',
        'windowAnimationSpeed',
        'glassTint',
        'appsScope',
        'windowOverlap',
        'timeFormat',
        'startButtonFit',
      ],
      isString,
    ) &&
    isString(value['accent']) &&
    /^#[\da-f]{6}$/i.test(value['accent']) &&
    isOneOf(value['taskbarMode'], ['native', 'auto_hide', 'completely_hidden']) &&
    isOneOf(value['windowAnimationStyle'], ['genie', 'pop', 'glide', 'windows', 'none']) &&
    isOneOf(value['windowAnimationSpeed'], ['fast', 'normal', 'smooth']) &&
    isOneOf(value['glassTint'], [
      'clear',
      'azure',
      'violet',
      'mint',
      'smoke',
      'rose',
      'amber',
      'ocean',
    ]) &&
    isOneOf(value['language'], [
      'fr',
      'en',
      'es',
      'ar',
      'de',
      'tr',
      'ja',
      'pt',
      'it',
      'ru',
      'ko',
      'zh',
      'nl',
      'fa',
    ]) &&
    isOneOf(value['appsScope'], ['all', 'monitor']) &&
    isOneOf(value['windowOverlap'], ['float', 'reserve']) &&
    isOneOf(value['timeFormat'], ['auto', '12h', '24h']) &&
    isOneOf(value['startButtonFit'], ['cover', 'contain']) &&
    (value['startButtonImagePath'] === null || isString(value['startButtonImagePath'])) &&
    isString(value['customCss']) &&
    new TextEncoder().encode(value['customCss']).length <= 32 * 1024 &&
    isInRange(value['glassFrostLevel'], 0, 1) &&
    isInRange(value['dockOffset'], 0, 48) &&
    isInRange(value['startButtonWidth'], 1, 4) &&
    isInRange(value['dockRadius'], 8, 34) &&
    isInRange(value['glassRefraction'], 0.5, 2) &&
    isFiniteNumber(value['pomodoroFocusMinutes']) &&
    value['pomodoroFocusMinutes'] >= 1 &&
    isFiniteNumber(value['pomodoroBreakMinutes']) &&
    value['pomodoroBreakMinutes'] >= 1 &&
    maxApps.includes(value['appsMax'] as number) &&
    volumeSteps.includes(value['appVolumeStep'] as number) &&
    isStringArray(value['disabledModules']) &&
    isStringArray(value['appOrder']) &&
    Array.isArray(value['worldClocks']) &&
    value['worldClocks'].every(
      (clock) =>
        isRecord(clock) &&
        isString(clock['label']) &&
        clock['label'].length >= 1 &&
        clock['label'].length <= 4 &&
        isString(clock['timeZone']) &&
        clock['timeZone'].length > 0,
    ) &&
    isRecord(preMeetingPause) &&
    fieldsMatch(preMeetingPause, ['enabled'], isBoolean) &&
    isInRange(preMeetingPause['minutes'], 1, 60) &&
    isRecord(aiLimitWarning) &&
    fieldsMatch(aiLimitWarning, ['enabled'], isBoolean) &&
    isInRange(aiLimitWarning['thresholdPercent'], 50, 99) &&
    isInRange(aiLimitWarning['criticalPercent'], 60, 100) &&
    isFiniteNumber(aiLimitWarning['horizonHours']) &&
    aiLimitWarning['horizonHours'] >= 1 &&
    isFiniteNumber(aiLimitWarning['criticalPercent']) &&
    isFiniteNumber(aiLimitWarning['thresholdPercent']) &&
    aiLimitWarning['criticalPercent'] > aiLimitWarning['thresholdPercent'] &&
    isRecord(revenueMilestone) &&
    fieldsMatch(revenueMilestone, ['enabled'], isBoolean) &&
    Array.isArray(revenueMilestone['milestones']) &&
    revenueMilestone['milestones'].every(
      (milestone) => isFiniteNumber(milestone) && milestone > 0,
    ) &&
    isRecord(renewalReminder) &&
    fieldsMatch(renewalReminder, ['enabled'], isBoolean) &&
    isFiniteNumber(renewalReminder['hours']) &&
    renewalReminder['hours'] >= 1 &&
    isStringArray(renewalReminder['keywords']) &&
    isRecord(providers) &&
    fieldsMatch(
      providers,
      [
        'leetcodeUsername',
        'githubUsername',
        'xUsername',
        'youtubeChannelId',
        'instagramUserId',
        'tiktokUsername',
        'gmailAddress',
        'apiCounterUrl',
        'apiCounterJsonPath',
        'apiCounterLabel',
        'weatherCity',
      ],
      isString,
    ) &&
    fieldsMatch(
      providers,
      [
        'weatherLatitude',
        'weatherLongitude',
        'revenueGoal',
        'deepseekBudget',
        'grokBudget',
        'pollMinutes',
      ],
      isFiniteNumber,
    ) &&
    isInRange(providers['weatherLatitude'], -90, 90) &&
    isInRange(providers['weatherLongitude'], -180, 180) &&
    isFiniteNumber(providers['revenueGoal']) &&
    isFiniteNumber(providers['deepseekBudget']) &&
    isFiniteNumber(providers['grokBudget']) &&
    providers['revenueGoal'] > 0 &&
    providers['deepseekBudget'] > 0 &&
    providers['grokBudget'] > 0 &&
    isInRange(providers['pollMinutes'], 1, 120) &&
    fieldsMatch(providers, ['weatherFahrenheit', 'useLocalCliCredentials'], isBoolean) &&
    isRecord(prayer) &&
    fieldsMatch(prayer, ['source', 'mosqueSlug', 'mosqueName', 'city'], isString) &&
    isOneOf(prayer['source'], ['mawaqit', 'city']) &&
    fieldsMatch(prayer, ['latitude', 'longitude', 'method', 'reminderMinutes'], isFiniteNumber) &&
    isInRange(prayer['latitude'], -90, 90) &&
    isInRange(prayer['longitude'], -180, 180) &&
    prayerMethods.includes(prayer['method'] as number) &&
    prayerReminderMinutes.includes(prayer['reminderMinutes'] as number) &&
    isStringArray(prayer['alerts']) &&
    prayer['alerts'].every((alert) => prayerAlerts.includes(alert)) &&
    fieldsMatch(prayer, ['chime', 'nativeToasts'], isBoolean)
  );
}
