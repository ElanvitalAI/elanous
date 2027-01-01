export const APP_ACTIONS = [
  'preview', 'publish', 'rollback', 'stop', 'start', 'put-away', 'restore', 'logs', 'build-log',
  'values', 'jobs', 'numbers', 'protect', 'data', 'place', 'comments', 'domain', 'run-now',
] as const;

import type { AppKind } from './card.js';

/** The roster is a projection, not a promise that every action is implemented yet. */
export function actionsForKind(kind: AppKind): readonly string[] {
  return APP_ACTIONS.filter(action => {
    if (action === 'run-now') return kind === 'job';
    if (action === 'start' || action === 'stop') return kind !== 'page' && kind !== 'job';
    return true;
  });
}
