// TM-LEVERS-FROM-REFUSAL-TAXONOMY — TRAIN-MANAGER's three levers (order-pin · repair-lane · stack-rebind) cover today's five
// refusal bottlenecks. No shadow mode: the shipped land-train adapt node (trainHandlers · the shipped train-situations table)
// classifies a synthetic hour, then applyTaxonomyRemedies pulls the shipped levers (runtime lane pins · repair-wake.json ·
// the stack rebuild) on a temp universe. Fakes: the open-PR snapshot · the land ledger · the GitHub base read · the rebuild.
// Literal expectations (OPS-RULES 11):
//   FIVE     Refusal rows alone drive pins and conflict wakes. Missing receipts and Windows evidence
//            must reach Rx even with unrelated work on the same PR.
//   RX       a class with no own lever (review-required) leaves one Rx row to its category owner (REVIEW-LOOP) with a
//            cause, a due, and a machine verify. An unclassified class (brand-new-gap) is one TC defect row.
//   EDGE     an empty hour (below the pattern bar) pulls nothing and writes no row. A duplicate class in the same hour
//            does not write a second row. A lever that throws still leaves the row.
//   MUTATION a class mapped to a lever that is not wired pulls nothing and the row names «not wired» — the scene treats
//            a silent class (no lever, no row) as red.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readRx, rxPath, loadElanLedgerPolicy } from '../../../kit/elan-ledger/index.js';
import { putRuntimePin, readRuntimePins } from '../../../kit/lane-pins/index.js';
import { liveLandRepairPorts } from '../../../kit/elan-organ/rx-levers-bodies.js';
import type { SelfLever } from '../../../kit/elan-organ/self-breach-act.js';
import { landStackRebindLever, trainSelfLevers, type OrderPinPorts, type StackMove, type StackRebindPorts } from '../../../kit/elan-organ/self-levers-train.js';
import { readRepairWake } from '../../../kit/smart-merge/repair-lane.js';
import { parseTrainSituations } from '../../../land-graph/train/adapt.js';
import { trainHandlers, type TrainPorts, type TrainRunResult } from '../../../land-graph/train/body.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { applyTaxonomyRemedies, TAXONOMY_LEVER, type SuperviseAct } from '../../../land-graph/train/refusals.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const T0 = Date.parse('2026-12-19T06:00:00.000Z');
const MIN = 60_000;
const iso = (ms: number) => new Date(ms).toISOString();
const sha = (n: number | string) => `${String(n).replace(/\W/g, '').padEnd(40, 'a').slice(0, 40)}`;
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff).slice(0, 2000) });

const SIT = parseTrainSituations(readFileSync(join(import.meta.dir, '../../../../graphs/land/train-situations.yaml'), 'utf8'));
const POLICY = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../../graphs/policies/land-train.yaml'), 'utf8'));

/** The five tracked bottlenecks and the lever each one must pull. Literals — not read back from the product table. */
const FIVE: ReadonlyArray<{ code: string; lever: string; event: string; cls?: string; verdict?: string; why?: string }> = [
  { code: 'train.check:red', lever: 'land-order-pin', event: 'train.check', verdict: 'red' },
  { code: 'train.conflict', lever: 'land-repair-lane', event: 'train.conflict' },
  { code: 'no-receipt', lever: 'land-stack-rebind', event: 'refused', cls: 'no-receipt' },
  { code: 'win-real-machine-missing', lever: 'land-repair-lane', event: 'refused', cls: 'win-real-machine-missing' },
  { code: 'tsc-timeout:no-free-slot', lever: 'land-order-pin', event: 'refused', cls: 'tsc-timeout', why: 'reason=no-free-slot' },
];

interface Pr { number: number; head: string; base: string; draft: boolean; state: 'OPEN'; title: string; files: string[]; labels: string[]; headRef?: string; crossRepo?: boolean }
const pr = (number: number, files: string[], o: Partial<Pr> = {}): Pr => ({ number, head: sha(number), base: 'main', draft: false, state: 'OPEN', title: `[OP] PR ${number}`, files, labels: [], ...o });

