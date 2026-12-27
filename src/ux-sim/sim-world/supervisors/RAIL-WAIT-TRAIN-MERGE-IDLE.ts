// RAIL-WAIT-TRAIN-MERGE-IDLE (12-15 01:03 #45363 merge rc=1 · parent #46600) — the rail swaps the install only after a train's merge
// step is over, two merges never run at once, and a merge cut off by its bound goes back to the head of the queue on the same receipt.
// Five acts, all on the real serveQueue ⊕ runLandTrain ⊕ withTrainMergeLock ⊕ readCompositionHold ⊕ live.ts landHeld over ctx.universeRoot:
//   1 upgrade during merge — an upgrade is seen while car 1's merge holds the lock: release waits, the serve does NOT restart,
//     car 2 (a parallel train) never enters its merge while car 1 holds it (max concurrent merges = 1) · after the merge → restart.
//   1b the 12-15 failure shape — a merge cut by the swap exits rc=1: live's own `landHeld(out, 1)` says «not transport» → runLandTrain
//     REFUSES the car (refused 1 · sentBack 0). The rule above exists so that never happens; the lock-bound cut (rc=124 / deadline)
//     is the HELD shape (sentBack 1). ⚠ this arm classifies the rc through the live predicate; it does not kill a real merge process.
//   2 bound exceeded — a GREEN car waits for a lock held past its bound: not landed · sent back ·
//     queue head · the real receipt token SURVIVES the requeue note and the retry resolves that same token · the retry takes the lock.
//   3 OP composition hold — serve A: hold stops NEW trains only (car 5 stays queued · in-flight car 4 lands · upgrade release+restart
//     still happen under the hold). Serve B (a second serve, hold still on): car 5 not boarded · hold file REMOVED → `composition-resume`
//     row · car 5 boards and lands · queue empty.
//   4 separate door — the composition hold never reads or writes traffic.json (`traffic-hold.sh`'s file): bytes identical after all acts.
import { simCli } from '../../in-process-cli.js';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runLandTrain, emptyTrainResult, type TrainPorts } from '../../../land-graph/train/body.js';
import { readCompositionHold } from '../../../land-graph/train/composition-hold.js';
import { landHeld } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import { parseQueue, serveQueue, type QueueLine } from '../../../land-graph/train/queue.js';
import { withTrainMergeLock } from '../../../land-graph/train/upgrade-handoff.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext, type SimWorldScenarioOutcome } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const head = 'a'.repeat(40);
const car = (pr: number): Car => ({ pr, head, files: [`src/${pr}.ts`], changedLines: 1, priorRefusals: 0, receipt: 'green' } as Car);
const until = async (ok: () => boolean, ms = 3000) => { for (let i = 0; i < ms / 5 && !ok(); i++) await Bun.sleep(5); };

