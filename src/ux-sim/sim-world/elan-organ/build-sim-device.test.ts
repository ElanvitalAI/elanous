import { expect, test } from 'bun:test';
import { runSimKit } from '../../simkit/run.js';
import { simWorldScenarios } from './build-sim-device.js';

test('ledger scenes have distinct globally scoped IDs', () => {
  expect(simWorldScenarios.map(scene => scene.id)).toEqual([
    'ELAN-ORGAN-RELEASE-LEDGER-DEVICE',
    'ELAN-ORGAN-BUILD-SIM-DEVICE',
  ]);
});

test('elan-organ/BUILD-SIM-DEVICE constructs its isolated ledger in both engines across five seeds', async () => {
  const result = await runSimKit({ ref: 'elan-organ/ELAN-ORGAN-BUILD-SIM-DEVICE', seeds: [1, 2, 3, 4, 5], engine: 'both', isolate: 'inline' });
  expect(result.receipt.verdict).toBe('green');
  expect(result.receipt.totals.runs).toBe(5);
  expect(result.receipt.totals.pass).toBe(5);
  for (const run of result.receipt.runs) expect(run.verdicts).toEqual({ legacy: 'pass', graph: 'pass' });
}, 120_000);
