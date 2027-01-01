import { expect, test } from 'bun:test';
import { simCli } from './in-process-cli.js';

test('app generation preserves JSON validation and value protection together', async () => {
  const result = await simCli(['sim', 'run', 'supervisors/GOAL-LAND-REPAIR-63234-PROOF', '--cell', 'GOAL-LAND-REPAIR-63234-PROOF'], { mode: 'spawn', allowPaths: [['sim', 'run']] });
  const output = result.stdout + result.stderr;
  expect(result.exitCode, output).toBe(0);
  expect(output).toContain('GREEN supervisors:supervisors/GOAL-LAND-REPAIR-63234-PROOF');
}, 60000);
