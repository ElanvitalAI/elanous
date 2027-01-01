import { test, expect } from 'bun:test';
import { simCli } from './in-process-cli.js';

test('selected Elan and remote title proof runs through the sim CLI', async () => {
  const result = await simCli(['sim', 'run', 'supervisors/GOAL-ELAN-SIM-ELS-KEY-PROOF', '--cell', 'GOAL-ELAN-SIM-ELS-KEY-PROOF'], { mode: 'spawn', allowPaths: [['sim', 'run']], timeoutMs: 120_000 });
  expect(result.exitCode).toBe(0);
  expect(result.stdout + result.stderr).toContain('GREEN supervisors:supervisors/GOAL-ELAN-SIM-ELS-KEY-PROOF');
}, 120_000);
