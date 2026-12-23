// LANDLINE-HAND-LANE-ABSORB regression — owner result files ride the land-batch train (src/self-implement/
// owner-result-ingest.ts) through the hand lane's four gates, with no hand ingest:
//   main tick    — inspect(name patterns) · 828a typing(one train per type) · review-first exclusion ·
//                  collect-once · the 10-min tick budget(maxRiders) — observed literals per seed (E1: a green row is
//                  refused when the observed ledger drifts from the literal expectation — ratchet/iso/newfail ≠ 0)
//   empty rules  — a rules file with no `name:` lines refuses the whole tick (fail closed)
//   bad selector — a `review-first:` line that is not `contains:<token>` excludes the whole tick (fail closed)
import { runOwnerResultTick, type OwnerResultRider } from '../../../self-implement/owner-result-ingest.js';
import type { SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const RULES = ['name: owner:.+ 828:.+', 'review-first: contains:first'];

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

function world(ctx: SimWorldScenarioContext) {
  const gates: number[][] = []; const landed: number[] = []; const collected: number[][] = []; const observed: unknown[] = [];
  const ports = {
    integrate: (group: readonly { number: number }[]) =>
      ({ commitSha: (group.reduce((a, g) => a * 31 + g.number, 7) % 0xffffff).toString(16).padStart(40, '0'), conflicts: [] }),
    gate: (_sha: string, numbers: number[]) => { gates.push([...numbers]); return 'pass' as const; },
    land: (r: OwnerResultRider) => { landed.push(r.pr); return true; },
    collectResults: (rows: readonly OwnerResultRider[]) => { collected.push(rows.map(r => r.pr)); },
    observe: (o: unknown) => { observed.push(o); },
  };
  return { ports, gates, landed, collected, observed };
}

const asRow = (r: { refused: readonly { pr: number }[]; excluded: readonly { pr: number }[]; deferred: readonly { pr: number }[]; collected: readonly number[]; landed: readonly { pr: number }[] }) =>
  ({ refused: r.refused, excluded: r.excluded, deferred: r.deferred, collected: r.collected, landed: r.landed.map(l => l.pr) });

export async function runLandlineHandLaneRegression(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;
  const base = 100 * seed;
  const rider = (n: number, type: string, extra: Partial<OwnerResultRider> = {}): OwnerResultRider =>
    ({ pr: base + n, name: `owner:relay-${seed}-${n} 828:${type}`, bundleType: type, files: [`src/res-${seed}-${n}.ts`], landed: false, ...extra });
  const rows = [
    rider(1, '828a'),                                                    // rides the 828a batch
    rider(2, '828b'),                                                    // rides its own 828b train — never shares a gate with 828a
    rider(3, '828a', { landed: true }),                                  // already landed → collected once, in input order
    rider(4, '828a', { name: `owner:relay-first-${seed} 828:828a` }),    // review-first selector match → excluded until reviewed
    rider(5, '828a', { name: `hand-${seed}-note.txt` }),                 // fails name inspection → refused outright
    ...(seed % 2 ? [rider(7, '828c')] : []),                             // odd seeds: over the 10-min table → deferred
  ];
  const w = world(ctx);
  const r = await runOwnerResultTick(rows, w.ports, { maxRiders: 3, rulesLines: RULES });

  const want = {
    refused: [{ pr: base + 5, reason: 'name-inspection' }],
    excluded: [{ pr: base + 4, reason: 'review-first' }],
    deferred: seed % 2 ? [{ pr: base + 7, reason: 'tick-budget' }] : [],
    collected: [base + 3],
    landed: [base + 1, base + 2],
    // one gate per 828a bundle type — 828a and 828b never share a batch; review-first and refused names never gate
    gates: [[base + 1], [base + 2]],
  };
  const got = { ...asRow(r), gates: w.gates };
  ctx.recorder.event('landline:hand-lane', { seed, engine: ctx.engine, ...got });
  // No hand ingest: the tick is the only path — exactly two gate calls (one per bundle type) and one collect call;
  // a hand step outside the train would land rows without a gate call or collect twice.
  const mainOk = same(got, want) && w.gates.length === 2 && w.collected.length === 1;
  if (!mainOk) return fail('hand-lane', JSON.stringify({ got, want }));

  const emptyWant = { refused: rows.map(x => ({ pr: x.pr, reason: 'name-inspection' })), excluded: [], deferred: [], collected: [], landed: [] };
  const emptyGot = asRow(await runOwnerResultTick(rows, world(ctx).ports, { maxRiders: 3, rulesLines: [] }));
  if (!same(emptyGot, emptyWant)) return fail('empty-rules-fail-closed', JSON.stringify({ got: emptyGot, want: emptyWant }));

  const selWant = { refused: [], excluded: rows.map(x => ({ pr: x.pr, reason: 'review-first' })), deferred: [], collected: [], landed: [] };
  const selGot = asRow(await runOwnerResultTick(rows, world(ctx).ports, { maxRiders: 3, rulesLines: [...RULES, 'review-first: yes'] }));
  if (!same(selGot, selWant)) return fail('selector-fail-closed', JSON.stringify({ got: selGot, want: selWant }));
  return { ok: true };
}
