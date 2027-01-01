// Lifecycle setsid/double-fork/sync-busy/reaper/Windows/inherited-fd: N/A; no process ownership.
// 대표 12-22 11:15 «손이 하는 일을 자동으로»: the hand line and the train both landed. SYSTEM-FIRST: any share above 0 lands every
// eligible PR; 0 still records verdicts and lands nothing. A PR number no longer decides.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { headVerdict } from '../../../kit/gate-desk/cheap-check.js';
import { fileDeskStore } from '../../../kit/gate-desk/index.js';
import { runLandTrain, type TrainPorts } from '../../../land-graph/train/body.js';
import { individualLane } from '../../../land-graph/train/individual.js';
import { parseLandTrainPolicy, type Car, type LandTrainPolicy } from '../../../land-graph/train/plan.js';
import { serveQueue, type QueueLine } from '../../../land-graph/train/queue.js';
import type { SimWorldScenario } from '../types.js';

const shipped = parseLandTrainPolicy(readFileSync(new URL('../../../../graphs/policies/land-train.yaml', import.meta.url), 'utf8'));
const MAIN = 'a'.repeat(40);

/** The real queue, the real train graph and the real individual lane over two PRs: #205 (ends in 05) and #250 (ends in 50). */
async function world(root: string, useIndividual: boolean, row?: 'red' | 'none') {
  let share = 0, tick = 0;
  const step = shipped.intake.holdBackoffSec * 100; // ten ticks = one hold backoff
  const policy = (): LandTrainPolicy => ({ ...shipped, systemSharePct: share });
  const card = (pr: number, n: number): Car => {
    const head = String(n).padEnd(40, 'b'), receipt = join(root, `${pr}-${head.slice(0, 12)}-sim`);
    mkdirSync(receipt, { recursive: true });
    writeFileSync(join(receipt, 'receipt.json'), JSON.stringify({ pr, head, status: 'GATES_PASS_REVIEW_REQUIRED' }));
    return { pr, head, receipt, files: [`src/part-${pr}.ts`], changedLines: 1, priorRefusals: 0 };
  };
  const cards = new Map([[205, card(205, 1)], [250, card(250, 1)]]);
  let lines: QueueLine[] = [...cards.keys()].map(pr => ({ pr, note: '' }));
  const rows: Record<string, unknown>[] = [], landed: number[] = []; let checks = 0;
  const now = () => Date.UTC(2026, 11, 22) + tick * step;
  const ports: TrainPorts = {
    now, ledger: e => { rows.push(e); }, systemSharePct: () => share,
    history: () => useIndividual ? [{ event: 'individual.open', at: new Date(now()).toISOString() }] : [],
    main: async () => MAIN,
    build: async (_m, cars) => ({ merged: [...cars], conflicts: [], commit: 'c'.repeat(40) }),
    check: async () => { throw Error('Expected the fast lane'); },
    fast: { cut: () => false, post: async () => undefined, check: async (_c, _m, cars) => { checks += cars.length; return { verdict: 'green', detail: 'green' }; } },
    verifyReceipt: async c => ({ reviewRequired: false, head: c.head, receipt: c.receipt }),
    async land(c) { landed.push(c.pr); return { landed: true, detail: 'merged' }; },
  };
  if (row) {
    // Every measurement above says green. Only the desk row disagrees, as it did for #49852.
    const store = fileDeskStore(join(root, 'desk')), at = new Date(now()).toISOString();
    const write = (pr: number, head: string, rc: number, main: string, endedAt: string) => {
      const key = `cheap-check-${pr}-${main[0]}`, receiptPath = join(root, key + '.json');
      const params = { pr: String(pr), head, main };
      writeFileSync(receiptPath, JSON.stringify({ ...params, key, attempt: 1, rc, verdict: rc ? 'RED' : 'GREEN', failures: rc ? ['focused'] : [] }));
      store.write({ schema: 1, key, kind: 'cheap-check', by: 'land-train', params, status: 'done', attempt: 1, submittedAt: at, queuedAt: at, updatedAt: at, endedAt, result: { rc, receiptPath } });
    };
    write(250, 'd'.repeat(40), 0, 'e'.repeat(40), at); // a GREEN of another head proves nothing
    for (const c of cards.values()) if (row === 'red') {
      write(c.pr, c.head, 0, 'f'.repeat(40), new Date(now() - 1).toISOString()); // an older GREEN of the same head
      write(c.pr, c.head, 1, MAIN, at);
    }
    ports.headVerdict = c => headVerdict(store, c.pr, c.head);
    share = 100;
  }
  const serve = async (ticks: number) => {
    const end = tick + ticks;
    await serveQueue({
      now, ledger: ports.ledger, workers: () => 1, currentPolicy: policy,
      ...(useIndividual ? { individual: individualLane(ports, root) } : {}),
      runTrain: (cars, hooks) => runLandTrain(cars, ports, policy(), { ...hooks, root: join(root, 'graph') }),
      queue: { read: () => lines, take: prs => { lines = lines.filter(l => !prs.includes(l.pr)); }, requeue: back => { lines.push(...back); } },
      resolve: async prs => ({ cars: prs.map(pr => cards.get(pr)!), skipped: [] }),
      wait: () => new Promise<void>(r => setImmediate(r)),
      stop() {
        if (tick === 30 && !row) share = 10; // the switch moves while both PRs wait
        if (tick === 40) cards.set(250, card(250, 2));
        return ++tick > end;
      },
    }, policy());
  };
  const shadow = () => rows.filter(r => r.event === 'train.shadow-verdict').map(r => r.pr);
  return { serve, landed, shadow, checks: () => checks, rows };
}

