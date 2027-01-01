import { expect, test } from 'bun:test';
import { simCli } from './in-process-cli.js';

test('the room debate proof runs through its registered supervisor scene', async () => {
  const result = await simCli(['sim', 'run', 'supervisors/REBUILD-PR-64295-PROOF', '--cell', 'REBUILD-PR-64295-PROOF'], { mode: 'spawn', allowPaths: [['sim', 'run']] });
  const output = result.stdout + result.stderr;
  expect(result.exitCode, output).toBe(0);
  expect(output).toContain('GREEN supervisors:supervisors/REBUILD-PR-64295-PROOF');
  expect(output).toContain('pass 5/5');
}, 60000);
