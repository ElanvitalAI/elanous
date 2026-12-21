import { strict as assert } from 'node:assert';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { findSameHeadPregateReceipt, writePregateReceipt } from '../../../kit/receipt/index.js';
import { serveLandTrain } from '../../../cli/land-train-cli.js';
import { emptyTrainResult } from '../../../land-graph/train/body.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { fileQueueStore } from '../../../land-graph/train/queue.js';
import { trainWorker, type WorkerChannel } from '../../../land-graph/train/upgrade-handoff.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TRAIN-CULPRIT-REBOARD-AFTER-HANDOFF',
  title: 'Exclude the stale #48344 head across train handoff and cold restart',
  async run(ctx) {
    try {
      const root = ctx.universeRoot;
      const ledgerFile = join(root, 'train.jsonl');
      const file = join(root, 'lane.queue');
      const head = 'c0446946fabb3e580fb81405866cb8d8ae22709e';
      const at = '2026-12-20T02:25:59Z';
      writeFileSync(ledgerFile, JSON.stringify({ at, event: 'train.culprit', pr: 48344, head }) + '\n');
      writeFileSync(`${file}.drops.jsonl`, JSON.stringify({
        at, pr: 48347, head: 'c0446946fabb', by: 'OP', why: 'review failed',
      }) + '\n');
      const policy = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../../graphs/policies/land-train.yaml'), 'utf8'));
      policy.intake.workers = 1;
      const queue = fileQueueStore(file);
      // Single writer in this universe. No external flock binary required.
      queue.take = prs => writeFileSync(file, queue.read().filter(q => !prs.includes(q.pr))
        .map(q => `${q.pr}|${q.note}\n`).join(''));
      const ledger = (row: Record<string, unknown>) => ctx.recorder.event('train', row);
      let receive!: Parameters<WorkerChannel['listen']>[0];
      const successor = trainWorker({
        identity: 'B', installed: () => undefined, retryMs: 0, ledger,
        channel: { listen(fn) { receive = fn; }, send() {} },
      });
      receive({ kind: 'start', transfer: { from: 'A', to: 'B', releasedAt: Date.parse(at) + 1,
        reserved: { files: ['src/busy.ts'], prs: [48344, 48345, 48347], identities: { 48344: { head }, 48345: { head }, 48347: { head } } },
      } });
      await successor.ready;

      function publishGreen(head: string) {
        for (const pr of [48344, 48346, 48347]) {
          const dir = join(root, 'RES', 'evidence', 'PREGATE-GREEN', `${pr}-${head.slice(0, 12)}-fixture`);
          const mark = { pr, head, host: 'fixture', status: 'LIGHT_PASS_NOT_FULL_GATE' };
          writePregateReceipt(dir, { ...mark, focused: ['handoff.test.ts'], steps: [{ name: 'focused', exit: 0 }],
            security: { scanned: true, status: 'CLEAR', candidates: [] } }, mark);
        }
      }

      async function serve(resolvedHead: string, handoff?: typeof successor) {
        writeFileSync(file, '48344|retry after crash\n48346|p1\n48347|p1\n');
        const boarded: number[] = [];
        await serveLandTrain(policy, {
          ledgerFile, stateRoot: root, seatState: root, repo: root, tools: root, landLock: join(root, 'lock'),
          predictorFile: join(root, 'predictor'), knowhowFile: join(root, 'knowhow'),
        }, {
          queue, ledger, handoff, currentPolicy: () => policy, stop: () => true,
          resolve: async prs => ({ cars: prs.map(pr => ({ pr, head: resolvedHead, files: [`src/${pr}.ts`],
            changedLines: 1, priorRefusals: 0, receipt: findSameHeadPregateReceipt(root, pr, resolvedHead)!.dir })), skipped: [] }),
          runTrain: async cars => {
            boarded.push(...cars.map(c => c.pr));
            return { ...emptyTrainResult(), status: 'done', landed: cars.map(c => ({ pr: c.pr, head: c.head, train: 1 })) };
          },
        }, { wait: () => Bun.sleep(0) }, undefined, {
          LAND_TRAIN_QUEUE: file, ELANOUS_PREGATE_GREEN_DIR: join(root, 'green'),
        } as unknown as NodeJS.ProcessEnv);
        // Check before reseeding. A stale retry left on disk would otherwise be hidden by the next write.
        assert.equal(queue.snapshot().trim(), '');
        return boarded;
      }

      publishGreen(head);
      assert.deepEqual(await serve(head, successor), [48346]);
      assert.deepEqual(successor.reserve().prs, [48345]);
      assert.deepEqual(successor.reserve().files, ['src/busy.ts']);
      assert.deepEqual(await serve(head), [48346]);
      const repaired = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
      assert.equal(findSameHeadPregateReceipt(root, 48344, repaired), null);
      publishGreen(repaired);
      assert.deepEqual(await serve(repaired), [48344, 48346, 48347]);
      return { ok: true };
    } catch (error) { return { ok: false, diff: String(error) }; }
  },
}];