const refused = (['red', 'none'] as const).flatMap(row => [false, true].map((individual): SimWorldScenario => ({
  id: `LAND-VERDICT-ROW-${row}-${individual ? 'individual' : 'train'}`.toUpperCase(),
  title: `A passing check never lands a head whose desk row is ${row}`,
  async run(ctx) {
    const w = await world(ctx.universeRoot, individual, row);
    await w.serve(20);
    ctx.recorder.event('land.verdict-row', { landed: w.landed, row });
    assert.deepEqual(w.landed, []);
    assert.deepEqual(w.shadow(), [], 'an unproven head is not recorded as a green verdict either');
    assert.deepEqual([...new Set(w.rows.filter(r => r.event === 'train.verdict-refused').map(r => `${r.pr} ${r.verdict}`))].sort(), [`205 ${row}`, `250 ${row}`]);
    return { ok: true };
  },
})));

export const simWorldScenarios: readonly SimWorldScenario[] = [...refused, ...[false, true].map((individual): SimWorldScenario => ({
  id: individual ? 'LAND-SYSTEM-SHARE-INDIVIDUAL' : 'LAND-SYSTEM-SHARE',
  title: `${individual ? 'Individual lane' : 'Train'}: share 0 records verdicts, any share above 0 lands every eligible PR`,
  async run(ctx) {
    const w = await world(ctx.universeRoot, individual);
    await w.serve(60);
    ctx.recorder.event('land.share', { landed: w.landed, shadow: w.shadow(), checks: w.checks() });
    assert.equal(w.rows.some(r => r.event === 'individual.check'), individual, 'the named lane did the work');
    assert.deepEqual([...w.landed].sort(), [205, 250], 'a share above 0 lands both numbers, 05 and 50 alike');
    // Share 0: one verdict per PR (three hold backoffs add none). The raised share then lands both, so no later shadow row.
    assert.deepEqual(w.shadow().sort(), [205, 250], 'one verdict per head while the share is off');
    assert.equal(w.checks(), 4, 'a judged head is not measured again: 2 at share 0 · one check each for the two landings');
    return { ok: true };
  },
}))];
