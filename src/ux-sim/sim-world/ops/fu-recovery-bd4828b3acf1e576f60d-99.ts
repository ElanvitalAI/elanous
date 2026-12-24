// FU-RECOVERY-BD4828B3ACF1E576F60D-99 — the original placement regression and its retry/harvest edges.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { nodeAutopsy, nodeHarvest, nodePlace, readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { rig } from '../fleet/spot-edge-conductor.js';
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as landed } from './fail-struct-bd4828b3acf1e576f60d-99.js';

const id = 'FU-RECOVERY-BD4828B3ACF1E576F60D-99';
function check(label: string, expected: unknown, observed: unknown): void {
  if (JSON.stringify(expected) !== JSON.stringify(observed)) {
    throw new Error(`${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Fleet placement stays above target with running work and free hosts',
  async run(ctx) {
    const original = await landed[0]!.run(ctx);
    if (!original.ok) return original;

    let reply: string | null = null;
    const r = rig(join(ctx.universeRoot, 'recovery-edge'), id, () => false, {
      readBatch: () => reply,
      prView: () => ({ state: 'OPEN', isDraft: true, head: 'a'.repeat(40) } as never),
    });
    r.hosts = ['first-host', 'second-host'];
    writeFileSync(join(r.dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'capsule' }, spot: {} }, limited: {} }));
    const at = new Date('2026-12-22T09:00:00.000Z');
    const base = r.d(at);
    const d = { ...base, policy: { ...base.policy, yield: { ...base.policy.yield, explorationShare: 0, subagentShare: 0 } } };
    check('first capsule placement outcome', 'placed', nodePlace(d).outcome);
    check('first capsule goal', id, r.launches[0]?.goals[0]?.id);
    reply = JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id, state: 'failed', summary: 'No space left on device' }] });
    nodeHarvest(d);
    check('failed capsule goal status', 'autopsy', readLedger(d).goals[id]?.status);
    nodeAutopsy(d);
    const requeued = readLedger(d).goals[id];
    check('host infrastructure failure requeue status', 'verified', requeued?.status);
    check('host infrastructure failure attempts', 0, requeued?.attempts);
    check('host infrastructure requeue count', 1, requeued?.infraRequeues);
    check('replacement placement outcome', 'placed', nodePlace(r.d(new Date(+at + 60_000))).outcome);
    check('replacement capsule goal', id, r.launches[1]?.goals[0]?.id);
    check('replacement host', 'second-host', r.launches[1]?.host);
    check('replacement capsule is a fresh batch', false, r.launches[0]?.batch === r.launches[1]?.batch);

    const pr = 12345;
    reply = JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id, state: 'done', summary: `CHILD_RESULT ${id} pr=${pr} head=${'a'.repeat(40)}` }] });
    const harvested = nodeHarvest(r.d(new Date(+at + 120_000)));
    const ledger = readLedger(d);
    check('harvested goal status', 'done', ledger.goals[id]?.status);
    check('harvested goal PR', pr, ledger.goals[id]?.pr);
    check('open PR queued for pregate', 'queued', ledger.pregates[String(pr)]?.state);
    check('harvest result queued PR', [pr], harvested.queued);
    ctx.recorder.event('recovery-retry-and-harvest', { launches: r.launches.length, pr: ledger.goals[id]?.pr });
    return { ok: true };
  },
}];
