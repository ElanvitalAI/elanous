import { expect, test } from 'bun:test';
import { simWorldScenarios as partial } from '../../ux-sim/sim-world/fleet/six-ways-a-handover-keeps-what-is-done.js';
import { simWorldScenarios as returning } from '../../ux-sim/sim-world/fleet/six-ways-a-handover-may-come-back.js';
import { simWorldScenarios as proof } from '../../ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-62956-PROOF.js';

const context = { seed: 1, recorder: { event() {} } } as any;

test('handoff preserves the reported work and retry across the newer routing', async () => {
  expect(await partial[0]!.run(context)).toEqual({ ok: true });
});

test('handoff preserves work through return, circle and old saved state', async () => {
  expect(await returning[0]!.run(context)).toEqual({ ok: true });
});

test('landing repair proof runs both handoff paths', async () => {
  expect(await proof[0]!.run(context)).toEqual({ ok: true });
});
