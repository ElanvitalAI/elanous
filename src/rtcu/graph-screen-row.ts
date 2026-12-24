import { noteRun } from './run-surfaces.js';

/** Record the finished screen step under the graph's own number. */
export function noteGraphScreen(root: string, graphRun: string, card: {
  status: string; part?: string; road?: 'api' | 'browser' | 'screen'; roadReason?: string;
}): boolean {
  return noteRun(root, { run: graphRun, surface: 'screen', what: card.status,
    ...(card.part === undefined ? {} : { part: card.part }),
    ...(card.road === undefined ? {} : { road: card.road }),
    ...(card.roadReason === undefined ? {} : { roadReason: card.roadReason }) });
}