function hourRows(shape: { event: string; action?: string; cls?: string; verdict?: string; why?: string }, n = 24, prs = 6, from = T0 - 50 * MIN): Record<string, unknown>[] {
  return Array.from({ length: n }, (_, i) => {
    const at = iso(from + Math.floor((i * 40 * MIN) / n));
    if (shape.event === 'train.check') {
      // land-train-check records the whole train. Only the second car of the first pair is eligible.
      const first = 48000 + ((2 * i) % prs);
      return { at, ...shape, train: i + 1, cars: [first + 1, first], isolation: true, speculative: false, detail: 'combined check failed' };
    }
    const pr = 48000 + (i % prs);
    return { at, pr, head: sha(pr), mode: 'live', ...shape };
  });
}

interface World {
  root: string;
  prs: Pr[];
  calls: string[];
  levers: Record<string, SelfLever>;
}

function world(ctx: SimWorldScenarioContext, name: string, ledger: Record<string, unknown>[], prs: Pr[]): World {
  const root = join(ctx.universeRoot, name);
  mkdirSync(join(root, 'land-graph'), { recursive: true });
  writeFileSync(join(root, 'land-graph', 'ledger.jsonl'), ledger.map(r => JSON.stringify(r)).join('\n') + '\n');
  const read = () => readFileSync(join(root, 'land-graph', 'ledger.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
  const calls: string[] = [];
  const order: OrderPinPorts = {
    ledger: read, prs: () => prs, pack: () => new Set<string>(),
    runtimePins: (nowMs) => readRuntimePins(root, nowMs),
    putPin: (p, nowMs) => { putRuntimePin(root, p, nowMs); },
    limits: () => ({ ttlMin: 120, activeMax: 4 }),
  };
  const stack: StackRebindPorts = {
    ledger: read, prs: () => prs, limits: () => ({ stallH: 24, perPull: 2 }),
    holds: () => new Set<number>(),
    handedOn: () => new Set<number>(),
    baseMeta: (n) => { calls.push(`meta #${n}`); return { state: 'OPEN', headRef: `op/b${n}`, base: 'main', draft: false, title: `[OP] base ${n}`, labels: [] }; },
    rebuild: (m: StackMove, push: boolean) => {
      calls.push(`rebuild #${m.pr} ${push ? 'push' : 'dry'}`);
      const newHead = sha(`${m.pr}f`);
      if (push) { const p = prs.find(x => x.number === m.pr); if (p) p.head = newHead; }
      return { result: 'rebuilt', parents: [m.baseHead], newHead };
    },
    setBase: (n, base) => { calls.push(`base #${n} → ${base}`); const p = prs.find(x => x.number === n); if (p) p.base = base; return { ok: true }; },
  };
  const levers: Record<string, SelfLever> = { ...trainSelfLevers(order, liveLandRepairPorts(root)), 'land-stack-rebind': landStackRebindLever(stack) };
  return { root, prs, calls, levers };
}

/** The open PRs a lever can actually move: a slot hog beside a waiting car, a churn head, a stalled stack. */
function leverPrs(): Pr[] {
  const hog = pr(48100, ['src/land-graph/train/body.ts']);
  const wait = pr(48101, ['src/land-graph/train/body.ts']);
  const churn = pr(48102, ['src/kit/x.ts']);
  const child = pr(48110, ['src/kit/y.ts'], { base: 'op/b48109', headRef: 'op/c48110' });
  const base = pr(48109, ['src/kit/y.ts'], { headRef: 'op/b48109' });
  return [hog, wait, churn, child, base];
}

function leverLedger(now: number): Record<string, unknown>[] {
  const rows: Record<string, unknown>[] = [];
  for (const m of [-40, -20]) rows.push({ at: iso(now + m * MIN), pr: 48100, head: sha(48100), event: 'landing', mode: 'live' });
  rows.push({ at: iso(now - 15 * MIN), pr: 48102, head: sha(48102), event: 'refused', cls: 'merge-conflict', mode: 'live' });
  rows.push({ at: iso(now - 30 * 60 * MIN), pr: 48109, head: sha(48109), event: 'decision', action: 'wait', cls: 'merge-conflict', mode: 'live' });
  rows.push({ at: iso(now - 10 * MIN), pr: 48110, head: sha(48110), event: 'decision', action: 'wait', cls: 'waits-on-base', why: 'waits-on-base #48109 (op/b48109)', mode: 'live' });
  return rows;
}

const emptyOut = (): TrainRunResult => ({ status: '', path: [], runId: undefined, trains: [], landed: [], culprits: [], sentBack: [], deferred: [], human: [], adjustments: [], speculation: { started: 0, kept: 0, discarded: 0 }, kpis: {} } as unknown as TrainRunResult);

async function adapt(ctx: SimWorldScenarioContext, name: string, land: Record<string, unknown>[], w: World): Promise<{ ledger: Record<string, unknown>[] }> {
  const ledger: Record<string, unknown>[] = [];
  const ports = {
    now: () => T0, ledger: (e: Record<string, unknown>) => { ledger.push(e); }, history: () => land.filter(r => r.event === 'train.conflict' || r.event === 'train.check'), situations: () => SIT,
    supervise: {
      accountable: 'TRAIN-MANAGER', rows: () => land.filter(r => r.event !== 'train.conflict' && r.event !== 'train.check'), upOf: (id: string) => (id === 'TRAIN-MANAGER' ? 'TC' : null),
      post: () => 'sig', kpi: () => {},
      remedy: { stateRoot: w.root, levers: w.levers },
    },
  } as unknown as TrainPorts;
  await trainHandlers([], ports, POLICY, emptyOut())['land-train-adapt']!({} as never);
  ctx.recorder.event('taxonomy.adapt', { name, rows: ledger.filter(r => r.event === 'train.taxonomy').length });
  return { ledger };
}

function remediesOf(ledger: Record<string, unknown>[]): Record<string, unknown>[] {
  return ledger.filter(r => r.event === 'train.taxonomy');
}

async function five(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome | null> {
  const seen = new Map<string, { lever: string | null; pulled: boolean }>();
  for (const b of FIVE) {
    const { code, lever, ...event } = b;
    const rows = hourRows(event);
    const name = b.code.replace(/[:]/g, '-');
    const pin = lever === 'land-order-pin';
    const conflict = code === 'train.conflict';
    // No hog, merge-conflict or stalled base is needed to act on the refusal itself.
    const prs = [pr(48000, ['src/shared.ts']), pr(47999, ['src/shared.ts'])];
    const w = world(ctx, name, b.event === 'refused' ? rows : [], prs);
    const row = remediesOf((await adapt(ctx, b.code, rows, w)).ledger).find(r => r.code === b.code);
    const hasRx = (world: World, remedy: typeof row) => {
      const rx = readRx(rxPath(world.root, 'organ', { organ: 'tc' }, loadElanLedgerPolicy())).find(r => r.id === remedy?.rx);
      return remedy?.pulled === false && rx?.symptom.includes(b.code)
        && Array.from({ length: 6 }, (_, i) => '#' + (48000 + i)).every(id => rx.symptom.includes(id));
    };
    if (!row || row.lever !== b.lever) return fail(`FIVE: ${b.code} lever`, row ?? w.calls);
    if (pin) {
      const pins = readRuntimePins(w.root, T0);
      if (!row.pulled || pins.length !== 1 || pins[0]?.prs.join() !== '48000,47999')
        return fail(`FIVE: ${b.code} did not prioritize the refused car`, { row, pins });
    } else if (conflict) {
      const wake = readRepairWake(w.root)?.prs ?? [];
      if (!row.pulled || !wake.some(x => x.pr === 48000 && x.head === sha(48000)))
        return fail('FIVE: conflict did not wake the refused head', { row, wake });
    } else if (!hasRx(w, row)) return fail(`FIVE: ${b.code} missing Rx`, row);
    seen.set(b.code, { lever: b.lever, pulled: !!row.pulled });

    // A different cause on the very same PR must not substitute for a missing target.
    const target = b.lever === 'land-repair-lane' ? 48102 : 48110;
    const decoys = leverLedger(T0);
    const candidates = leverPrs();
    if (!pin) {
      for (const p of candidates) if (p.number === target) { p.number = 48000; p.head = sha(48000); }
      for (const r of decoys) if (r.pr === target) { r.pr = 48000; r.head = sha(48000); }
    }
    const refused = conflict ? rows.map(r => ({ ...r, head: sha('old') })) : rows;
    const other = world(ctx, 'miss-' + name, [...decoys, ...(b.event === 'refused' ? rows : [])], candidates);
    const miss = remediesOf((await adapt(ctx, b.code, [...decoys, ...refused], other)).ledger).find(r => r.code === b.code);
    if (!hasRx(other, miss) || readRuntimePins(other.root, T0).length || readRepairWake(other.root)?.prs.length || other.calls.length)
      return fail(`FIVE: ${b.code} must leave unrelated work alone and name the refusal in Rx`, { miss, calls: other.calls });
  }
  if (seen.size !== 5) return fail('FIVE: not all five bottlenecks acted', [...seen.keys()]);
  const levers = new Set([...seen.values()].map(v => v.lever));
  if (![...levers].every(l => l === 'land-order-pin' || l === 'land-repair-lane' || l === 'land-stack-rebind')) return fail('FIVE: a lever outside the three', [...levers]);
  ctx.recorder.event('taxonomy.five', { codes: [...seen.keys()], levers: [...levers] });
  return null;
}

async function rx(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome | null> {
  const review = hourRows({ event: 'decision', action: 'wait', cls: 'review-required' });
  const w = world(ctx, 'rx-review', review, leverPrs());
  const { ledger } = await adapt(ctx, 'review-required', review, w);
  const row = remediesOf(ledger).find(r => r.code === 'review-required');
  if (!row || row.lever !== null || row.pulled !== false || row.owner !== 'REVIEW-LOOP') return fail('RX: review-required is REVIEW-LOOP row, no own lever', row);
  const policy = loadElanLedgerPolicy();
  const path = rxPath(w.root, 'organ', { organ: 'tc' }, policy);
  const rows = readRx(path);
  const written = rows.find(r => r.id === row.rx);
  if (!written) return fail('RX: the row was not written', { id: row.rx, rows });
  if (written.actor !== 'REVIEW-LOOP') return fail('RX: actor', written.actor);
  if (!written.symptom.includes('review-required')) return fail('RX: symptom names the cause', written.symptom);
  if (Date.parse(written.due) - T0 !== 60 * MIN) return fail('RX: due is one window out', written.due);
  if (written.verify !== 'land_refusal_top1_cleared_1h measured') return fail('RX: verify is a machine predicate', written.verify);
  // an unclassified class is a TC defect row
  const unknown = hourRows({ event: 'refused', cls: 'brand-new-gap' });
  const w2 = world(ctx, 'rx-unknown', unknown, leverPrs());
  const u = await adapt(ctx, 'brand-new-gap', unknown, w2);
  const urow = remediesOf(u.ledger).find(r => r.code === 'brand-new-gap');
  if (!urow || urow.owner !== 'TC' || urow.lever !== null) return fail('RX: an unclassified class is a TC defect row', urow);
  const urows = readRx(rxPath(w2.root, 'organ', { organ: 'tc' }, policy));
  if (!urows.some(r => r.actor === 'TC' && r.symptom.includes('brand-new-gap'))) return fail('RX: the TC row is on disk', urows);
  ctx.recorder.event('taxonomy.rx', { review: written.id, unknown: urow.rx });
  return null;
}

function edge(ctx: SimWorldScenarioContext): SimWorldScenarioOutcome | null {
  const w = world(ctx, 'edge', [], leverPrs());
  const policy = loadElanLedgerPolicy();
  const empty = applyTaxonomyRemedies([], { stateRoot: w.root, levers: w.levers, now: new Date(T0), policy });
  if (empty.length) return fail('EDGE: an empty hour writes nothing', empty);
  const act = (code: string, over: Partial<SuperviseAct> = {}): SuperviseAct => ({
    act: 'repair', code, category: 'land', to: 'TRAIN-MANAGER', step: 0, count: 24, prs: 6, hosts: [], reason: 'top-1',
    next: { owner: 'TRAIN-MANAGER', blocker: code, requiredChange: 'move it', lever: null }, ...over,
  });
  const below = applyTaxonomyRemedies([act('review-required', { count: 0, category: 'review', to: 'REVIEW-LOOP' })], { stateRoot: w.root, levers: w.levers, now: new Date(T0), policy });
  if (below.length) return fail('EDGE: a class below the pattern bar is not a bottleneck', below.map(r => r.code));
  const review = { category: 'review', to: 'REVIEW-LOOP' } as const;
  const once = applyTaxonomyRemedies([act('review-required', review)], { stateRoot: w.root, levers: w.levers, now: new Date(T0), policy });
  const twice = applyTaxonomyRemedies([act('review-required', review)], { stateRoot: w.root, levers: w.levers, now: new Date(T0 + 10 * MIN), policy });
  const path = rxPath(w.root, 'organ', { organ: 'tc' }, policy);
  const lines = readFileSync(path, 'utf8').split('\n').filter(l => l.includes('tm:taxonomy:review-required@'));
  if (once.length !== 1 || twice.length !== 0 || lines.length !== 1) return fail('EDGE: one row per code per hour', { lines: lines.length });
  // a wired lever that throws still leaves the row
  const boom: SelfLever = { pull: () => { throw new Error('pin store full'); } };
  const thrown = applyTaxonomyRemedies([act('train.conflict')], { stateRoot: join(w.root, 'boom'), levers: { 'land-repair-lane': boom }, now: new Date(T0), policy });
  if (thrown.length !== 1 || thrown[0]!.pulled || !thrown[0]!.rx || !/pin store full/.test(thrown[0]!.why)) return fail('EDGE: a thrown lever leaves the row with the reason', thrown);
  ctx.recorder.event('taxonomy.edge', { rows: lines.length, thrown: thrown[0]!.rx });
  return null;
}

function mutation(ctx: SimWorldScenarioContext): SimWorldScenarioOutcome | null {
  // The mapped lever is absent. A silent class (no pull, no row) is the defect this scene refuses.
  const w = world(ctx, 'mutation', [], leverPrs());
  const act: SuperviseAct = {
    act: 'repair', code: 'train.conflict', category: 'land', to: 'TRAIN-MANAGER', step: 0, count: 24, prs: 6, hosts: [], reason: 'top-1',
    next: { owner: 'TRAIN-MANAGER', blocker: 'train.conflict', requiredChange: 'wake the lane', lever: 'land-repair-lane' },
  };
  const got = applyTaxonomyRemedies([act], { stateRoot: w.root, levers: {}, now: new Date(T0) });
  if (got.length !== 1 || got[0]!.pulled || got[0]!.rx === null || !/not wired/.test(got[0]!.why)) return fail('MUTATION: an unwired lever must leave a row, not silence', got);
  if (TAXONOMY_LEVER['train.conflict'] !== 'land-repair-lane') return fail('MUTATION: the table no longer names the repair lane', TAXONOMY_LEVER);
  ctx.recorder.event('taxonomy.mutation', { why: got[0]!.why });
  return null;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'TM-LEVERS-FROM-REFUSAL-TAXONOMY',
    title: "TRAIN-MANAGER's three levers cover today's five refusal bottlenecks",
    async run(ctx) {
      ctx.recorder.event('taxonomy.start', { scene: ctx.scenarioId, seed: ctx.seed });
      for (const step of [five, rx]) {
        const r = await step(ctx);
        if (r) return r;
      }
      const e = edge(ctx); if (e) return e;
      const m = mutation(ctx); if (m) return m;
      return { ok: true };
    },
  },
];
