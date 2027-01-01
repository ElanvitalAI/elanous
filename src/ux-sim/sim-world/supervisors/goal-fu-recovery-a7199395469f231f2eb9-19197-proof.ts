// Exercises the resident-alert regression covered by brain-relay-ops.test.ts.
// The source record contains no failing test name; this does not identify its cause.
import { strictEqual, match } from 'node:assert';
import { join } from 'node:path';
import { residentOps } from '../../../llm/brain-relay/resident.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-A7199395469F231F2EB9-19197-PROOF',
  title: 'Resident stale relay alerts once at the deadline',
  async run(ctx) {
    let now = 1_000_000;
    const alerts: string[] = [];
    const ops = residentOps(join(ctx.universeRoot, 'relay'), {
      now: () => now,
      installed: { version: 'new', buildId: 'new' },
      probe: () => ({ version: 'old', buildId: 'old', pid: 1, busy: true, startedAt: new Date(0).toISOString() }),
      breach: detail => alerts.push(detail),
    });
    const first = ops.check();
    strictEqual(first.resident, false);
    match(first.detail, /stale, reinstall/);
    now += 1_799_999;
    ops.check();
    strictEqual(alerts.length, 0);
    now++;
    ops.check();
    strictEqual(alerts.length, 1);
    match(alerts[0]!, /remains outdated/);
    ops.check();
    strictEqual(alerts.length, 1);
    ctx.recorder.event('stale-relay-deadline-checked', {});
    return { ok: true };
  },
}];
