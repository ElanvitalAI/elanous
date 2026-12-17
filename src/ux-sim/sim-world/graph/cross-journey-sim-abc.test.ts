import { expect, test } from 'bun:test';
import { resolve } from 'node:path';

test('ux-sim runs the registered cross-journey scene and reports its verdict', async () => {
  const cli = resolve(import.meta.dir, '../../../../scripts/ux-sim.ts');
  const run = Bun.spawnSync([process.execPath, cli, 'sim', 'graph/CROSS-JOURNEY-SIM-ABC']);
  expect(run.exitCode, run.stdout.toString() || run.stderr.toString()).toBe(0);
  const receipt = JSON.parse(run.stdout.toString());
  expect(receipt.verdict).toBe('green');
  expect(receipt.scenes).toEqual(['CROSS-JOURNEY-SIM-ABC']);
  expect(receipt.totals).toMatchObject({ runs: 5, pass: 5, failures: 0 });
}, 120_000);
