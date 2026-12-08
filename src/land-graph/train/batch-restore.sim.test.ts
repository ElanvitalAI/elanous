// LAND-TRAIN-BATCH-RESTORE (대표 12-06 11:1x «언제부터 묶음 착지 · 연합 엘란 착지 가능?») — the 12-06 01:43–02:14Z replay: every train
// rode one car. Scenes (synthetic ledgers · the shipped YAML · expectations are independent literals):
//   OLD-UNMEASURED  90 % unmeasured checks measured by the old code ⊕ green checks after the install → the supervisor reads only the
//                   new checks → no «fewer cars» knob · the knob comes back the run the signal clears (per-run copy of the base policy)
//   BATCH-8         8 disjoint GREEN PRs of 150 changed lines → one train of 8 (shipped risk) · the old 0.01/100-line penalty → 7 ·
//                   two 900-line PRs ride together (was .89 × .89 = .79 < .8 → one car)
//   STACK-4         a 5-PR stack whose base lands → the 4 children retarget, go back to the queue on their GREEN receipts, and ride ONE train
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { adaptPolicy, ledgerSignals, parseTrainSituations, signalSince } from './adapt.js';
import { carRisk, composeTrain, parseLandTrainPolicy, type Car } from './plan.js';
import { pickTrain, type QueueLine, type QueueStore, type ServeDeps } from './queue.js';
import { formatStacks, parseStacks, releaseStacks, type StackPair } from './stacks.js';
import { trainHandlers } from './body.js';

const ROOT = resolve(import.meta.dir, '../../..');
const SIT = parseTrainSituations(readFileSync(join(ROOT, 'graphs/land/train-situations.yaml'), 'utf8'));
const POLICY = parseLandTrainPolicy(readFileSync(join(ROOT, 'graphs/policies/land-train.yaml'), 'utf8'));
// 출처: #42921 — 12-06 01:43Z, the first single-car train of the replay
const T0 = Date.parse('2026-12-06T01:43:00Z');
// 출처: #42921 — 1분(ms) · 시뮬 시계 단위
const MIN = 60_000;
const car = (pr: number, lines: number, files = [`src/batch/f${pr}.ts`]): Car => ({ pr, head: pr.toString(16).padStart(40, '0'), files, changedLines: lines, priorRefusals: 0, receipt: `R/${pr}` });
const at = (ms: number) => new Date(ms).toISOString();

