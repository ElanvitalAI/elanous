import type { AskTerms } from './ask-terms.js';
import { measuresRoster } from './measures.js';
import { contractFromDocument } from '../goal-contract/index.js';
import { opsNumber } from '../ops-values/reader.js';
import type { StageId, StageTable } from '../stage-capacity/index.js';

export const shareKey = 'fleet-conductor.yaml#mix.stage_share';
const stages = ['impl', 'review', 'repair', 'cheap-check', 'cleanup', 'judge-evidence'] as const;
type Stage = typeof stages[number];
export type StageShare = Record<Stage, number>;

export function readShare(raw: unknown): StageShare | undefined {
  if (!raw || typeof raw !== 'object') return;
  const share = raw as StageShare;
  if (!stages.every(k => Number.isFinite(share[k]) && share[k] >= 0 && share[k] <= 1)) return;
  if (Math.abs(stages.reduce((sum,k) => sum + share[k], 0) - 1) <= Number.EPSILON * stages.length) return share;
}

/** FLEET-SHARE-BOUNDS: what the queues may not decide. New work and repairs together keep `workMin`; cleanup never passes `cleanupMax`. */
export interface ShareBounds { readonly workMin: number; readonly cleanupMax: number }
export const shareBounds = (root?: string): ShareBounds => ({
  workMin: opsNumber('fleet-conductor.yaml#mix.work_share_min', root), cleanupMax: opsNumber('fleet-conductor.yaml#mix.cleanup_share_max', root),
});

/** Scale `part` to `to` and the other stages to the rest, each side keeping its own proportions. An empty side falls to its first stage. */
function rescale(share: StageShare, part: readonly Stage[], to: number): void {
  const scale = (side: readonly Stage[], target: number): void => {
    const sum = side.reduce<number>((n, k) => n + share[k], 0), first = side[0];
    if (!sum) { if (first) share[first] = target; } else for (const k of side) share[k] *= target / sum;
  };
  const rest: Stage[] = stages.filter(k => !part.includes(k));
  scale(part, to); scale(rest, 1 - to);
}

/** Stages the share weighs whose queue was not read. A share made without them gives their work to the others. */
export const unreadQueues = (table: StageTable): string[] => (['impl', 'review', 'pregate', 'train', 'judge'] as const)
  .filter(id => (table.stages.find(r => r.id === id)?.queue ?? null) === null);

// Compare queues in units of each stage's piled line. Give the front
// additional weight proportional to demand, so a cleared queue gets none.
export function fleetShare(table: StageTable, bounds: ShareBounds = shareBounds()): StageShare {
  const demand = (id: StageId, amount?: number) => {
    const row = table.stages.find(r => r.id === id);
    const queue = amount ?? row?.queue ?? 0;
    const units = Math.max(0, queue) / Math.max(1, row?.queueNeed ?? 1);
    return units * (1 + Number(table.verdict.front === id) + (row?.pressureShare ?? 0));
  };
  const reds = table.aux.pregate_reds_per_hour;
  const weights: StageShare = {
    impl: demand('impl'), review: demand('review'),
    repair: demand('pregate', typeof reds === 'number' ? reds : 0),
    'cheap-check': demand('pregate'), cleanup: demand('train'),
    'judge-evidence': demand('judge'),
  };
  const total = stages.reduce((sum,k) => sum + weights[k], 0);
  if (!total) weights.impl = 1;
  else for (const k of stages) weights[k] /= total;
  // 12-23 05:16: a train queue of 160 with 45 waiting reviews gave cleanup 85% and new work 5%.
  if (weights.cleanup > bounds.cleanupMax) rescale(weights, ['cleanup'], bounds.cleanupMax);
  if (weights.impl + weights.repair < bounds.workMin) rescale(weights, ['impl', 'repair'], bounds.workMin);
  weights.impl = Math.max(0, 1 - stages.reduce((sum, k) => k === 'impl' ? sum : sum + weights[k], 0)); // the map must sum to 1 exactly
  return weights;
}

function stage(kind: string): Stage {
  switch (kind) {
    case 'land-repair': case 'main-red': case 'repair': return 'repair';
    case 'sim-scene': case 'judge-evidence': return 'judge-evidence';
    case 'review': case 'cheap-check': case 'cleanup': return kind;
    default: return 'impl';
  }
}
/** The same stage classifier used by stageOrder, exposed for answer telemetry. */
export const stageOf = (kind: string): Stage => stage(kind);

/** BOARD-FIRST: the cells an order names, by id or by the start of one («DESIGN-*») · '' names none. */
export interface BoardFirst { readonly cells: readonly string[]; readonly share: number }
export const boardFirst = (cells: string, share: number): BoardFirst => ({ cells: cells.split(',').map(x => x.trim()).filter(Boolean), share });
export const namedFirst = (id: string, first: BoardFirst | undefined): boolean =>
  (first?.cells ?? []).some(c => c.endsWith('*') ? id.startsWith(c.slice(0, -1)) : id === c);
