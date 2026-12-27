import { strict as assert } from 'node:assert';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emptyTrainResult } from '../../../land-graph/train/body.js';
import { boardingVerdicts } from '../../../land-graph/train/boarding-verdict.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import { fileQueueStore, pickTrain, type ServeDeps } from '../../../land-graph/train/queue.js';
import { queueDropFile } from '../../../land-graph/train/queue-drop.js';
import type { SimWorldScenario } from '../types.js';

function makeCar(pr: number, head: string): Car {
  return { pr, head, files: [`src/${pr}.ts`], changedLines: 1, priorRefusals: 0, receipt: 'green', reviewCleared: true };
}

function makeQueue(file: string) {
  const queue = fileQueueStore(file);
  // Single writer in this universe; avoid external flock binary on macOS for take/requeue.
  // Keep fileQueueStore's real transact / rawLines / settle untouched.
  queue.take = prs => writeFileSync(file, queue.read().filter(q => !prs.includes(q.pr))
    .map(q => `${q.pr}|${q.note}\n`).join(''));
  queue.requeue = lines => {
    const existing = new Set(queue.read().map(q => q.pr));
    const add = lines.filter(l => !existing.has(l.pr)).map(l => `${l.pr}|${l.note}\n`).join('');
    if (add) appendFileSync(file, add);
  };
  return queue;
}

