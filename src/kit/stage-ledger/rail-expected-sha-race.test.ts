import { expect, test } from 'bun:test';
import { tmpdir } from 'node:os';
import { replay } from '../../ux-sim/sim-world/supervisors/GOAL-RAIL-EXPECTED-SHA-RACE-PROOF.js';
test('rail accepts descendant and exact installs, rejects older and empty', async () => {
  expect(await replay(tmpdir())).toEqual({ descendant: true, older: false, empty: false, exact: true });
});
