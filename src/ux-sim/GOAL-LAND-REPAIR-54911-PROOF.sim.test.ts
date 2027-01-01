import { test, expect } from 'bun:test';
import { simCli } from './in-process-cli.js';

test('ELS repair proof runs through the sim CLI', async () => {
  const result = await simCli(['sim', 'run', 'supervisors/GOAL-LAND-REPAIR-54911-PROOF', '--cell', 'GOAL-LAND-REPAIR-54911-PROOF'], { mode: 'spawn', allowPaths: [['sim', 'run']], timeoutMs: 120_000 });
  expect(result.exitCode).toBe(0);
  expect(result.stdout + result.stderr).toContain('GREEN supervisors:supervisors/GOAL-LAND-REPAIR-54911-PROOF');
}, 120_000);