describe('OLD-UNMEASURED — signals read only what the running code revision measured', () => {
  // old copied code (rev old) measured 90 % unmeasured · the new code (rev new) measures green · an old process still running after the
  // install keeps writing rev old — inside the window, after the install time: still not evidence about the new code
  const old = Array.from({ length: 28 }, (_, i) => ({ at: at(T0 - 100 * MIN + i * MIN), event: 'train.check', verdict: 'unmeasured', rev: 'old' }));
  const oldAfterInstall = Array.from({ length: 6 }, (_, i) => ({ at: at(T0 - 8 * MIN + i * MIN), event: 'train.check', verdict: 'unmeasured', rev: 'old' }));
  const fresh = Array.from({ length: 4 }, (_, i) => ({ at: at(T0 - 20 * MIN + i * MIN), event: 'train.check', verdict: 'green', rev: 'new' }));

  test('without the revision filter the old defect drives the knob (the 12-06 picture) · with it nothing fires', () => {
    const before = adaptPolicy(POLICY, ledgerSignals([...old, ...fresh, ...oldAfterInstall], SIT.windowChecks, signalSince(SIT, T0)), SIT);
    expect(before.adjustments.map((a) => [a.situation, a.knob, a.to])).toEqual([['unmeasured-high', 'train.target_green', 0.85]]);
    const s = ledgerSignals([...old, ...fresh, ...oldAfterInstall], SIT.windowChecks, signalSince(SIT, T0), 'new');
    expect([s.checks, s.unmeasured]).toEqual([4, 0]);
    expect(adaptPolicy(POLICY, s, SIT).adjustments).toEqual([]);
  });

  test('a real unmeasured spike under the new revision still fires · the knob is per run (base policy untouched → restored next run)', () => {
    const now = Array.from({ length: 5 }, (_, i) => ({ at: at(T0 - 10 * MIN + i * MIN), event: 'train.check', verdict: 'unmeasured', rev: 'new' }));
    const a = adaptPolicy(POLICY, ledgerSignals([...old, ...now], SIT.windowChecks, signalSince(SIT, T0), 'new'), SIT);
    expect(a.adjustments.map((x) => x.situation)).toEqual(['unmeasured-high']);
    expect(POLICY.train.targetGreen).toBe(0.8);
    expect(a.policy.train.targetGreen).toBe(0.85);
  });

  test('untimed or unstamped events are out under the filters · the window always applies', () => {
    const untimed = Array.from({ length: 6 }, () => ({ event: 'train.check', verdict: 'unmeasured', rev: 'new' }));
    const unstamped = Array.from({ length: 6 }, (_, i) => ({ at: at(T0 - 5 * MIN + i * MIN), event: 'train.check', verdict: 'unmeasured' }));
    const s = ledgerSignals([...untimed, ...unstamped, ...fresh], SIT.windowChecks, signalSince(SIT, T0), 'new');
    expect([s.checks, s.unmeasured]).toEqual([4, 0]);
    expect(signalSince(SIT, T0)).toBe(T0 - 120 * MIN);
  });

  test('through the real adapt node: the running revision (port) decides · no revision known = the window alone', async () => {
    const ledger: Record<string, unknown>[] = [];
    const ports = { now: () => T0, ledger: (e: Record<string, unknown>) => { ledger.push(e); }, history: () => [...old, ...fresh, ...oldAfterInstall], situations: () => SIT, codeRevision: () => 'new' };
    await trainHandlers([], ports as never, POLICY, { adjustments: [] } as never)['land-train-adapt']!({} as never);
    expect(ledger.filter((e) => e.event === 'train.adapt')).toEqual([]);
    const ledger2: Record<string, unknown>[] = [];
    await trainHandlers([], { ...ports, codeRevision: undefined, ledger: (e: Record<string, unknown>) => { ledger2.push(e); } } as never, POLICY, { adjustments: [] } as never)['land-train-adapt']!({} as never);
    expect(ledger2.filter((e) => e.event === 'train.adapt').map((e) => e.situation)).toEqual(['unmeasured-high']);
    // the port exists but cannot read the revision → fail-closed: no knob · one line
    const ledger3: Record<string, unknown>[] = [];
    await trainHandlers([], { ...ports, codeRevision: () => null, ledger: (e: Record<string, unknown>) => { ledger3.push(e); } } as never, POLICY, { adjustments: [] } as never)['land-train-adapt']!({} as never);
    expect([ledger3.filter((e) => e.event === 'train.adapt').length, ledger3.filter((e) => e.event === 'train.adapt-revision-unknown').length]).toEqual([0, 1]);
  });
});

describe('BATCH-8 — the shipped risk lets GREEN PRs ride together', () => {
  test('8 disjoint 150-line PRs → one train of 8 · the old 0.01 penalty → 7', () => {
    const cars = Array.from({ length: 8 }, (_, i) => car(43000 + i, 150));
    expect(composeTrain(cars, POLICY).train.length).toBe(8);
    const old = { ...POLICY, risk: { ...POLICY.risk, per100ChangedLines: 0.01 } };
    expect(composeTrain(cars, old).train.length).toBe(7);
  });
  test('the 12-06 pair: two ~900-line PRs ride together (was one car)', () => {
    const pair = [car(42889, 900), car(42925, 900)];
    expect(carRisk(pair[0]!, POLICY)).toBe(0.953);
    expect(composeTrain(pair, POLICY).train.map((c) => c.pr)).toEqual([42889, 42925]);
    // the 12-06 counterfactual is the Π-only rule (no TRAIN-BATCH-COMPOSE floor)
    const old = { ...POLICY, train: { ...POLICY.train, minCars: undefined }, risk: { ...POLICY.risk, per100ChangedLines: 0.01 } };
    expect(composeTrain(pair, old).train.map((c) => c.pr)).toEqual([42889]);
  });
});

