import { strict as assert } from 'node:assert';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { serveLandTrain } from '../../../cli/land-train-cli.js';
import { emptyTrainResult } from '../../../land-graph/train/body.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { fileQueueStore } from '../../../land-graph/train/queue.js';
import { dropQueueLine, queueDropFile } from '../../../land-graph/train/queue-drop.js';
import { trainWorker, type WorkerChannel } from '../../../land-graph/train/upgrade-handoff.js';
import type { SimWorldScenario } from '../types.js';

type Receive = Parameters<WorkerChannel['listen']>[0];
type Transfer = Extract<Parameters<Receive>[0], { kind: 'start' }>['transfer'];

export async function replayUpgrade(root: string) {
  const policy = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../../graphs/policies/land-train.yaml'), 'utf8'));
  policy.intake = { ...policy.intake, workers: 1 };
  const file = join(root, 'lane.queue');
  const env = { LAND_TRAIN_QUEUE: file, ELANOUS_PREGATE_GREEN_DIR: join(root, 'green') } as unknown as NodeJS.ProcessEnv;
  const ledgerFile = join(root, 'train.jsonl');
  const paths = { ledgerFile, stateRoot: root, seatState: root, repo: root, tools: root, landLock: join(root, 'lock'),
    predictorFile: join(root, 'predictor'), knowhowFile: join(root, 'knowhow') };
  const h1 = 'a'.repeat(40);
  const h2 = 'b'.repeat(40);
  const upgrade = { from: 'A', to: 'B' };
  let transfer: Transfer;
  const rows: Record<string, unknown>[] = [];
  const now = new Date('2026-12-20T02:25:59.000Z');
  const queue = fileQueueStore(file);
  // Single writer in this universe; avoids external flock dependency on macOS.
  queue.take = prs => writeFileSync(file, queue.read().filter(q => !prs.includes(q.pr))
    .map(q => `${q.pr}|${q.note}\n`).join(''));
  queue.requeue = lines => {
    const existing = new Set(queue.read().map(q => q.pr));
    const add = lines.filter(l => !existing.has(l.pr)).map(l => `${l.pr}|${l.note}\n`).join('');
    if (add) appendFileSync(file, add);
  };
  let resolveRetiring!: () => void;
  const retired = new Promise<void>(resolve => { resolveRetiring = resolve; });
  let resolveDrain!: () => void;
  const drained = new Promise<void>(resolve => { resolveDrain = resolve; });
  let releaseB!: () => void;
  let bReserveDuringDrain: { files: string[]; prs: number[] } | undefined;

  async function serve(identity: string, head: string, incoming?: Transfer, opts?: { holdRelease?: boolean; reuseHandoff?: ReturnType<typeof trainWorker> }) {
    const ledger = (row: Record<string, unknown>) => {
      rows.push({ identity, ...row });
      appendFileSync(ledgerFile, JSON.stringify({ at: now.toISOString(), ...row }) + '\n');
    };
    let receive!: Receive;
    const handoff = opts?.reuseHandoff ?? trainWorker({
      identity, installed: () => ({ id: 'B', versionDir: 'B' }), retryMs: 0, ledger,
      channel: {
        listen(fn) { receive = fn; },
        send(message) {
          if (message.kind === 'ready') receive({ kind: 'start', transfer: incoming });
          if (message.kind === 'started' && !opts?.holdRelease) receive({ kind: 'released' });
          if (message.kind === 'retiring') {
            transfer = message.transfer;
            // The operator drops the second car after the snapshot, before the successor starts.
            assert.ok(dropQueueLine(queue, queueDropFile(file), { pr: 2, head: h1.slice(0, 12), by: 'OP', why: 'review failed' }, () => now));
            receive({ kind: 'commit' });
            resolveRetiring();
          }
        },
      },
    });
    if (opts?.holdRelease) releaseB = () => receive({ kind: 'released' });
    await handoff.ready;
    let ticks = 0;
    await serveLandTrain(policy, paths, {
      queue, ledger, handoff, currentPolicy: () => policy, stop: () => true,
      upgrade: { pending: () => handoff.pending(null), restart: handoff.retired },
      resolve: async prs => {
        if (identity === 'race') writeFileSync(file, `1|p1 head=${h2}\n`);
        return {
          cars: prs.map(pr => ({
            pr, head,
            files: [pr === 3 && (identity === 'B' || identity === 'B-after-release') ? 'src/1.ts' : `src/${pr}.ts`],
            changedLines: 1, priorRefusals: 0, receipt: 'green',
          })),
          skipped: [],
        };
      },
      runTrain: async (cars, hooks) => {
        if (identity === 'B') bReserveDuringDrain = handoff.reserve();
        if (identity !== 'A') return { ...emptyTrainResult(), status: 'done', landed: cars.map(c => ({ pr: c.pr, head, train: 1 })) };
        const culprit = { pr: 1, head, why: 'combined check red with this car alone' };
        ledger({ event: 'train.culprit', ...culprit });
        hooks?.checking?.(true);
        receive({ kind: 'retire', upgrade });
        await drained;
        hooks?.checking?.(false);
        return { ...emptyTrainResult(), status: 'done', culprits: [culprit], sentBack: [{ pr: 2, why: 'held', park: { head, backoff: true } }] };
      },
    }, { async wait() { if (++ticks > (identity === 'A' ? 500 : 50)) throw new Error('worker did not drain'); await Bun.sleep(identity === 'A' ? 20 : 0); } }, undefined, env);
    return handoff;
  }

  writeFileSync(file, '1|p1\n2|p1\n');
  const serveA = serve('A', h1);
  await Promise.race([retired, serveA.then(() => { throw new Error('worker A exited before retirement'); })]);
  assert.ok(transfer);
  const stale = () => writeFileSync(file, `1|requeued after crash\n2|p1 head=${h1}\n3|p1\n4|p1\n`);
  stale();
  // Keep A alive in drain and pass the real transfer (with PR and file reservations) into B.
  const handoffB = await serve('B', h1, transfer, { holdRelease: true });
  assert.deepEqual(bReserveDuringDrain, { files: ['src/1.ts', 'src/2.ts'], prs: [] });
  // A finishes draining and releases the baton; B now releases the file reservation and takes PR 3.
  resolveDrain();
  await serveA;
  releaseB!();
  assert.deepEqual(handoffB.reserve(), { files: [], prs: [] });
  await serve('B-after-release', h1, undefined, { reuseHandoff: handoffB });
  // Replay the crash cut with only the culprit row and the drop file on disk.
  const verdict = readFileSync(ledgerFile, 'utf8').split('\n').find(line => line.includes('"train.culprit"'));
  assert.ok(verdict);
  writeFileSync(ledgerFile, verdict + '\n');
  writeFileSync(file, `1|requeued after crash\n2|p1 head=${h1}\n3|p1\n`);
  await serve('cold', h1);
  writeFileSync(file, `1|p1 head=${h1}\n`);
  await serve('race', h1);
  assert.equal(queue.read()[0]?.note, `p1 head=${h2}`);
  appendFileSync(file, '2|p1\n');
  await serve('push', h2);
  // An explicitly newer queue line supersedes an old drop. File mtime alone never does.
  const after = new Date(now.getTime() + 1).toISOString();
  writeFileSync(file, `2|p0 head=${h1} queuedAt=${after}\n`);
  await serve('explicit', h1);
  const takes = rows.filter(r => r.event === 'train.take').map(r => [r.identity, r.prs]);
  assert.deepEqual(takes, [['A', [1, 2]], ['B', [4]], ['B-after-release', [3]], ['cold', [3]], ['push', [1, 2]], ['explicit', [2]]]);
  assert.deepEqual(transfer.reserved.prs, [2]);
  assert.deepEqual(transfer.reserved.files, ['src/1.ts', 'src/2.ts']);
  for (const event of ['train.upgrade-handoff', 'train.upgrade-restart']) {
    assert.deepEqual(rows.filter(r => r.event === event).map(r => r.inFlightPrs), [[]], event);
  }
  return takes;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-TRAIN-CULPRIT-REBOARD-AFTER-HANDOFF-PROOF',
  title: 'Serve replays culprit and operator drop across upgrade and cold restart',
  async run(ctx) {
    try {
      ctx.recorder.event('train-upgrade', { takes: await replayUpgrade(ctx.universeRoot) });
      return { ok: true };
    } catch (error) { return { ok: false, diff: String(error) }; }
  },
}];
