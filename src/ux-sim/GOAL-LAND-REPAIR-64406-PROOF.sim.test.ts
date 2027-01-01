import { expect, test } from 'bun:test';
import { simCli } from './in-process-cli.js';

test('PR #64406 guest-day repair proof passes without case collision', async () => {
  const result = await simCli(['sim', 'run', 'supervisors/GOAL-LAND-REPAIR-64406-PROOF', '--cell', 'GOAL-LAND-REPAIR-64406-PROOF'], { mode: 'spawn', allowPaths: [['sim', 'run']] });
  const output = result.stdout + result.stderr;
  expect(result.exitCode, output).toBe(0);
  expect(output).toContain('GREEN supervisors:supervisors/GOAL-LAND-REPAIR-64406-PROOF');
  expect(output).toContain('pass 5/5');
}, 60000);
