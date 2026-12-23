// RUN-WITHOUT-A-HAND — did a person touch this run? Observe = every graph run carries the answer on its last row (`hand`). Judge = per
// axis of the operating north star (graphs/policies/north-star-axes.yaml): of the runs that did something, how many ended well with no
// person. Repair and handover = a start nobody recorded is `unknown` and is never counted as «alone»; the reader shows it as its own number.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { policiesDir } from '../kit/ops-values/reader.js';
import type { GraphRunState } from './runner-types.js';

export interface HandMark { readonly by: 'nobody' | 'person' | 'unknown'; /** what a person did, by node; or who started it */ readonly acts: readonly string[] }
type Run = Pick<GraphRunState, 'nodes' | 'startedBy' | 'handActs'>;
const field = (v: unknown, k: string): unknown => v && typeof v === 'object' ? (v as Record<string, unknown>)[k] : undefined;
/** A node result names a person's act in `hand` (goal-to-main: who made the landing). */
function namedAct(output: unknown): string | undefined {
  let o = output;
  if (typeof o === 'string') { if (!o.includes('"hand"')) return undefined; try { o = JSON.parse(o); } catch { return undefined; } }
  const act = field(field(o, 'result') ?? o, 'hand');
  return typeof act === 'string' && act ? act : undefined;
}
export function handMark(run: Run): HandMark {
  const acts = run.nodes.flatMap(n => [
    ...(n.decidedBy || n.decidedAt ? [`${n.nodeId}: decided by ${n.decidedBy ?? 'a person without a name'}`] : []),
    ...(n.waiver?.approvedBy || n.waiver?.ownerWaived ? [`${n.nodeId}: waived by ${n.waiver.approvedBy ?? 'the owner'}`] : []),
    ...[namedAct(n.output)].filter(a => a !== undefined).map(a => `${n.nodeId}: ${a}`),
  ]);
  acts.push(...run.handActs ?? []);
  // Every start says who made it. A run saved before that stays `unknown`: a person can type the window that a trigger gives.
  const start = run.startedBy;
  if (start === 'person') acts.unshift('started by a person');
  if (acts.length) return { by: 'person', acts };
  return start ? { by: 'nobody', acts: [`started by ${start}`] } : { by: 'unknown', acts: [] };
}

export interface AxisGraph {
  readonly graph: string;
  /** by node, the outcomes that mean «it changed something». A run without one of them did nothing. */
  readonly acted: Readonly<Record<string, readonly string[]>>;
  /** the graph ends here when it gave up: the run ends `done` and is a failure */
  readonly gaveUp?: readonly string[];
  /** it only measures: its runs are no success of the axis, but its failures are shown */
  readonly looks?: boolean;
}
export interface Axis { readonly axis: string; readonly graphs: readonly AxisGraph[] }
export interface AxisRow {
  /** `acted` = `done` + `failed` + `open`. `person` = of all of them, whatever their end. `alone` and `unknown` (nobody wrote who started it) = of `done` */
  readonly axis: string; readonly acted: number; readonly done: number; readonly failed: number; readonly open: number; readonly person: number; readonly alone: number; readonly unknown: number;
  readonly looks: { readonly done: number; readonly failed: number }; /** no graph of this axis changes anything yet */ readonly noGraph: boolean;
  /** `graph/node: reason` of the failed runs, the most frequent first */
  readonly causes: readonly { readonly why: string; readonly n: number }[];
}
type Node = GraphRunState['nodes'][number];
/** A command node answers flat, a handler node inside `result`. */
const answerOf = (n: Node): Record<string, unknown> => {
  try { const o: unknown = typeof n.output === 'string' ? JSON.parse(n.output) : n.output, r = field(o, 'result'); return { ...(r && typeof r === 'object' ? r : {}), ...(o && typeof o === 'object' ? o : {}) } as Record<string, unknown>; } catch { return {}; }
};
const refused = (n: Node): boolean => !n.ok || /^(fail|failed|error)$/.test(String(answerOf(n).outcome ?? ''));
/** The node's own outcome says that it changed something. Two answers with such an outcome changed nothing: an empty list of what it did (spot
 *  `retire`), and `before`: the work was done before this walk (body-wrap `commit`, `push`, `pr`). */
const changed = (g: AxisGraph, n: Node): boolean => { const o = answerOf(n); return n.ok && g.acted[n.nodeId]!.includes(String(o.outcome ?? '')) && o.before !== true && !(Array.isArray(o.done) && !o.done.length); };
/** Digits that differ from run to run (times, ids, hosts) must not split one cause into many. */
function causeOf(run: GraphRunState, bad: Node | undefined): string {
  const o = bad ? answerOf(bad) : {};
  const why = String(o.error ?? o.why ?? bad?.reason ?? bad?.error ?? run.reason ?? 'no reason written');
  return `${run.graphId}/${bad?.nodeId ?? run.path.at(-1)}: ${why.replace(/[0-9a-f]{8,}|\d{6,}/g, '#').replace(/\s+/g, ' ').slice(0, 160)}`;
}

