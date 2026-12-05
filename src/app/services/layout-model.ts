export type LayoutSpan = '1x1' | '2x1' | '3x1' | 'auto';

export interface LayoutEntry {
  instanceId: string;
  widgetId: string;
  span: LayoutSpan;
}

export const DEFAULT_LAYOUT: readonly LayoutEntry[] = [
  { instanceId: 'apps-default', widgetId: 'apps', span: 'auto' },
  { instanceId: 'search-default', widgetId: 'search', span: '2x1' },
  { instanceId: 'media-default', widgetId: 'media', span: '2x1' },
  { instanceId: 'claude-default', widgetId: 'claude', span: '2x1' },
  { instanceId: 'calendar-default', widgetId: 'calendar', span: '2x1' },
  { instanceId: 'cpu-default', widgetId: 'cpu', span: '1x1' },
  { instanceId: 'weather-default', widgetId: 'weather', span: '2x1' },
  { instanceId: 'volume-default', widgetId: 'volume', span: '1x1' },
  { instanceId: 'hidden-tray-default', widgetId: 'hidden-tray', span: 'auto' },
  { instanceId: 'clock-default', widgetId: 'clock', span: '1x1' },
];

export function isLayoutState(value: unknown): value is LayoutEntry[] {
  if (!Array.isArray(value) || value.length > 100) {
    return false;
  }
  const instanceIds = new Set<string>();
  return value.every((entry) => {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      return false;
    }
    const item = entry as Record<string, unknown>;
    if (
      typeof item['instanceId'] !== 'string' ||
      item['instanceId'].length < 1 ||
      item['instanceId'].length > 128 ||
      typeof item['widgetId'] !== 'string' ||
      item['widgetId'].length < 1 ||
      item['widgetId'].length > 80 ||
      (item['span'] !== '1x1' &&
        item['span'] !== '2x1' &&
        item['span'] !== '3x1' &&
        item['span'] !== 'auto') ||
      instanceIds.has(item['instanceId'])
    ) {
      return false;
    }
    instanceIds.add(item['instanceId']);
    return true;
  });
}
