// SUPPLY-KPI-PICKABLE-PER-IDLE — the `eln fed kpi` line from the saved situation (kit/liaison live is the one writer) · a situation
// older than BRD's freshness reads UNMEASURED (an old green is never shown as now).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { formatPickable } from './index.js';

export function savedSupplyPickable(dir?: string, nowMs = Date.now()): { line: string; value: number | null } {
  try {
    const d = dir ?? (require('../liaison/live.js') as typeof import('../liaison/live.js')).situationDir();
    const s = JSON.parse(readFileSync(join(d, 'situation.json'), 'utf8'));
    if (!s || !('pickablePerIdle' in s)) return { line: 'supply pickable/idle: UNMEASURED (situation has no supply reading yet)', value: null };
    const live = require('./live.js') as typeof import('./live.js');
    const stale = live.fresh(s.at, nowMs, live.supplyPickablePolicy().freshMin) ? undefined : 'situation stale';
    return { line: formatPickable({ pickablePerIdle: s.pickablePerIdle ?? null, pickableGoals: s.pickableGoals ?? null, idleBodies: s.pickableIdle ?? null, pickableWhy: s.pickableWhy ?? null, floor: s.pickableFloor ?? null, at: s.at, ...(stale ? { stale } : {}) }), value: stale ? null : s.pickablePerIdle ?? null };
  } catch { return { line: 'supply pickable/idle: UNMEASURED (situation unread)', value: null }; }
}
