import { expect, test } from 'bun:test';
import { simCli } from './in-process-cli.js';

test('room debate and Windows commands survive the landing together', async () => {
  const result = await simCli(['sim', 'run', 'supervisors/GOAL-LAND-REPAIR-64238-PROOF', '--cell', 'GOAL-LAND-REPAIR-64238-PROOF'], { mode: 'spawn', allowPaths: [['sim', 'run']] });
  const output = result.stdout + result.stderr;
  expect(result.exitCode, output).toBe(0);
  expect(output).toContain('GREEN supervisors:supervisors/GOAL-LAND-REPAIR-64238-PROOF');
  expect(output).toContain('pass 5/5');
}, 60000);
