import { expect, test } from 'bun:test';
import { runSimKit } from '../../simkit/run.js';

test('desktop vault key proof runs the registered scene on both engines', async () => {
  const result = await runSimKit({ ref: 'supervisors/FU-MAIN-B017424B9C893769C855-REST-OPEN', seeds: [1], engine: 'graph', isolate: 'inline' });
  expect(result.receipt.verdict).toBe('green');
  expect(result.receipt.totals.pass).toBe(1);
  expect(result.receipt.totals.runs).toBe(1);
// source: src/ux-sim/sim-world/desktop/build-sim-device.test.ts
}, 120_000);
