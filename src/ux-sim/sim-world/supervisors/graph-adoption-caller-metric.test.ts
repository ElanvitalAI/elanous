import { expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simCli } from '../../in-process-cli.js';

test('the CLI runs the graph adoption caller metric scene', async () => {
  const root = mkdtempSync(join(tmpdir(), 'adoption-caller-sim-'));
  const result = await simCli(['--config-dir', root, 'sim', 'run', 'supervisors/GRAPH-ADOPTION-CALLER-METRIC', '--seeds', '1,2,3'], {
    mode: 'spawn', allowPaths: [['sim', 'run']], stateRoot: root, configRoot: root, timeoutMs: 120_000,
  });
  expect(result.exitCode).toBe(0);
  expect(result.stdout).toContain('GREEN supervisors:supervisors/GRAPH-ADOPTION-CALLER-METRIC');
}, 150_000);

test('the CLI runs the repair proof with the adoption door and landing tick', async () => {
  const root = mkdtempSync(join(tmpdir(), 'adoption-repair-proof-'));
  const result = await simCli(['--config-dir', root, 'sim', 'run', 'supervisors/GOAL-LAND-REPAIR-54284-PROOF', '--seeds', '1,2,3'], {
    mode: 'spawn', allowPaths: [['sim', 'run']], stateRoot: root, configRoot: root, timeoutMs: 120_000,
  });
  expect(result.exitCode).toBe(0);
  expect(result.stdout).toContain('GREEN supervisors:supervisors/GOAL-LAND-REPAIR-54284-PROOF');
}, 150_000);
