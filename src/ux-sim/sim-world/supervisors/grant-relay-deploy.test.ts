import { expect, test } from 'bun:test';
import { Command } from 'commander';
import { simCli } from '../../in-process-cli.js';
import { registerGrantCommands } from '../../../kit/compute-grant/cli.js';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { parse } from 'yaml';
import { COMPUTE_GRANT_POLICY_PATH, parseGrantPolicy } from '../../../kit/compute-grant/policy.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './grant-relay-deploy.js';
import type { SimWorldScenarioContext } from '../types.js';

test('scene invokes deploy and the tree CLI against an isolated relay', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'grant-relay-deploy-'));
  try {
    const ctx = { universeRoot, recorder: { event: () => {} } } as unknown as SimWorldScenarioContext;
    const outcome = await simWorldScenarios[0]!.run(ctx);
    if (!outcome.ok) throw new Error(`${outcome.reason}: ${outcome.diff}`);
    expect(outcome).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, parseGrantPolicy(parse(readFileSync(COMPUTE_GRANT_POLICY_PATH, 'utf8'))).files.timeoutMs);

test('tree CLI exposes grant deploy', async () => {
  const result = await simCli(['grant', '--help'], { mode: 'spawn', allowPaths: [['grant']] });
  if (result.exitCode !== 0) throw new Error(result.stderr);
  expect(result.stdout).toContain('deploy');
});

test('existing grant serve remains registered', () => {
  const root = new Command();
  registerGrantCommands(root);
  const grant = root.commands.find((command) => command.name() === 'grant');
  expect(grant?.commands.map((command) => command.name())).toContain('serve');
});

test('grant registers deploy', () => {
  const root = new Command();
  registerGrantCommands(root);
  const grant = root.commands.find((command) => command.name() === 'grant');
  expect(grant?.commands.map((command) => command.name())).toContain('deploy');
});
