import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { closeFailure, submitFailure } from '../../../kit/failure-inbox/index.js';
import { closeAgenda } from '../../../kit/stage-capacity/council-node.js';
import { simWorldScenarios as landed } from './GOAL-IMMUNE-FAILURE-CLOSE-P50-KPI-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-7F68C97061C174228B5E-PROOF',
  title: 'Synthetic closure receipts reach the failure median KPI',
  async run(ctx) {
    // Execute the actual scene changed by #51738, with its own synthetic inbox.
    assert.deepEqual(await landed[0]!.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'landed') }), { ok: true });
    ctx.recorder.event('landed-kpi-scene', { result: 'ok' });

    const root = join(ctx.universeRoot, 'independent');
    const start = Date.parse('2026-12-21T00:00:00Z');
    const read = (at: number) => closeAgenda(root, 'TC', new Date(at).toISOString(), null, []).failures.failure_close_p50_min;
    assert.equal(read(start), null);
    const incident = await submitFailure('Synthetic receipt regression', { kind: 'host' }, root, start);
    await assert.rejects(closeFailure(incident.id, 'host ready synthetic receipt', root, start + 60_000));
    assert.equal(read(start + 60_000), null);
    const closed = await closeFailure(incident.id, 'PR merged #42', root, start + 600_000);
    assert.equal(closed.closed, start + 600_000);
    assert.equal(read(start + 600_000), 10);
    await closeFailure(incident.id, 'PR merged #42', root, start + 1_200_000);
    assert.equal(read(start + 1_200_000), 10);
    ctx.recorder.event('synthetic-closure', { before: null, refusedHostReady: true, medianMinutes: 10, duplicateMedianMinutes: 10 });
    return { ok: true };
  },
}];