const validActed = (g: { acted?: unknown; looks?: boolean }): boolean => g.looks === true || !!g.acted && typeof g.acted === 'object' && !Array.isArray(g.acted)
  && Object.values(g.acted).length > 0 && Object.values(g.acted).every(v => Array.isArray(v) && v.length > 0);
export function loadAxes(text = readFileSync(join(policiesDir(), 'north-star-axes.yaml'), 'utf8')): Axis[] {
  const axes = (parse(text) as { axes?: unknown })?.axes;
  if (!axes || typeof axes !== 'object') throw new Error('Invalid north-star-axes');
  return Object.entries(axes as Record<string, unknown>).map(([axis, list]) => {
    if (!Array.isArray(list) || list.some(g => typeof g?.graph !== 'string' || !validActed(g) || (g.gaveUp !== undefined && !Array.isArray(g.gaveUp)))) throw new Error(`Invalid north-star-axes ${axis}`);
    return { axis, graphs: (list as AxisGraph[]).map(g => ({ ...g, acted: g.acted ?? {} })) };
  });
}
/** The runs of these graphs that were written since; the folder of every graph together holds tens of thousands. */
export function runsOf(root: string, axes: readonly Axis[], since: number): { runs: GraphRunState[]; unreadable: number } {
  const runs: GraphRunState[] = []; let unreadable = 0;
  for (const id of new Set(axes.flatMap(a => a.graphs.map(g => g.graph)))) {
    const dir = join(root, 'graph-runs', id);
    if (existsSync(dir)) for (const file of readdirSync(dir)) {
      if (!file.endsWith('.json') || /\.json\.\d+\.decision\.json$/.test(file)) continue;
      try {
        if (statSync(join(dir, file)).mtimeMs < since) continue;
        const run = JSON.parse(readFileSync(join(dir, file), 'utf8')) as GraphRunState;
        if (run.graphId !== id || !Array.isArray(run.nodes) || !Array.isArray(run.path)) throw new Error('not a run');
        runs.push(run);
      } catch { unreadable++; }
    }
  }
  return { runs, unreadable };
}
/** `alone` = did something, ended done with no refused step, nobody touched it. How a run ended and who touched it are two questions. */
export function axisRows(runs: readonly GraphRunState[], axes: readonly Axis[], since: number): AxisRow[] {
  return axes.map(({ axis, graphs }) => {
    const n = { acted: 0, done: 0, failed: 0, open: 0, person: 0, alone: 0, unknown: 0 }, looks = { done: 0, failed: 0 }, causes = new Map<string, number>();
    for (const run of runs) {
      const g = graphs.find(x => x.graph === run.graphId);
      // a replay that changes nothing (`goal-to-main` shadow) says so in a node
      if (!g || run.dryRun || !(Date.parse(run.startedAt ?? '') >= since) || run.nodes.some(x => /"(outcome|why)":"shadow/.test(typeof x.output === 'string' ? x.output : ''))) continue;
      const did = run.nodes.filter(x => Object.hasOwn(g.acted, x.nodeId));
      const bad = did.find(refused) ?? (run.status === 'done' ? undefined : run.nodes.find(x => !x.ok) ?? [...run.nodes].reverse().find(x => refused(x)));
      const gaveUp = run.path.some(id => g.gaveUp?.includes(id));
      const failed = run.finishedAt !== undefined && (run.status !== 'done' || did.some(refused) || gaveUp);
      // it ended well before it changed anything, or it found nothing to do; one that failed on the way there is a failure of the axis
      if (!g.looks && !failed && run.finishedAt !== undefined && !did.some(x => changed(g, x))) continue;
      if (failed) { const why = causeOf(run, bad); causes.set(why, (causes.get(why) ?? 0) + 1); }
      if (g.looks) { if (failed) looks.failed++; else if (run.finishedAt) looks.done++; continue; }
      n.acted++;
      const by = (run.hand ?? handMark(run)).by;
      if (by === 'person') n.person++;
      if (!run.finishedAt) n.open++;
      else if (failed) n.failed++;
      else { n.done++; if (by === 'nobody') n.alone++; else if (by === 'unknown') n.unknown++; }
    }
    return { axis, ...n, looks, noGraph: !graphs.some(g => !g.looks), causes: [...causes].map(([why, k]) => ({ why, n: k })).sort((x, y) => y.n - x.n) };
  });
}
export const axisLine = (r: AxisRow): string => `${r.axis} · ${r.noGraph ? 'no graph does this yet' : r.acted
  ? `alone ${r.alone}/${r.acted} · done ${r.done} · failed ${r.failed} · open ${r.open} · a person touched ${r.person} · start not recorded ${r.unknown}` : 'no run did anything'}${r.looks.done + r.looks.failed ? ` · measured only ${r.looks.done} ok ${r.looks.failed} failed` : ''}`;
