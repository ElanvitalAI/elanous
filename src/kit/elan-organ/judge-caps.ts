// JUDGE-DOORS-ELASTIC-CAPS · count signed cells or lever pulls, never the jobs inside a pull.
import { organId } from '../../loop-agent/organ-id.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { butlerHome } from '../../judge-butler/memory.js';
import type { TickReport } from '../../judge-butler/body.js';
import { causeOf, defectGroups, judgeEvidenceQueue } from './self-levers-judge.js';

type Guards = { floor: number; ceiling: number };
const count = (n: unknown) => typeof n === 'number' && Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0;

export function judgeGuards(d: Record<string, unknown>): Guards | undefined {
  if (typeof d.owner !== 'string' || organId(d.owner) !== organId('JUDGE-BUTLER') || d.per_hour_ceiling === undefined) return;
  const ceiling = count(d.per_hour_ceiling);
  return { floor: Math.min(ceiling, count(d.per_hour_floor)), ceiling };
}

// A shrinking sign queue must not charge previously completed work against the remaining demand.
// Only scene work consumes runner slots. Local signatures, mail and ledger writes can drain without one.
export function judgeCap(id: string, guards: Guards, demand: number, room: number, used = 0) {
  const { floor, ceiling } = guards;
  const heavy = id === 'judge-scene-request' || id === 'judge-scene-author';
  const wanted = heavy ? Math.min(demand, room) : demand + (id === 'judge-sign' ? used : 0);
  const cap = demand > 0 ? Math.min(ceiling, Math.max(floor, wanted)) : 0;
  return { id, demand, room, used, floor, ceiling, cap };
}

export function judgeRoom(home: string): number {
  try {
    const scale = JSON.parse(readFileSync(join(home, 'last-scale.json'), 'utf8'));
    return scale.breakerOpen ? 0 : count(count(scale.maxParallel) - count(scale.capsules));
  } catch { return 0; }
}

export function authorRows(tick: TickReport) {
  // The short queue reason can be clipped before the supply suffix.
  const refused = new Map(tick.signRefused?.map(r => [r.cell, r.why]));
  return (tick.scaleQueue ?? []).filter(r => r.lane === 'evidence' && r.reason === 'sign-refused' &&
    /계약 장면 미등록|contract scene unregistered/iu.test(refused.get(r.cell) ?? r.why) &&
    Number.isSafeInteger(r.pr) && r.pr! > 0 && /^[a-f0-9]{40}$/u.test(r.head ?? ''));
}

export function judgeDemand(root: string) {
  const home = butlerHome(root);
  const room = judgeRoom(home);
  const demand = new Map<string, number>();
  try {
    const tick = JSON.parse(readFileSync(join(home, 'last-tick.json'), 'utf8')) as TickReport;
    const authors = new Set(authorRows(tick).map(r => r.cell));
    const rows = (judgeEvidenceQueue(tick) ?? []).filter(r => r.lane === 'evidence' && typeof r.cell === 'string');
    demand.set('judge-scene-author', authors.size);
    demand.set('judge-scene-request', rows.filter(r => !authors.has(r.cell) && causeOf(r.why) === 'scene').length);
    demand.set('judge-review-core-request', rows.filter(r => causeOf(r.why) === 'review-core').length);
    demand.set('judge-rerequest', rows.length);
    demand.set('judge-defect-bundle', defectGroups(rows).length);
  } catch { demand.clear(); }
  return (id: string, guards: Guards, used: number) => judgeCap(id, guards, demand.get(id) ?? 0, room, used);
}
