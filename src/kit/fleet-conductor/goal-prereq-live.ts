// FLEET-GOAL-PREREQ-GATE — the same wait, for a hand launcher: which earlier cells does this cell still wait for? The board's open
// predecessors (the fleet's and `eln work next`'s own rule) ⊕ the cells the conductor ledger holds because no board knows them yet.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { listChecklist } from '../../release-loop/checklist.js';
import { crossVersionStatusMap } from '../../release-loop/feature-store.js';
import { openPredecessors } from '../work-pull/roster-lift.js';
import type { GoalPrereq } from './goal-prereq.js';

export function liveCellWaits(cell: string, version: string, stateRoot = effectiveInstanceRoot()): string[] {
  const items = listChecklist(version).items;
  const item = items.find((x) => x.id === cell);
  const board = item ? openPredecessors(item, new Map(items.map((x) => [x.id, x.status])), crossVersionStatusMap()) : [];
  let rows: Record<string, GoalPrereq> = {};
  try { rows = (JSON.parse(readFileSync(join(stateRoot, 'loop-agents', 'fleet-conductor', 'ledger.json'), 'utf8')) as { prereqs?: Record<string, GoalPrereq> }).prereqs ?? {}; }
  catch { rows = {}; }   // no conductor on this host
  return [...new Set([...board, ...(rows[cell]?.unregistered ?? [])])];
}
