// LAND-TRAIN-BATCH-RESTORE (대표 12-06 11:1x «언제부터 묶음 착지 · 연합 엘란 착지 가능?») — the 12-06 01:43–02:14Z replay: every train
// rode one car. Scenes (synthetic ledgers · the shipped YAML · expectations are independent literals):
//   OLD-UNMEASURED  90 % unmeasured checks measured by the old code ⊕ green checks after the install → the supervisor reads only the
//                   new checks → no «fewer cars» knob · the knob comes back the run the signal clears (per-run copy of the base policy)
//   BATCH-8         8 disjoint GREEN PRs of 150 changed lines → one train of 8 (shipped risk) · the old 0.01/100-line penalty → 7 ·
//                   two 900-line PRs ride together (was .89 × .89 = .79 < .8 → one car)
//   STACK-4         a 5-PR stack whose base lands → the 4 children release and land in order with a shared checked receipt;
//                   a revoked admission after the check sends the whole bundle back without a land attempt
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { adaptPolicy, ledgerSignals, parseTrainSituations, signalSince } from './adapt.js';
import { carRisk, composeTrain, parseLandTrainPolicy, type Car } from './plan.js';
import { fileQueueStore, pickTrain, type QueueLine, type QueueStore, type ServeDeps } from './queue.js';
import { formatStacks, parseStacks, releaseStacks, type StackPair } from './stacks.js';
import { runLandTrain, trainHandlers, type LandReceipt, type TrainPorts } from './body.js';
import { createGreenIntake } from './green-intake.js';
import { writePregateReceipt } from '../../kit/receipt/index.js';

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

