// The promise scene enters through the shipped conductor pull and park entries.
// Only the server's answers (checkpoint refs, watcher result, clock and park handoff) are simulated.
import { join } from 'node:path';
import { loadSpotCheckpointPolicy } from '../../../worker/spot-checkpoint.js';
import { nodePull, readCheckpointState, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { rig } from './spot-edge-conductor.js';
import { run as parkScene } from './SPOT-RECLAIM-SIGNAL-MOVES-WORK-NOW.js';
import type { SimWorldScenario } from '../types.js';
import { simWorldFailure } from '../types.js';

const HEADS = ['a'.repeat(40), 'b'.repeat(40)];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-SPOT-WATCHER-REPORTS-ENDINGS',
  title: 'A spot watcher leaves one ending per run, including a silent death, and HQ refuses unsafe parking',
  async run(ctx) {
    const policy = loadSpotCheckpointPolicy('graphs/policies/spot-checkpoint.yaml');
    const root = join(ctx.universeRoot, 'watcher');
    const r = rig(root, 'RUN_A', h => h === 'spot', {}, policy);
    const ledger = JSON.parse(await Bun.file(join(root, 'ledger.json')).text()) as { goals: Record<string, unknown>; batches: Record<string, unknown> };
    ledger.goals['RUN-A'] = { ...(ledger.goals['RUN-A'] as object), id: 'RUN-A', status: 'placed', host: 'spot', batch: 'batch' };
    ledger.goals.RUN_B = { ...(ledger.goals['RUN-A'] as object), id: 'RUN_B', status: 'placed', host: 'spot', batch: 'batch' };
    ledger.batches.batch = { id: 'batch', host: 'spot', state: 'placed', ship: true, goals: ['RUN-A', 'RUN_B'], at: '2026-12-27T00:00:00.000Z' };
    await Bun.write(join(root, 'ledger.json'), JSON.stringify(ledger));

    let calls = 0;
    const ports: Partial<ConductorPorts> = {
      goingAway: () => true,
      fetchCheckpoints: () => ({ ok: true, refs: HEADS.map((head, i) => ({ goal: i ? 'RUN_B' : 'RUN-A', head, base: null, reason: 'interruption-notice' })) }),
      endedBodies: (_host, rows) => { calls++; return `${rows[0]!.id} 1`; },
    };
    const d = r.d(new Date('2026-12-27T00:01:00.000Z'));
    const first = nodePull({ ...d, ports: { ...d.ports, ...ports } });
    const second = nodePull({ ...r.d(new Date('2026-12-27T00:02:00.000Z')), ports: { ...d.ports, ...ports } });
    const state = readCheckpointState(d);
    const rows = state.endings ?? [];
    const c1 = rows.length === 2 && rows.every(row => row.events.length === 1 && row.events[0]!.checkpoint);
    const c2 = rows.every(row => row.events[0]!.endingId === `batch/${row.endingId.split('/').at(-1)}`) && calls === 2 && first.outcome === 'ok' && second.outcome === 'ok';

    // This is the shipped parkServer entry used by the existing park scene; do not prewrite its result.
    const park = await parkScene(join(ctx.universeRoot, 'park'), { parks: 'now', tool: true });
    const c3 = park.parked?.outcome === 'some-stay' && park.parked?.why === 'Work has not been saved on HQ for every body' && park.to.length === 0;
    if (!c1 || !c2 || !c3) return simWorldFailure(`expected ending rows with checkpoint and one silent-death idempotency pass, plus guarded parking; observed ${JSON.stringify({ c1, c2, c3, rows, first, second, park: park.parked })}`);
    return { ok: true };
  },
}];