export async function proveConcurrentPushRefusalSettlement(root: string) {
  mkdirSync(root, { recursive: true });
  const policy = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../../graphs/policies/land-train.yaml'), 'utf8'));
  const file = join(root, 'lane.queue');
  const ledgerFile = join(root, 'train.jsonl');
  const h1 = 'a'.repeat(40);
  const h2 = 'b'.repeat(40);
  const at = '2026-12-20T02:25:59.000Z';
  const later = '2026-12-20T02:26:05.000Z';

  writeFileSync(ledgerFile, JSON.stringify({ at, event: 'train.culprit', pr: 1, head: h1 }) + '\n');
  writeFileSync(queueDropFile(file), JSON.stringify({ at, pr: 2, head: h1.slice(0, 12), by: 'OP', why: 'review failed' }) + '\n');

  const queue = makeQueue(file);
  const verdicts = boardingVerdicts(ledgerFile, file);
  const events: Record<string, unknown>[] = [];
  const baseDeps = (resolve: ServeDeps['resolve'], extra?: Partial<ServeDeps>): ServeDeps => ({
    queue,
    boardingVerdicts: verdicts,
    resolve,
    ledger: row => { events.push(row); },
    runTrain: async () => emptyTrainResult(),
    wait: async () => {},
    ...extra,
  });

  // 1. Appended concurrent push on a verdict-refused row (culprit):
  //    PR 1 gets `1|p1 head=h2` appended during resolve, PR 2 is dropped (unchanged), PR 3 is healthy.
  //    Stale refused rows for PR 1 and PR 2 are removed; PR 1's appended h2 row survives; PR 3 boards.
  writeFileSync(file, `1|p1 head=${h1}\n2|p1 head=${h1}\n3|p1\n`);
  const firstBoarded = await pickTrain(baseDeps(async prs => {
    appendFileSync(file, `1|p1 head=${h2}\n`);
    return { cars: prs.map(pr => makeCar(pr, h1)), skipped: [] };
  }), policy, new Set(), new Set());
  assert.deepEqual(firstBoarded.map(c => c.pr), [3]);
  assert.equal(queue.snapshot(), `1|p1 head=${h2}\n`);
  assert.deepEqual(queue.read(), [{ pr: 1, note: `p1 head=${h2}` }]);
  assert.deepEqual(events.at(-2), {
    event: 'train.intake-skip',
    skipped: [
      { pr: 1, why: `culprit @${h1}` },
      { pr: 2, why: `dropped @${h1}` },
    ],
  });
  // Next pick resolves PR 1 at h2 and boards it.
  const reboarded = await pickTrain(baseDeps(async prs => ({
    cars: prs.map(pr => makeCar(pr, h2)),
    skipped: [],
  })), policy, new Set(), new Set());
  assert.deepEqual(reboarded.map(c => c.pr), [1]);
  assert.equal(queue.snapshot().trim(), '');

  // 2. Appended same-head explicit re-enqueue (`queuedAt=...`) during resolve:
  //    Stale `1|p1 head=h1` is removed; appended `queuedAt` row survives and supersedes the culprit verdict next pick.
  writeFileSync(file, `1|p1 head=${h1}\n`);
  const explicitRace = await pickTrain(baseDeps(async prs => {
    appendFileSync(file, `1|p1 head=${h1} queuedAt=${later}\n`);
    return { cars: prs.map(pr => makeCar(pr, h1)), skipped: [] };
  }), policy, new Set(), new Set());
  assert.deepEqual(explicitRace, []);
  assert.equal(queue.snapshot(), `1|p1 head=${h1} queuedAt=${later}\n`);
  const explicitBoarded = await pickTrain(baseDeps(async prs => ({
    cars: prs.map(pr => makeCar(pr, h1)),
    skipped: [],
  })), policy, new Set(), new Set());
  assert.deepEqual(explicitBoarded.map(c => c.pr), [1]);
  assert.equal(queue.snapshot().trim(), '');

  // 3. Replaced line during resolve on a verdict-refused row preserves the replacement.
  writeFileSync(file, `1|p1 head=${h1}\n2|p1 head=${h1}\n`);
  const replacedRace = await pickTrain(baseDeps(async prs => {
    writeFileSync(file, `1|p1 head=${h2}\n2|p1 head=${h1}\n`);
    return { cars: prs.map(pr => makeCar(pr, h1)), skipped: [] };
  }), policy, new Set(), new Set());
  assert.deepEqual(replacedRace, []);
  assert.equal(queue.snapshot(), `1|p1 head=${h2}\n`);

  // 4. Appended identical bare line (`1|p1` on top of `1|p1`) drops only the pre-resolve row.
  writeFileSync(file, '1|p1\n');
  await pickTrain(baseDeps(async prs => {
    appendFileSync(file, '1|p1\n');
    return { cars: prs.map(pr => makeCar(pr, h1)), skipped: [] };
  }), policy, new Set(), new Set());
  assert.equal(queue.snapshot(), '1|p1\n');

  // 5. Concurrent push (append + replace) on resolver-refused rows (`gone` without boardingVerdicts):
  //    PR 4 appended, PR 5 replaced, PR 6 unchanged -> PR 4 & PR 5 pushes survive, PR 6 is cleared.
  writeFileSync(file, `4|p1 head=${h1}\n5|p1 head=${h1}\n6|p1 head=${h1}\n`);
  await pickTrain(baseDeps(async () => {
    writeFileSync(file, `4|p1 head=${h1}\n4|p1 head=${h2}\n5|p1 head=${h2}\n6|p1 head=${h1}\n`);
    return {
      cars: [],
      skipped: [
        { pr: 4, why: 'no same-head GREEN receipt' },
        { pr: 5, why: 'no same-head GREEN receipt' },
        { pr: 6, why: 'state CLOSED' },
      ],
    };
  }, { boardingVerdicts: undefined }), policy, new Set(), new Set());
  assert.equal(queue.snapshot(), `4|p1 head=${h2}\n5|p1 head=${h2}\n`);

  // 6. Fenced departure (`beforeTake() === false`) leaves even unchanged refused rows intact.
  writeFileSync(file, `2|p1 head=${h1}\n`);
  let allowed = true;
  const fenced = await pickTrain(baseDeps(async prs => {
    allowed = false;
    return { cars: prs.map(pr => makeCar(pr, h1)), skipped: [] };
  }), policy, new Set(), new Set(), undefined, undefined, () => allowed);
  assert.deepEqual(fenced, []);
  assert.equal(queue.snapshot(), `2|p1 head=${h1}\n`);

  return {
    firstBoarded: firstBoarded.map(c => c.pr),
    reboarded: reboarded.map(c => c.pr),
    explicitBoarded: explicitBoarded.map(c => c.pr),
    resolverPreserved: [4, 5],
    fencedIntact: true,
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-TRAIN-CULPRIT-REBOARD-POSTLAND-CORE-PROOF',
  title: 'Settling refused train rows preserves concurrent pushed and appended queue rows',
  async run(ctx) {
    try {
      ctx.recorder.event('train-refused-settle', await proveConcurrentPushRefusalSettlement(ctx.universeRoot));
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: String(error) };
    }
  },
}];
