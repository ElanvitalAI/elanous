// TRAIN-SERVE-RESTART-DRAIN-ONLY-REST-C2 — Manual serve restart reconciles recent train work without losing queue items.
// Drive the real serve startup with isolated queue and ledger files; stop before intake or network activity.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileQueueStore } from '../../../land-graph/train/queue.js';
import { serveLandTrain } from '../../../cli/land-train-cli.js';
import { livePaths, loadLandTrainPolicyFile } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { tryAdvisoryFileLock } from '../../../storage/advisory-file-lock.js';
import type { SimWorldScenario } from '../types.js';

const NOW = Date.parse('2026-12-23T12:00:00.000Z');
const row = (at: string, value: Record<string, unknown>) => JSON.stringify({ at, ...value });

export const restartScenarioEnv = (root: string, base: NodeJS.ProcessEnv = process.env) => ({
  ...base,
  HOME: root,
  ELANOUS_STATE_DIR: root,
  ELANOUS_STATE_DIR_SOURCE: 'derived',
  LAND_TRAIN_REPO: root,
});

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TRAIN-SERVE-RESTART-DRAIN-ONLY-REST-C2',
  title: 'Manual serve restart reconciles recent train work without losing queue items',
  async run(ctx) {
    const queueFile = join(ctx.universeRoot, 'hq-lane.queue');
    const ledgerFile = join(ctx.universeRoot, 'train.jsonl');
    writeFileSync(queueFile, '70004|delivered-before-restart\n');
    writeFileSync(ledgerFile, [
      row('2026-12-23T08:00:00.000Z', { event: 'train.take', prs: [70001, 70002] }),
      row('2026-12-23T08:30:00.000Z', { event: 'train.parked', pr: 70002, head: 'b'.repeat(40), why: 'needs-merge: review' }),
      row('2026-12-23T09:00:00.000Z', { event: 'train.take', prs: [70003] }),
      row('2026-12-23T09:30:00.000Z', { event: 'train.landed', pr: 70003, head: 'c'.repeat(40) }),
      row('2026-12-23T11:59:00.000Z', { event: 'train.park-renew', pr: 70008, head: 'd'.repeat(40), why: 'hold: review' }),
      row('2026-12-23T07:59:59.999Z', { event: 'train.take', prs: [70005] }),
    ].join('\n') + '\n');

    const queue = fileQueueStore(queueFile);
    const rows: Record<string, unknown>[] = [];
    const env = restartScenarioEnv(ctx.universeRoot);
    const policy = parseLandTrainPolicy(loadLandTrainPolicyFile());
    const lock = tryAdvisoryFileLock(`${queueFile}.lk`);
    if (!lock) return { ok: false, diff: 'could not arrange queue lock contention' };
    let waits = 0;
    try {
      await serveLandTrain(policy, { ...livePaths(env), seatState: ctx.universeRoot, stateRoot: ctx.universeRoot, repo: ctx.universeRoot, ledgerFile }, {
        queue, ledger: row => rows.push(row), now: () => NOW, stop: () => true,
        resolve: async () => ({ cars: [], skipped: [] }), runTrain: async () => { throw new Error('unexpected departure'); },
      }, { wait: async () => { waits++; lock(); } }, undefined, env);
    } finally { lock(); }
    const result = rows.find(row => row.event === 'train.serve-restart-reconcile') as { requeued: number[] } | undefined;
    if (!result) return { ok: false, diff: 'U1 serve restart did not report reconciliation' };
    const after = readFileSync(queueFile, 'utf8');
    ctx.recorder.event('serve-restart-reconcile', { result, after });

    const failures: string[] = [];
    if (waits !== 1) failures.push(`C1 queue contention: expected one retry, observed ${waits}`);
    // C1: the recent in-flight and parked PRs are both re-entered, with no lost queue item.
    if (result.requeued.join(',') !== '70001,70002,70008' || after !== '70001|restart-recovered: in-flight train\n70002|restart-recovered: parked @bbbbbbbbbbbb\n70008|restart-recovered: parked @dddddddddddd\n70004|delivered-before-restart\n') {
      failures.push(`C1 restart reconciliation: expected requeued 70001,70002,70008 and exact durable queue, observed ${JSON.stringify({ result, after })}`);
    }
    // E1: the already-delivered piece remains in the queue exactly as supplied by the preceding cell.
    if (!after.includes('70004|delivered-before-restart\n')) failures.push(`E1 delivered queue item changed: ${JSON.stringify(after)}`);
    // U1: synthetic input enters real serve startup and returns the literal recovered PR set.
    if (result.requeued.length !== 3 || result.requeued[0] !== 70001 || result.requeued[1] !== 70002 || result.requeued[2] !== 70008) {
      failures.push(`U1 synthetic restart input: expected [70001,70002,70008], observed ${JSON.stringify(result.requeued)}`);
    }
    return failures.length === 0 ? { ok: true } : { ok: false, diff: failures.join('\u2028') };
  },
}];
