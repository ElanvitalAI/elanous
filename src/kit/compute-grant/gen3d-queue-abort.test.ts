import { expect, test } from 'bun:test';
import { gen3dRecoveryFixture } from '../../ux-sim/sim-world/simkit/atelier-gen3d-recover.js';

test('aborting a queued non-serverless Meshy relay run never creates or charges it', async () => {
  const f = gen3dRecoveryFixture({ queueProbe: true, finish: 'FAILED' });
  try {
    expect(f.spec.serverless).toBeFalsy();
    const first = f.run();
    await f.pollBlocked;
    const stop = new AbortController();
    const second = f.run(f.other, stop.signal);
    await f.queued;
    stop.abort();
    f.releasePoll();
    await Promise.all([first, second]);
    const records = f.store.db.query('SELECT request_id FROM compute_grant_ledger WHERE seat_id=? AND request_id IS NOT NULL').all(f.other.seat).length;
    const charged = f.store.db.query("SELECT COALESCE(SUM(-delta_micros),0) AS n FROM compute_grant_ledger WHERE seat_id=? AND kind='settle'").get(f.other.seat) as {n:number};
    expect([f.meshy.calls.creates - 1, charged.n, records]).toEqual([0, 0, 0]);
  } finally { f.releasePoll(); f.close(); }
});
