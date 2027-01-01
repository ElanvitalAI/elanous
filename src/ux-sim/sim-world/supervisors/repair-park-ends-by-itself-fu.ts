// The real repair and train doors run against a fake clock and repair devices.
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { appendLedger, type PrInfo } from '../../../land-graph/land-graph.js';
import { repairRun } from '../../../land-graph/repair-run.js';
import { appendRepairRow, loadRepairPolicy } from '../../../kit/smart-merge/repair-lane.js';
import { fileQueueStore, pickTrain } from '../../../land-graph/train/queue.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { emptyTrainResult } from '../../../land-graph/train/body.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REPAIR-PARK-ENDS-BY-ITSELF-FU',
  title: 'A completed repair rejoins before the rest of its batch',
  async run(ctx) {
    const root = join(ctx.universeRoot, `repair-${ctx.seed}`);
    const policy = loadRepairPolicy();
    if (!policy) return { ok: false, reason: 'policy unreadable', diff: 'repair policy unavailable' };
    const head = 'a'.repeat(40), next = 'b'.repeat(40);
    const now = new Date('2026-12-10T04:00:00.000Z');
    const prs: PrInfo[] = [101, 102, 103].map(number => ({ number, title: `PR ${number}`, author: 'test', files: [], head, headRef: `branch-${number}`, state: 'OPEN', draft: false, base: 'main' }));
    const path = join(root, 'land-graph/train/hq-lane.queue');
    mkdirSync(join(root, 'land-graph/train'), { recursive: true });
    writeFileSync(path, `101|parked: repair-lane head=${head}\n102|parked: repair-lane head=${head}\n103|parked: repair-lane unrepairable: semantic conflict head=${head}\n`);
    for (const pr of prs) appendLedger(root, { mode: 'live', event: 'refused', at: now.toISOString(), pr: pr.number, head, cls: 'merge-conflict', why: 'merge conflict' });
    appendRepairRow(root, { at: now.toISOString(), pr: 103, head, result: 'needs-rebuild', why: 'unrepairable' });
    let release!: () => void;
    // This gate represents a slow external repair and is released after observing the fast repair.
    const slow = new Promise<void>(resolve => { release = resolve; });
    let observed = '';
    // source: 내부 문서 `SIMKIT` — use two concurrent fake devices to observe one while the other is pending.
    const run = repairRun({ stateRoot: root, now, prs, policy: { ...policy, parallel: 2, perTickMax: 2 }, incident: null, behind: () => 0, post: () => {},
      repair: async t => {
        if (t.pr === 102) {
          // Yield to the first repair's completion before reading the real queue.
          await new Promise<void>(resolve => setImmediate(resolve));
          observed = readFileSync(path, 'utf8');
          release();
          await slow;
          return { pr: t.pr, head: t.head, result: 'transient', why: 'temporary failure' };
        }
        return { pr: t.pr, head: t.head, result: 'repaired', newHead: next, why: 'repaired' };
      },
    });
    await run;
    if (!observed.includes(`101|requeued: repaired head=${next}`)) return { ok: false, reason: 'fast repair waited for batch', diff: observed };
    if (!observed.includes(`102|parked: repair-lane head=${head}`)) return { ok: false, reason: 'slow repair not parked', diff: observed };
    const after = readFileSync(path, 'utf8');
    if (!after.includes(`102|parked: repair-lane head=${head} retry-after=2026-12-10T04:45:00.000Z`)) return { ok: false, reason: 'transient deadline missing', diff: after };
    // source: graphs/policies/immune.yaml repair_lane_patrol.stall_after_min = 45.
    const trainPolicy = parseLandTrainPolicy(readFileSync(new URL('../../../../graphs/policies/land-train.yaml', import.meta.url), 'utf8'));
    const board = async (at: string) => {
      const queue = fileQueueStore(path);
      const cars = await pickTrain({ queue, now: () => Date.parse(at), ledger: () => {}, wait: async () => {}, runTrain: async () => emptyTrainResult(),
        resolve: async numbers => ({ cars: numbers.map(pr => ({ pr, head, files: [`${pr}.ts`], changedLines: 1, priorRefusals: 0, receipt: 'green' as const, reviewCleared: true })), skipped: [] }),
      }, trainPolicy, new Set(), new Set());
      return cars.map(car => car.pr);
    };
    const before = await board('2026-12-10T04:44:59.999Z');
    if (before.includes(102) || before.includes(103)) return { ok: false, reason: 'park expired too soon', diff: JSON.stringify(before) };
    const atExpiry = await board('2026-12-10T04:45:00.000Z');
    if (!atExpiry.includes(102)) return { ok: false, reason: 'transient did not rejoin at expiry', diff: JSON.stringify(atExpiry) };
    if (atExpiry.includes(103)) return { ok: false, reason: 'unrepairable rejoined', diff: JSON.stringify(atExpiry) };
    return { ok: true };
  },
}];
