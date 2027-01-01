import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { nodeHarvest, nodePlace, readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { rig } from '../fleet/spot-edge-conductor.js';
import { exercise } from './run-doctor-super-elan-proof.js';
import { simWorldScenarios as releaseScenarios } from './release-cut-owner.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const goal = 'FU-MAIN-008E085835FB409EE68E';
const file = 'src/ux-sim/sim-world/supervisors/run-doctor-super-elan-proof.ts';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-008E085835FB409EE68E-PROOF',
  title: 'Exercise the landed doctor and release scenes and harvest an open repair PR',
  async run(ctx) {
    // The real scene's synthetic gate jobs, clock, hosts and doctor tick enter exercise directly.
    // Its independent assertions include the 60-second dispatch and the refused failed host.
    await exercise(join(ctx.universeRoot, 'doctor'));
    ctx.recorder.event('doctor.exercise', { passed: true });

    // The release scene drives the rocket and graph with synthetic cut and schedule evidence.
    const release = await releaseScenarios[0]!.run(ctx);
    if (!release.ok) return release;
    ctx.recorder.event('release.exercise', { passed: true });

    let batch = '';
    const world = rig(join(ctx.universeRoot, 'harvest', 'loop-agents', 'fleet-conductor'), goal, () => false, {
      readBatch: () => batch || null,
      prView: () => ({ state: 'OPEN', branch: 'sim/change', head: 'a'.repeat(40), isDraft: true, labels: [], title: 'sim' }),
    });
    world.hosts = ['host-a'];
    const deps = world.d(new Date('2026-12-12T12:00:00Z'));
    const initial = readLedger(deps);
    initial.goals[goal]!.files = [file];
    writeFileSync(join(world.dir, 'ledger.json'), JSON.stringify(initial));
    const placed = nodePlace(deps);
    batch = JSON.stringify({ envelopes: [{ id: goal, state: 'done', summary: `CHILD_RESULT ${goal} pr=321 head=aaaaaaaaaaaa` }] });
    const harvested = nodeHarvest(deps);
    const ledger = readLedger(deps);
    const facts = { placed: placed.outcome, outcome: harvested.outcome, queued: harvested.queued, status: ledger.goals[goal]?.status, pr: ledger.goals[goal]?.pr, classification: ledger.batches[world.launches[0]?.batch ?? '']?.outcomes?.[0]?.class };
    ctx.recorder.event('conductor.harvest.open-pr', facts);
    if (JSON.stringify(facts) !== JSON.stringify({ placed: 'placed', outcome: 'ok', queued: [321], status: 'done', pr: 321, classification: 'pr' }))
      return simWorldFailure(JSON.stringify(facts), 'open PR was not harvested');
    return { ok: true };
  },
}];
