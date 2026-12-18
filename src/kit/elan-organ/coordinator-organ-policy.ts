// kit/elan-organ/coordinator-organ-policy — graphs/policies/coordinator-organs.yaml board_window · priority_order (moved out of
// sources.ts for #47893: sources.ts holds a main-guarded top-level await, so a require() of it — rx-levers-bodies' lazy readers —
// fails the release bundle; this module has no await and is safe to require).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface CoordinatorOrganPolicy { readonly boardWindow: number; readonly priorityOrder: readonly string[] }
export function loadCoordinatorOrganPolicy(path = join(import.meta.dir, '../../../graphs/policies/coordinator-organs.yaml')): CoordinatorOrganPolicy {
  const { parse } = require('yaml') as typeof import('yaml');
  const doc = (parse(readFileSync(path, 'utf8')) ?? {}) as { board_window?: unknown; priority_order?: unknown };
  const w = doc.board_window;
  if (typeof w !== 'number' || !Number.isSafeInteger(w) || w < 1) throw new Error(`${path}: board_window must be a positive integer`);
  const order = Array.isArray(doc.priority_order) ? doc.priority_order.filter((x): x is string => typeof x === 'string') : [];
  return { boardWindow: w, priorityOrder: order };
}
