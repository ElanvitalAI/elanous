import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { mainRedStatePath } from '../../../kit/silence-sources/index.js';
import { closeFailure, recordFailure } from '../../../kit/failure-inbox/index.js';
import { closeAgenda } from '../../../kit/stage-capacity/council-node.js';
import type { SimWorldScenario } from '../types.js';

const id = 'GOAL-IMMUNE-FAILURE-ROOT-CAUSE-CLUSTER-PROOF';
const now = Date.parse('2026-12-22T00:00:00Z');
const read = (root: string, at = now) => closeAgenda(root, 'TC', new Date(at).toISOString(), null, []).failures;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id,
    title: 'One cause spans independent targets while duplicate reports retain their weight',
    async run({ universeRoot: root }) {
      const report = { kind: 'host' as const, signature: 'probe timeout', ref: 'first' };
      const first = recordFailure('Probe lost', report, root, now);
      assert.equal(recordFailure('Retry lost', report, root, now), first);
      const second = recordFailure('No reply', { ...report, ref: 'second' }, root, now);
      assert.notEqual(first, second);
      const summary = read(root);
      assert.deepEqual(summary.clusters, [{
        kind: 'host', source: 'reported', signature: 'probe timeout', open: 2, reports: 3, sampleId: first,
      }]);
      assert.ok(summary.line.split('\n').includes(
        `failure cluster · host · reported "probe timeout" · open 2 · reports 3 · sample ${first}`));
      return { ok: true };
    },
  },
  {
    id: id + '-unsigned',
    title: 'Changing run numbers group together without merging kinds or explicit signatures',
    async run({ universeRoot: root }) {
      const line = 'Probe timeout run 41';
      const first = recordFailure(line, { kind: 'host' }, root, now);
      recordFailure('probe timeout run 42', { kind: 'host' }, root, now);
      recordFailure(line, { kind: 'loop' }, root, now);
      const signature = '5563ad76';
      recordFailure(line, { kind: 'host', signature }, root, now);
      const { clusters, line: summary } = read(root);
      assert.equal(clusters.length, 3);
      assert.deepEqual(clusters[0], { kind: 'host', source: 'derived', signature, open: 2, reports: 2, sampleId: first });
      assert.ok(summary.includes('failure cluster · host · derived'));
      assert.ok(!summary.includes(line));
      return { ok: true };
    },
  },
  {
    id: id + '-closure',
    title: 'Closed and future incidents stay out of the current cluster',
    async run({ universeRoot: root }) {
      const report = { kind: 'host' as const, signature: 'lost', by: 'TRAIN-MANAGER', ref: 'fleet-capacity' };
      const first = recordFailure('Lost', report, root, now);
      const receipt = mainRedStatePath(root);
      mkdirSync(dirname(receipt), { recursive: true });
      writeFileSync(receipt, JSON.stringify({ head: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', checkedAt: '2026-12-22T00:00:00.001Z' }));
      await closeFailure(first, 'host ready aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', root, now + 1);
      const next = recordFailure('Lost again', report, root, now + 2);
      assert.equal(read(root).clusters[0]!.sampleId, first);
      const gap = read(root, now + 1);
      assert.deepEqual(gap.clusters, []);
      assert.ok(gap.line.split('\n').includes('failure cluster · none'));
      assert.deepEqual(read(root, now + 2).clusters, [
        { kind: 'host', source: 'reported', signature: 'lost', open: 1, reports: 1, sampleId: next },
      ]);
      return { ok: true };
    },
  },
];
