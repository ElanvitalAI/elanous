import { expect, test } from 'bun:test';
import { fleetUniverseCase } from '../../ux-sim/sim-world/fleet/remote-child-test-universe-6.js';
import { fleetBatchCommand } from './remote-fleet-batch.js';

test('a remote test batch starts with the inherited tree and isolated state', () => {
  const command = fleetBatchCommand({
    universe: { stamp: { kind: 'test', headSha: 'a'.repeat(40), baseSha: 'a'.repeat(40),
      patchHash: null, patchBytes: 0, configDirId: 'fixture', stateRootName: 'rtu-test-fixture' }, patch: null },
    workDir: '/fixture/batch', runId: 'fixture',
  });
  expect(command.slice(0, 4)).toEqual(['bun', '$TREE/bin/elanous.mjs', '--config-dir', '$STATE']);
});

for (const kind of ['test', 'sim', 'prod'] as const) {
  for (const size of [0, 3, 128]) {
    test(`${kind} parent dispatches ${size} goals and reconciles every child record`, () => {
      fleetUniverseCase(kind, size, () => {});
    }, 20_000);
  }
}
