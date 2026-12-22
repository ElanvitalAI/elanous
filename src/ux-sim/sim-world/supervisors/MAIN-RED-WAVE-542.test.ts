import { expect, test } from 'bun:test';
import { runSimKit } from '../../simkit/run.js';

test('healTick fences closure on observation revision', async () => {
  const result = await runSimKit({ ref: 'supervisors/MAIN-RED-WAVE-542', seeds: [1], engine: 'both', isolate: 'inline' });
  expect(result.receipt.totals.runs).toBe(1);
  expect(result.receipt.verdict).toBe('green');
  expect(result.receipt.totals.pass).toBe(result.receipt.totals.runs);
}, 120_000);