// Wildcard orders remain open until the next boards have been checked.
export function missingFirst(first: BoardFirst | undefined, ids: readonly string[]): string[] {
  return (first?.cells ?? []).filter(name => name.endsWith('*') || !ids.includes(name));
}
/** ASKS-KEEP-TO-SHARE: an asked goal that counts toward the share of asks. One for a cell the order names is the roster's own work. */
export const sharedAsk = (g: { readonly askRunId?: string; readonly kind: string; readonly goal?: string; readonly terms?: AskTerms }, first: BoardFirst | undefined): boolean => {
  if (!g.askRunId || !isNewWork(g.kind) || measuresRoster(g)) return false;
  const read = first?.cells.length ? contractFromDocument(g.goal ?? '') : null;
  return !(read && 'value' in read && read.value.goal && namedFirst(read.value.goal, first));
};
export const isNewWork = (kind: string): boolean => stage(kind) === 'impl';

/** The least that goals to build hold of the new work (running and ahead in the line) while one of them waits, whatever the others may hold. */
export function buildFloor<T>(line: readonly T[], min: number, running: { readonly build: number; readonly all: number }, newWork: (x: T) => boolean, build: (x: T) => boolean): T[] {
  const left = line.filter(newWork);
  let b = running.build, all = running.all;
  return line.map(x => {
    if (!newWork(x)) return x;
    const next = b < min * (all + 1) ? left.findIndex(build) : -1, take = left.splice(Math.max(next, 0), 1)[0]!;
    all++; if (build(take)) b++;
    return take;
  });
}

/** Named goals stand first among the new-work places of the line until they hold `share` of the new work (running and ahead in the line);
 *  then the others take turns with them. Every other place keeps its goal, and with one side out of goals the other side goes on. */
export function firstInLine<T>(line: readonly T[], share: number, running: { readonly named: number; readonly all: number },
  newWork: (x: T) => boolean, named: (x: T) => boolean): T[] {
  const front = line.filter(x => newWork(x) && named(x)), rest = line.filter(x => newWork(x) && !named(x));
  if (!front.length || !rest.length) return [...line];
  let f = running.named, all = running.all;
  return line.map(x => {
    if (!newWork(x)) return x;
    const take = !rest.length || (front.length > 0 && f < share * (all + 1));
    all++; if (take) f++;
    return (take ? front : rest).shift()!;
  });
}

/** THE-OLDEST-REPAIR-HAS-A-TURN: of the repairs (at work and ahead in the line) this share goes to the one that waited longest, the rest keep their order.
 *  Clear reviews and small changes come first by rule, so a large or unclear one stood behind every new red: 12-30, 167 of 230 repairs that got a body
 *  were written the same day, and 27 open ones waited from before 12-29. `may` = it can start; `turns` = who stands there for its age. */
export function oldestInTurn<T>(line: readonly T[], share: number, running: { readonly old: number; readonly all: number }, may: (x: T) => boolean, since: (x: T) => string): { line: T[]; turns: ReadonlySet<T> } {
  const turns = new Set<T>(), taken = new Set<T>(), age = line.filter(may).sort((a, b) => since(a).localeCompare(since(b)));
  if (!(share > 0)) return { line: [...line], turns };
  let old = running.old, all = running.all, next = 0;
  const out = line.map(() => {
    while (age.length && taken.has(age[0]!)) age.shift();
    while (next < line.length && taken.has(line[next]!)) next++;
    const turn = age.length > 0 && old + 1 <= share * (all + 1), x = turn ? age.shift()! : line[next]!;
    // Only one that can start counts: a place given to one that starts nowhere is no turn.
    if (may(x)) { all++; if (turn) { old++; turns.add(x); } }
    taken.add(x); return x;
  });
  return { line: out, turns };
}

// Smooth weighted round robin within priority bands. Redistribute absent
// lanes immediately, then drain zero-weight work in original order.
export function stageOrder<T>(items: T[], share: StageShare | undefined,
  kind: (item: T) => string, band: (item: T) => string): T[] {
  if (!share) return items;
  const result: T[] = [];
  for (let start = 0; start < items.length;) {
    const key = band(items[start]!);
    let end = start;
    const lanes = new Map<Stage, { rows: T[]; next: number; credit: number }>();
    const fallback: T[] = [];
    while (end < items.length && band(items[end]!) === key) {
      const item = items[end++]!, k = stage(kind(item));
      if (!share[k]) { fallback.push(item); continue; }
      if (!lanes.has(k)) lanes.set(k, { rows: [], next: 0, credit: 0 });
      lanes.get(k)!.rows.push(item);
    }
    while (lanes.size) {
      let best: Stage | undefined, sum = 0;
      for (const [k, lane] of lanes) {
        sum += share[k];
        lane.credit += share[k];
        if (!best || lane.credit > lanes.get(best)!.credit) best = k;
      }
      const lane = lanes.get(best!)!;
      result.push(lane.rows[lane.next++]!);
      lane.credit -= sum;
      if (lane.next === lane.rows.length) lanes.delete(best!);
    }
    result.push(...fallback);
    start = end;
  }
  return result;
}