async function awaitSettled<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      p,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label}: timed out after ${ms}ms`)), ms);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function policy() {
  const p = parseLandTrainPolicy(readFileSync(join(REPO, 'graphs/policies/land-train.yaml'), 'utf8'));
  p.intake = { ...p.intake, workers: 2, idleSec: 0.01, holdBackoffSec: 0.05 };
  return { ...p, train: { ...p.train, maxCars: 1, minCars: 1 } };
}

function world(initial: string, runTrain: (c: readonly Car[]) => ReturnType<Parameters<typeof serveQueue>[0]['runTrain']>) {
  let lines: QueueLine[] = parseQueue(initial);
  const rows: Record<string, unknown>[] = [];
  const base = {
    ledger: (r: Record<string, unknown>) => rows.push(r),
    wait: (ms: number) => Bun.sleep(ms),
    queue: { read: () => lines, take: (prs: readonly number[]) => { lines = lines.filter((q) => !prs.includes(q.pr)); }, requeue: (items: readonly QueueLine[]) => { lines = [...items, ...lines]; } },
    resolve: async (prs: readonly number[]) => ({ cars: prs.map(car), skipped: [] }),
    runTrain,
  };
  return { base, rows, lines: () => lines };
}

const landed = (pr: number) => ({ ...emptyTrainResult(), status: 'done' as const, landed: [{ pr, head, train: 1 }], culprits: [], refused: [], sentBack: [] });

async function actUpgradeDuringMerge(lock: string): Promise<unknown> {
  let inMerge = 0; let maxMerge = 0; let release1!: () => void; const gate = new Promise<void>((r) => { release1 = r; });
  const order: string[] = [];
  const w = world('1|p1\n2|p1\n', async (cars) => {
    const pr = cars[0]!.pr;
    const r = await withTrainMergeLock(lock, async () => {
      inMerge++; maxMerge = Math.max(maxMerge, inMerge); order.push(`merge-start ${pr}`);
      if (pr === 1) await gate;
      order.push(`merge-end ${pr}`); inMerge--;
    }, { retryMs: 5, timeoutMs: 5000 });
    return r.ok ? landed(pr) : { ...emptyTrainResult(), status: 'done' as const, sentBack: [{ pr, why: `land held (transport): merge lock: ${r.reason}` }] };
  });
  let asked = false; let offered = false; let restarted = false;
  const served = serveQueue({
    ...w.base,
    handoff: { reserve: () => ({ files: [], prs: [] }), release: async () => { offered = true; return true; }, update: () => {}, intake: () => {}, composed: () => {}, wake: new Promise<void>(() => {}) },
    upgrade: { pending: () => (asked ? { from: 'old', to: 'new' } : null), restart: () => { restarted = true; } },
  }, policy());
  await until(() => w.rows.filter((r) => r.event === 'train.take').length === 2);
  await until(() => order.includes('merge-start 1'));
  asked = true;
  await Bun.sleep(60); // car 1 still merges: the serve must not restart · car 2 waits on the lock
  const mid = { offered, restarted, order: [...order] };
  release1();
  await awaitSettled(served, 5000, 'actUpgradeDuringMerge served');
  return { mid, restartedAfter: restarted, order, maxMerge };
}

// 1b — the 12-15 shape through runLandTrain: the land port's result comes from live's own landHeld(out, rc)
async function actRcClassification(): Promise<{ cutRc1: { refused: number; sentBack: number }; lockDeadline: { refused: number; sentBack: number } }> {
  const pol = parseLandTrainPolicy(readFileSync(join(REPO, 'graphs/policies/land-train.yaml'), 'utf8'));
  const run = async (rc: number, out: string) => {
    const ports: TrainPorts = {
      now: () => 0, async main() { return 'm0'; },
      async build(main, cars) { return { commit: `${main}+h`, merged: [...cars], conflicts: [] }; },
      async check() { return { verdict: 'green', detail: 'green' }; },
      async land() { return { landed: false, held: landHeld(out, rc), detail: `rc=${rc} ${out}` }; },
      ledger: () => {}, predictor: () => ({ cars: {}, paths: {} }),
    };
    const dir = join(tmpdirFor(), `rc-${rc}`); mkdirSync(dir, { recursive: true });
    const r = await runLandTrain([car(7)], ports, pol, { root: dir });
    return { refused: r.refused.length, sentBack: r.sentBack.length };
  };
  return { cutRc1: await run(1, 'STOP merge interrupted'), lockDeadline: await run(124, 'merge lock: deadline') };
}
let universe = '';
const tmpdirFor = () => universe;

async function actBoundExceeded(root: string) {
  const { exerciseSameHeadRetry } = await import('../../../land-graph/train/same-head-retry.fixture.js');
  mkdirSync(root, { recursive: true });
  const { head, dir, attempts, requeues, resolved, lines } = await exerciseSameHeadRetry(root);
  const first = requeues[0]?.[0];
  return {
    afterCutHead: first?.pr,
    deadlineNote: attempts[0]?.detail.includes('merge lock: deadline') && first?.note.includes('merge lock: deadline'),
    tokenInQueueNote: first?.note.includes(`receipt=1-${head.slice(0, 12)}-fixture`),
    tokenAtBothBoardings: resolved.length >= 2 && resolved.every(r => r === dir)
      && attempts.length === 2 && attempts.every(a => a.receipt === dir && a.head === head),
    notLanded: attempts[0]?.held && !attempts[0].landed,
    retryUnderLock: attempts[1]?.landed && lines.length === 0,
  };
}

async function actCompositionHold(holdFile: string, hold: (action: string) => Promise<void>): Promise<unknown> {
  let openLand!: () => void; const landGate = new Promise<void>((r) => { openLand = r; });
  const landedPrs: number[] = [];
  const w = world('4|p1\n', async (cars) => { const pr = cars[0]!.pr; if (pr === 4) await landGate; landedPrs.push(pr); return landed(pr); });
  let asked = false; let offered = false; let restarted = false;
  let draining = false;
  const handoff = { reserve: () => ({ files: [], prs: [] }), release: async () => { offered = true; return true; }, update: () => { draining = true; }, intake: () => {}, composed: () => {}, wake: new Promise<void>(() => {}) };
  const serveA = serveQueue({
    ...w.base, compositionHold: () => readCompositionHold(holdFile), handoff,
    upgrade: { pending: () => (asked ? { from: 'old', to: 'new' } : null), restart: () => { restarted = true; } },
  }, policy());
  await until(() => w.rows.some((r) => r.event === 'train.take'));          // car 4 boards (no hold file yet)
  await hold('set');
  w.base.queue.requeue(parseQueue('5|p1\n'));
  await until(() => w.rows.some((r) => r.event === 'train.composition-hold'));
  await Bun.sleep(80);
  const takesA = w.rows.filter((r) => r.event === 'train.take').map((r) => r.prs);
  asked = true;
  await until(() => draining || offered);
  const restartedBeforeLand = restarted;
  openLand();
  await serveA;
  const releasedUnderHold = offered;
  const afterA = { landed: [...landedPrs], queued: w.lines().map((q) => q.pr), restartedAfter: restarted };
  // serve B: the successor, hold still on → no boarding · then the hold file is removed → resume ⊕ car 5 boards and lands
  const rowsBefore = w.rows.length;
  const serveB = serveQueue({ ...w.base, compositionHold: () => readCompositionHold(holdFile), stop: () => landedPrs.includes(5) }, policy());
  await until(() => w.rows.slice(rowsBefore).some((r) => r.event === 'train.composition-hold'));
  await Bun.sleep(80);
  const heldB = { takes: w.rows.slice(rowsBefore).filter((r) => r.event === 'train.take').length, queued: w.lines().map((q) => q.pr), landed5: landedPrs.includes(5) };
  await hold('rm');
  await awaitSettled(serveB, 3000, 'actCompositionHold serveB');
  const rowsB = w.rows.slice(rowsBefore);
  return {
    takesA, releasedUnderHold, restartedBeforeLand, afterA, heldB,
    resumed: rowsB.some((r) => r.event === 'train.composition-resume'),
    takesB: rowsB.filter((r) => r.event === 'train.take').map((r) => r.prs),
    landedOrder: landedPrs, finalQueue: w.lines().map((q) => q.pr),
    holdRowsA: w.rows.slice(0, rowsBefore).filter((r) => r.event === 'train.composition-hold').length,
  };
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = join(ctx.universeRoot, `rail-wait-${ctx.engine}-${ctx.seed}`);
  mkdirSync(root, { recursive: true });
  universe = root;
  const traffic = join(root, 'traffic.json');
  const trafficBytes = JSON.stringify({ global: 'green', hold: ['X-1'], versions: ['0.4.18'] });
  writeFileSync(traffic, trafficBytes);
  const act1 = await actUpgradeDuringMerge(join(root, 'merge1.lock')) as { mid: { offered: boolean; restarted: boolean; order: string[] }; restartedAfter: boolean; maxMerge: number };
  const act1b = await actRcClassification();
  const act2 = await actBoundExceeded(join(root, 'retry')) as Record<string, unknown>;
  const queue = join(root, 'queue');
  const trafficChecks: boolean[] = [];
  const hold = async (action: string) => {
    const args = action === 'set' ? ['--reason', 'inspect rail', '--minutes', '30'] : [];
    const result = await simCli(['--config-dir', root, 'land', 'train', 'hold', action, ...args, '--json'], {
      mode: 'spawn', stateRoot: root, allowPaths: [['land', 'train', 'hold']],
      env: { LAND_TRAIN_QUEUE: queue, TRAFFIC_JSON: traffic, ELANOUS_TRAFFIC_SIGNAL: traffic },
    });
    if (result.exitCode !== 0) throw new Error(result.stderr);
    trafficChecks.push(readFileSync(traffic, 'utf8') === trafficBytes);
  };
  const act3 = await actCompositionHold(queue + '.composition-hold.json', hold) as Awaited<ReturnType<typeof actCompositionHold>> & Record<string, any>;
  const got = {
    a1: { released: act1.mid.offered, restartedDuringMerge: act1.mid.restarted, car2EnteredMergeDuringCar1: act1.mid.order.includes('merge-start 2'), maxMerge: act1.maxMerge, restartedAfter: act1.restartedAfter },
    a1b: act1b,
    a2: act2,
    a3: act3,
    a4: { trafficUntouched: trafficChecks.length === 2 && trafficChecks.every(Boolean) },
  };
  const want = {
    a1: { released: false, restartedDuringMerge: false, car2EnteredMergeDuringCar1: false, maxMerge: 1, restartedAfter: true },
    a1b: { cutRc1: { refused: 1, sentBack: 0 }, lockDeadline: { refused: 0, sentBack: 1 } },
    a2: { afterCutHead: 1, deadlineNote: true, tokenInQueueNote: true, tokenAtBothBoardings: true, notLanded: true, retryUnderLock: true },
    a3: {
      takesA: [[4]], releasedUnderHold: true, restartedBeforeLand: false, afterA: { landed: [4], queued: [5], restartedAfter: true },
      heldB: { takes: 0, queued: [5], landed5: false }, resumed: true, takesB: [[5]], landedOrder: [4, 5], finalQueue: [], holdRowsA: 1,
    },
    a4: { trafficUntouched: true },
  };
  const mismatch = (Object.keys(want) as Array<keyof typeof want>).find((key) => JSON.stringify(got[key]) !== JSON.stringify(want[key]));
  return mismatch === undefined ? { ok: true } : simWorldFailure(
    `${mismatch} outcome is wrong: expected ${JSON.stringify(want[mismatch])}, observed ${JSON.stringify(got[mismatch])}.\nwant ${JSON.stringify(want)}\n got ${JSON.stringify(got)}`,
  );
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RAIL-WAIT-TRAIN-MERGE-IDLE',
  title: 'Upgrade waits for the merge step · one merge at a time · bound-cut merge requeues at head on the same receipt · composition hold stops only new trains',
  run,
}, {
  id: 'GOAL-LAND-REPAIR-48850-PROOF',
  title: 'The train holds #48850 until GREEN and retries the same head after merge lock contention',
  async run(ctx) {
    const { exerciseSameHeadRetry } = await import('../../../land-graph/train/same-head-retry.fixture.js');
    const root = mkdtempSync(join(ctx.universeRoot, 'retry-'));
    const { before, after, head, dir, attempts, requeues, lines } = await exerciseSameHeadRetry(root, 48850);
    assert.equal(before.cars.length, 0);
    assert.match(before.skipped[0]!.why, /no same-head GREEN receipt/);
    assert.deepEqual(after.cars.map(c => c.pr), [48850]);
    assert.deepEqual(attempts.map(a => [a.head, a.receipt, a.held, a.landed]), [
      [head, dir, true, false],
      [head, dir, false, true],
    ]);
    assert.equal(requeues[0]?.[0]?.pr, 48850);
    assert.match(requeues[0]![0]!.note, /receipt=48850-[a-f0-9]{12}-fixture/);
    assert.deepEqual(lines, []);
    return { ok: true };
  },
}];
