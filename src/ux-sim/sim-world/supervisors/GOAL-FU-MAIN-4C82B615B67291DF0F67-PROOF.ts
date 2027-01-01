import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { recordFailure, closeFailure } from '../../../kit/failure-inbox/index.js';
import { mainRedStatePath } from '../../../kit/silence-sources/index.js';
import { closeAgenda } from '../../../kit/stage-capacity/council-node.js';
import { simWorldScenarios as regression } from './GOAL-IMMUNE-FAILURE-ROOT-CAUSE-CLUSTER-PROOF.js';
import type { SimWorldScenario } from '../types.js';

const id = 'GOAL-FU-MAIN-4C82B615B67291DF0F67-PROOF';
const at = Date.parse('2026-12-22T00:00:00.000Z');
const head = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Receipt-backed closure excludes closed and future incidents from the cluster',
  async run(ctx) {
    const pinned = regression.find(scene => scene.id === 'GOAL-IMMUNE-FAILURE-ROOT-CAUSE-CLUSTER-PROOF-closure');
    assert.ok(pinned, 'pinned regression must remain registered');
    const pinnedRoot = join(ctx.universeRoot, 'pinned');
    mkdirSync(pinnedRoot, { recursive: true });
    assert.deepEqual(await pinned.run({ ...ctx, universeRoot: pinnedRoot }), { ok: true });

    const root = join(ctx.universeRoot, 'independent');
    mkdirSync(root, { recursive: true });
    const report = { kind: 'host' as const, signature: 'lost', by: 'TRAIN-MANAGER', ref: 'fleet-capacity' };
    const first = recordFailure('Lost', report, root, at);
    await assert.rejects(closeFailure(first, 'host ready synthetic receipt', root, at + 1));
    const receipt = mainRedStatePath(root);
    mkdirSync(dirname(receipt), { recursive: true });
    writeFileSync(receipt, JSON.stringify({ head, checkedAt: '2026-12-22T00:00:00.001Z' }));
    await closeFailure(first, `host ready ${head}`, root, at + 1);
    const next = recordFailure('Lost again', report, root, at + 2);
    const read = (time: number) => closeAgenda(root, 'TC', new Date(time).toISOString(), null, []).failures;
    assert.deepEqual(read(at).clusters, [{ kind: 'host', source: 'reported', signature: 'lost', open: 1, reports: 1, sampleId: first }]);
    const gap = read(at + 1);
    assert.deepEqual(gap.clusters, []);
    assert.ok(gap.line.split('\n').includes('failure cluster · none'));
    assert.deepEqual(read(at + 2).clusters, [{ kind: 'host', source: 'reported', signature: 'lost', open: 1, reports: 1, sampleId: next }]);
    ctx.recorder.event('failure-closure-verified', { rejectedInvalidReceipt: true, openBefore: 1, openAtClosure: 0, openAfterRecurrence: 1, pinned: 'passed' });
    return { ok: true };
  },
}];
