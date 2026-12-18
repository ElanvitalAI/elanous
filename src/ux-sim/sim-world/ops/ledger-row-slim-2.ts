import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { replayTrainTicks, type TrainPorts } from '../../../land-graph/train/body.js';
import { livePaths, livePorts } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LEDGER-ROW-SLIM-2',
  title: 'Replay slim and legacy train ticks through the live landing graph',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'train-replay-'));
    const policy = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../../graphs/policies/land-train.yaml'), 'utf8'));
    const ledgerFile = join(root, 'land-graph', 'train.jsonl');
    const writer = livePorts(policy, { ...livePaths(), stateRoot: root, ledgerFile }, () => {});
    const slim = writer.slimLedgerRun!();
    const tick = (pr: number) => ({ event: 'train.tick', cars: [{
      pr, head: String(pr).padStart(40, 'a'), files: ['src/example.ts'], changedLines: 1,
      priorRefusals: 0, receipt: 'GREEN', reviewCleared: true,
    }] });
    for (const row of [tick(101), tick(101), { event: 'train.done', landed: [999] }, tick(102)]) {
      writer.ledger(row);
      slim.record(row);
    }
    slim.finish();

    for (const file of ['train.jsonl', 'train.slim.jsonl']) {
      const rows = readFileSync(join(root, 'land-graph', file), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      if (file === 'train.slim.jsonl') {
        assert.equal(rows[0].event, 'train.run-header');
        assert.deepEqual(rows.filter(row => row.event === 'train.tick').map(row => row.seen), [2, 1]);
      }
      const decisions: unknown[] = [];
      const ports: TrainPorts = {
        main: async () => 'c'.repeat(40),
        build: async (_, cars) => ({ commit: 'd'.repeat(40), merged: [...cars], conflicts: [] }),
        check: async () => ({ verdict: 'green', detail: 'fixture checks passed' }),
        verifyReceipt: async car => ({ head: car.head, receipt: car.receipt, reviewRequired: false }),
        land: async car => ({ landed: car.pr === 102, detail: 'fixture merge response' }),
        now: () => 0,
        ledger: row => {
          if (row.event === 'train.landed' || row.event === 'train.land-refused') decisions.push([row.event, row.pr]);
        },
      };
      const outcomes = [];
      for await (const result of replayTrainTicks(rows, ports, policy, { root: join(root, file + '-runs') })) {
        outcomes.push([result.landed.map(car => car.pr), result.refused.map(car => car.pr)]);
      }
      ctx.recorder.event('train.replay', { file, decisionCount: decisions.length, decisions, outcomes });
      assert.equal(decisions.length, 3);
      assert.deepEqual(decisions, [['train.land-refused', 101], ['train.land-refused', 101], ['train.landed', 102]]);
      assert.deepEqual(outcomes, [[[], [101]], [[], [101]], [[102], []]]);
    }
    return { ok: true };
  },
}];
