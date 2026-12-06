export const CREATIVE_WIDGET_ROUTE = '/v1/creative/widgets';
export const creativeActions = ['variant', 'upscale', 'regenerate', 'rerun'] as const;
export type CreativeAction = typeof creativeActions[number];
export type CreativeStatus = 'approval' | 'insufficient' | 'queued' | 'running' | 'done' | 'failed' | 'timeout' | 'cancelled';

export interface CreativeAsset {
  id: string;
  url: string;
  localUrl?: string;
  type: string;
}

export interface CreativeWidget {
  id: string;
  status: CreativeStatus;
  estimated?: number;
  actual?: number;
  queue?: number;
  progress?: number;
  pollMs: number;
  assets: CreativeAsset[];
  actions: CreativeAction[];
  thumbnail: boolean;
  canCancel: boolean;
  saved: boolean;
  /** A result file could not be kept yet; the job keeps retrying until its deadline. */
  archiving?: boolean;
  project: boolean;
  selected?: string;
  topUpUrl?: string;
  children?: string[];
}

export function creativeWidgetId(raw: unknown): string | undefined {
  if (typeof raw === 'string') {
    try { return creativeWidgetId(JSON.parse(raw)); } catch { return undefined; }
  }
  if (!raw || typeof raw !== 'object') return undefined;
  if ('creativeWidgetId' in raw && typeof raw.creativeWidgetId === 'string'
      && /^[a-f0-9-]{36}$/.test(raw.creativeWidgetId)) return raw.creativeWidgetId;
  if ('structuredContent' in raw) return creativeWidgetId(raw.structuredContent);
  if ('content' in raw && Array.isArray(raw.content)) {
    for (const item of raw.content) {
      const id = item?.type === 'text' ? creativeWidgetId(item.text) : undefined;
      if (id) return id;
    }
  }
  return undefined;
}