describe('STACK-DEFER — a chain child released with its unlanded parent but not GREEN yet keeps the dependency', () => {
  test('pass 1: retargeted, waits for GREEN ([with-parent] kept) · pass 2: GREEN → released WITH the parent mark (never as a free car)', () => {
    let pairs: StackPair[] = [{ base: 42889, child: 42896, note: '', needsMerge: false }, { base: 42896, child: 42898, note: 'chain', needsMerge: false }];
    let lines: QueueLine[] = [];
    const queue: QueueStore = { read: () => lines, take: (prs) => { lines = lines.filter((l) => !prs.includes(l.pr)); }, requeue: (ls) => { lines = [...ls, ...lines]; } };
    let green42898 = false;
    const deps = { read: () => pairs, write: (_b: readonly StackPair[], after: readonly StackPair[]) => { pairs = parseStacks(formatStacks(after)); },
      baseLanded: (pr: number) => pr === 42889, retarget: () => true, needsMerge: () => {}, green: (c: number) => (c === 42898 ? green42898 : true), queue, ledger: () => {} };
    expect(releaseStacks(deps).released).toEqual([42896]);
    expect(pairs).toEqual([{ base: 42896, child: 42898, note: 'chain', needsMerge: true, withParent: true }]);
    green42898 = true;
    expect(releaseStacks(deps).released).toEqual([42898]);
    expect(lines.find((l) => l.pr === 42898)!.note.startsWith('stack-parent:#42896')).toBe(true);
  });
});

describe('STACK-4 — a 5-PR chain whose root lands: the other 4 ride ONE train', () => {
  test('#42889 ← #42896 ← #42898 ← #42899 ← #42900: root lands → 4 released in chain order (one pass) → one pick of 4', async () => {
    // a real chain: each child's diff to main carries its ancestors' files too
    const own: Record<number, string[]> = { 42896: ['src/h/a.ts'], 42898: ['src/h/b.ts'], 42899: ['src/h/c.ts'], 42900: ['src/h/d.ts'] };
    const chainFiles = (pr: number): string[] => { const order = [42896, 42898, 42899, 42900]; return order.slice(0, order.indexOf(pr) + 1).flatMap((x) => own[x]!); };
    let pairs: StackPair[] = [[42899, 42900], [42889, 42896], [42898, 42899], [42896, 42898]].map(([base, child]) => ({ base: base!, child: child!, note: 'hetero chain', needsMerge: false }));
    let lines: QueueLine[] = [{ pr: 43001, note: 'other' }];
    const queue: QueueStore = {
      read: () => lines,
      take: (prs) => { lines = lines.filter((l) => !prs.includes(l.pr)); },
      requeue: (ls) => { lines = [...ls, ...lines]; },
    };
    const ledger: Record<string, unknown>[] = [];
    const r = releaseStacks({
      read: () => pairs, write: (_b, after) => { pairs = [...after]; },
      baseLanded: (pr) => pr === 42889, retarget: () => true, needsMerge: () => {}, green: () => true,
      queue, ledger: (e) => { ledger.push(e); },
    });
    expect(r.released).toEqual([42896, 42898, 42899, 42900]);
    expect(pairs).toEqual([]);
    expect(lines.map((l) => l.pr)).toEqual([42896, 42898, 42899, 42900, 43001]);
    expect(lines.map((l) => l.note.startsWith('stack-parent:#'))).toEqual([false, true, true, true, false]);
    const deps = { queue, resolve: async (prs: readonly number[]) => ({ cars: prs.map((pr) => car(pr, 400, own[pr] ? chainFiles(pr) : [`src/other/${pr}.ts`])), skipped: [] }), ledger: () => {} } as unknown as ServeDeps;
    const train = await pickTrain(deps, POLICY, new Set(), new Set());
    expect(train.map((c) => c.pr)).toEqual([42896, 42898, 42899, 42900, 43001]);
    // a child whose parent does not ride waits (never boards on the parent-file exemption alone)
    const broken = composeTrain([car(43002, 400, ['src/h/a.ts']), car(42896, 400, chainFiles(42896)), { ...car(42898, 400, chainFiles(42898)), stackParent: 42896 }], POLICY);
    expect([broken.train.map((c) => c.pr), broken.deferred.map((d) => `${d.pr}:${d.reason}`)]).toEqual([[43002], ['42896:overlap', '42898:stack']]);
    // without the stack marks the chain is an overlap: one car
    const plain = composeTrain([42896, 42898, 42899, 42900].map((pr) => car(pr, 400, chainFiles(pr))), POLICY);
    expect(plain.train.map((c) => c.pr)).toEqual([42896]);
  });
});
