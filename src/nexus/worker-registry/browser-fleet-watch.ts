import type { AsideTaskCollectResult, AsideTaskObservation } from './browser-worker.js';
import type { WorkerWatchEvent } from './types.js';

export const BROWSER_FLEET_LINE = 'ELANOUS_BROWSER_FLEET ';

export type RemoteBrowserEvent =
  | { readonly type: 'progress'; readonly observation: AsideTaskObservation }
  | { readonly type: 'frame'; readonly path: string }
  | { readonly type: 'result'; readonly result: AsideTaskCollectResult };

export function readBrowserFleetWatch(row: WorkerWatchEvent) {
  if (!row.detail || (row.type !== 'output' && row.type !== 'result')) return null;
  try {
    const value = JSON.parse(row.detail);
    if (value?.protocol !== 'browser-fleet/v1' || !['progress', 'frame', 'result'].includes(value.event?.type)) return null;
    return { workerId: row.workerId, seq: row.seq, event: value.event as RemoteBrowserEvent };
  } catch {
    return null;
  }
}