test('GOAL-LAND-REPAIR-45955-PROOF: the repaired head joins the batch only with its own GREEN receipt', async () => {
  const root = mkdtempSync(join(tmpdir(), 'batch-receipt-'));
  try {
    const dir = join(root, 'GREEN');
    const queue = fileQueueStore(join(root, 'train.queue'));
    const repairedHead = 'a'.repeat(40);
    const companionHead = 'b'.repeat(40);
    const prs = new Map([
      [45955, { head: repairedHead, state: 'OPEN', draft: false, roundCap: false }],
      [45956, { head: companionHead, state: 'OPEN', draft: false, roundCap: false }],
    ]);
    const intake = createGreenIntake({
      dir, queue, ledger: () => {}, ledgerFile: join(root, 'train.jsonl'),
      now: () => T0, facts: async () => prs, readCurrent: pr => prs.get(pr),
    }, { cap: 2, windowMs: MIN, tickMs: 1_000 });
    const receipt = (pr: number, head: string) => {
      const path = join(dir, `${pr}-${head.slice(0, 12)}-fixture`);
      writePregateReceipt(path, { pr, head, status: 'LIGHT_PASS_NOT_FULL_GATE' });
      utimesSync(join(path, 'receipt.json'), T0 / 1000, T0 / 1000);
    };
    receipt(45955, 'c'.repeat(40));
    await intake.sweep();
    expect(queue.read()).toEqual([]);

    receipt(45955, repairedHead);
    receipt(45956, companionHead);
    await intake.sweep();
    expect(queue.snapshot().trim().split('\n').sort()).toEqual([
      '45955|p1 green-intake head=aaaaaaaaaaaa receipt=45955-aaaaaaaaaaaa-fixture green=2026-12-06T01:43Z',
      '45956|p1 green-intake head=bbbbbbbbbbbb receipt=45956-bbbbbbbbbbbb-fixture green=2026-12-06T01:43Z',
    ]);
    const taken: number[] = [];
    const train = await pickTrain({
      queue: { ...queue, take: numbers => { taken.push(...numbers); } },
      ledger: () => {}, now: () => T0, wait: async () => {},
      runTrain: async () => { throw new Error('unexpected train launch'); },
      resolve: async numbers => ({
        cars: numbers.map(pr => ({ ...car(pr, 150), head: prs.get(pr)!.head })),
        skipped: [],
      }),
    }, POLICY, new Set(), new Set());
    expect(train.map(({ pr, head }) => [pr, head] as const).sort(([a], [b]) => a - b)).toEqual([
      [45955, 'a'.repeat(40)], [45956, 'b'.repeat(40)],
    ]);
    expect(taken.sort((a, b) => a - b)).toEqual([45955, 45956]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

describe('STACK-DEFER — a chain child released with its unlanded parent but not GREEN yet keeps the dependency', () => {
  test('a child waits for GREEN, then keeps its unlanded parent dependency at intake', async () => {
    let pairs: StackPair[] = [{ base: 42889, child: 42896, note: '', needsMerge: false }, { base: 42896, child: 42898, note: 'chain', needsMerge: false }];
    let lines: QueueLine[] = [];
    const queue: QueueStore = { read: () => lines, take: (prs) => { lines = lines.filter((l) => !prs.includes(l.pr)); }, requeue: (ls) => { lines = [...ls, ...lines]; } };
    let green42898 = false;
    const deps = { read: () => pairs, write: (_b: readonly StackPair[], after: readonly StackPair[]) => { pairs = parseStacks(formatStacks(after)); },
      baseLanded: (pr: number) => pr === 42889, retarget: () => true, needsMerge: () => {}, green: (c: number) => (c === 42898 ? green42898 : true), queue, ledger: () => {} };
    expect(releaseStacks(deps).released).toEqual([42896]);
    expect(lines.map((l) => l.pr)).toEqual([42896]);
    expect(pairs).toEqual([{ base: 42896, child: 42898, note: 'chain', needsMerge: true, withParent: true }]);
    queue.take([42896]); // The parent boarded another lane and has yet to land.
    green42898 = true;
    expect(releaseStacks(deps).released).toEqual([42898]);
    expect(lines.find((l) => l.pr === 42898)!.note.startsWith('stack-parent:#42896')).toBe(true);
    const intake: ServeDeps = {
      queue, ledger: () => {}, landed: deps.baseLanded, now: () => T0,
      resolve: async (prs) => ({ cars: prs.map((pr) => car(pr, 400)), skipped: [] }),
      wait: async () => {}, runTrain: async () => { throw new Error('unexpected train launch'); },
    };
    expect(await pickTrain(intake, POLICY, new Set(), new Set([42896]))).toEqual([]);
    expect(await pickTrain(intake, POLICY, new Set(), new Set())).toEqual([]);
    expect(lines.map((l) => l.pr)).toEqual([42898]);
  });
});

describe('STACK-4 — a 5-PR chain whose root lands: the other 4 ride ONE train', () => {
  test.each([
    { name: 'lands in order on the shared receipt', revokeAdmission: false },
    { name: 'lands only what does not stand on the PR whose admission was revoked', revokeAdmission: true },
  ])('a released chain $name', async ({ revokeAdmission }) => {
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
    const deps: ServeDeps = {
      queue, resolve: async (prs) => ({ cars: prs.map((pr) => car(pr, 400, own[pr] ? chainFiles(pr) : [`src/other/${pr}.ts`])), skipped: [] }),
      ledger: () => {}, now: () => T0, wait: async () => {},
      runTrain: async () => { throw new Error('unexpected train launch'); },
    };
    const train = await pickTrain(deps, POLICY, new Set(), new Set());
    expect(train.map((c) => c.pr)).toEqual([42896, 42898, 42899, 42900, 43001]);
    expect(lines).toEqual([]);

    const checked: { main: string; commit: string; prs: number[] }[] = [];
    const attempts: { pr: number; receipt: LandReceipt; checksBeforeLand: number }[] = [];
    const main = car(42889, 0).head;
    const commit = 'a'.repeat(40);
    const mergeSha = 'b'.repeat(40);
    const ports: TrainPorts = {
      now: () => T0,
      ledger: (event) => { ledger.push(event); },
      main: async () => main,
      build: async (_main, cars) => ({ commit, merged: [...cars], conflicts: [] }),
      check: async (commit, main, cars) => {
        checked.push({ main, commit, prs: cars.map((c) => c.pr) });
        return { verdict: 'green', detail: 'sim green', signature: '' };
      },
      verifyReceipt: async (c) => revokeAdmission && checked.length > 0 && c.pr === 42898
        ? { why: 'no GREEN receipt for current head', reboard: { to: 'c'.repeat(40) } }
        : { reviewRequired: false, head: c.head, receipt: c.receipt },
      land: async (c, receipt) => {
        attempts.push({ pr: c.pr, receipt, checksBeforeLand: checked.length });
        return { landed: true, detail: 'sim landed', mergeSha };
      },
    };
    const root = mkdtempSync(join(tmpdir(), 'batch-restore-'));
    try {
      const res = await runLandTrain(train, ports, POLICY, { root });
      const expectedOrder = [42896, 42898, 42899, 42900, 43001];
      expect(res.status).toBe('done');
      expect(res.refused).toEqual([]);
      expect(res.culprits).toEqual([]);
      if (revokeAdmission) {
        const survivors = [42896, 43001];
        const survivorReceipt: LandReceipt = { main, commit, checks: 'ratchet+tsc+isolation', prs: Object.fromEntries(survivors.map((pr) => [pr, car(pr, 400).head])) };
        expect(checked).toEqual([{ main, commit, prs: expectedOrder }, { main, commit, prs: survivors }]);
        expect(attempts).toEqual(survivors.map((pr) => ({ pr, receipt: survivorReceipt, checksBeforeLand: 2 })));
        expect(res.landed.map(({ pr, head, mergeSha }) => ({ pr, head, mergeSha }))).toEqual(survivors.map((pr) => ({ pr, head: survivorReceipt.prs[pr], mergeSha })));
        expect(res.sentBack).toEqual([{ pr: 42898, why: 'reboard-wait: no GREEN receipt for current head' },
          { pr: 42899, why: 'stack parent #42898 left the bundle' }, { pr: 42900, why: 'stack parent #42899 left the bundle' }]);
      } else {
        expect(checked).toEqual([{ main, commit, prs: expectedOrder }]);
        const receipt: LandReceipt = { main, commit, checks: 'ratchet+tsc+isolation', prs: Object.fromEntries(expectedOrder.map((pr) => [pr, car(pr, 400).head])) };
        expect(attempts).toEqual(expectedOrder.map((pr) => ({ pr, receipt, checksBeforeLand: 1 })));
        expect(res.landed.map(({ pr, head, mergeSha }) => ({ pr, head, mergeSha }))).toEqual(expectedOrder.map((pr) => ({ pr, head: receipt.prs[pr], mergeSha })));
        expect(res.sentBack).toEqual([]);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }

    // a child whose parent does not ride waits (never boards on the parent-file exemption alone)
    const broken = composeTrain([car(43002, 400, ['src/h/a.ts']), car(42896, 400, chainFiles(42896)), { ...car(42898, 400, chainFiles(42898)), stackParent: 42896 }], POLICY);
    expect([broken.train.map((c) => c.pr), broken.deferred.map((d) => `${d.pr}:${d.reason}`)]).toEqual([[43002], ['42896:overlap', '42898:stack']]);
    // without the stack marks the chain is an overlap: one car
    const plain = composeTrain([42896, 42898, 42899, 42900].map((pr) => car(pr, 400, chainFiles(pr))), POLICY);
    expect(plain.train.map((c) => c.pr)).toEqual([42896]);
  });
});

// The parent is refused at the land step itself, after the bundle was measured GREEN. Its commits are inside every child.
test.each([
  ['refused', { landed: false, detail: 'land guard refused' }],
  ['held', { landed: false, held: true, detail: 'merge API timeout' }],
] as const)('STACK-PARENT-LAND-REFUSED: a parent that is %s at the land step keeps its children out · the others land', async (_name, answer) => {
  const tried: number[] = [];
  const ports: TrainPorts = {
    now: () => T0, ledger: () => {}, main: async () => 'd'.repeat(40),
    build: async (_m, cars) => ({ commit: 'a'.repeat(40), merged: [...cars], conflicts: [] }),
    check: async () => ({ verdict: 'green', detail: 'sim green', signature: '' }),
    land: async (c) => { tried.push(c.pr); return c.pr === 501 ? answer : { landed: true, detail: 'sim landed', mergeSha: 'b'.repeat(40) }; },
  };
  const a = 'src/h/a.ts', b = 'src/h/b.ts', c = 'src/h/c.ts';
  const cars = [car(501, 400, [a]), { ...car(502, 400, [a, b]), stackParent: 501 }, { ...car(503, 400, [a, b, c]), stackParent: 502 }, car(504, 400, ['src/other/x.ts'])];
  const root = mkdtempSync(join(tmpdir(), 'stack-refused-'));
  try {
    const res = await runLandTrain(cars, ports, POLICY, { root });
    expect(tried.sort()).toEqual([501, 504]);
    expect(res.landed.map(({ pr }) => pr)).toEqual([504]);
    expect(res.sentBack.filter(({ pr }) => pr > 501)).toEqual([
      { pr: 502, why: 'stack parent #501 did not land' }, { pr: 503, why: 'stack parent #502 did not land' }]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
