import { expect, test } from 'bun:test';
import { simCli } from './in-process-cli.js';

test('PR #64526 physical line retention and main ProcessEnv assertion pass together', async () => {
  const result = await simCli(['sim', 'run', 'supervisors/GOAL-LAND-REPAIR-64526-PROOF', '--cell', 'GOAL-LAND-REPAIR-64526-PROOF'], { mode: 'spawn', allowPaths: [['sim', 'run']] });
  const output = result.stdout + result.stderr;
  expect(result.exitCode, output).toBe(0);
  expect(output).toContain('GREEN supervisors:supervisors/GOAL-LAND-REPAIR-64526-PROOF');
  expect(output).toContain('pass 5/5');
}, 60000); // source: #64526
