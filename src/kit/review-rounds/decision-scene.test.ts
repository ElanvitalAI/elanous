import { expect, test } from 'bun:test';
import { runDecisionScene } from '../../ux-sim/sim-world/supervisors/review-ignores-op-decision-ledger.js';
test('OP decision scene through live review entry', async () => {
  expect(await runDecisionScene()).toEqual({ ok: true });
});
