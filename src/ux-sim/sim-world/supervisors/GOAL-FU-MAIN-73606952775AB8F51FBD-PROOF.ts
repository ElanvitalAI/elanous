import { strict as assert } from 'node:assert';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeHarvest, readLedger, registerManualShipBatch, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simWorldScenarios as cutScenes } from './release-cut-owner.js';
import { exercise } from './run-doctor-super-elan-proof.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-73606952775AB8F51FBD-PROOF',
  title: 'Landed supervisor proofs and harvest of an open pull request',
  async run(ctx) {
    const id = 'FU-MAIN-73606952775AB8F51FBD';
    const head = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
    const dir = join(ctx.universeRoot, 'conductor');
    mkdirSync(dir, { recursive: true });
    const policy = loadFleetConductorPolicy();
    const ports = {
      hosts: () => ['worker'], preemptible: () => true,
      readBatch: () => JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id, state: 'done', summary: `CHILD_RESULT ${id} pr=201 head=${head}` }] }),
      prView: () => ({ state: 'OPEN', isDraft: false, head }),
      scenePrFiles: () => ({ head, files: ['src/example.ts'] }),
    } as unknown as ConductorPorts;
    const d = { dir, now: new Date('2026-12-23T12:00:00Z'), policy, ports, runId: 'sim' };
    assert.equal(registerManualShipBatch(d, { id: 'b', host: 'worker', env: policy.ship.env, goals: [{ id, title: id }] }), true);
    nodeHarvest(d);
    const review = readLedger(d).goals[id]?.sceneReview;
    ctx.recorder.event('open-pr-harvest', { review });
    assert.equal(review?.pr, 201);
    assert.equal(review?.way, 'partial');
    nodeHarvest(d);
    assert.equal(readLedger(d).goals[id]?.sceneReview?.pr, 201);
    const cut = await cutScenes[0]!.run(ctx);
    ctx.recorder.event('landed-release-cut', { ok: cut.ok });
    if (!cut.ok) return cut;
    await exercise(join(ctx.universeRoot, 'doctor'));
    ctx.recorder.event('landed-run-doctor', { ok: true });
    return { ok: true };
  },
}];
