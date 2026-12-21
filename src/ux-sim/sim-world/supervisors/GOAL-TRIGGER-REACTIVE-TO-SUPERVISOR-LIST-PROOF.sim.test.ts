import { test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exerciseRegistry } from './GOAL-TRIGGER-REACTIVE-TO-SUPERVISOR-LIST-PROOF.js';

test('GOAL-TRIGGER-REACTIVE-TO-SUPERVISOR-LIST-PROOF', async () => {
  const root = mkdtempSync(join(tmpdir(), 'supervisor-list-'));
  try { await exerciseRegistry(root); }
  finally { rmSync(root, { recursive: true, force: true }); }
});

import { Command } from 'commander';
import { expect } from 'bun:test';
import { registerTriggerCommands } from '../../../loops/trigger-cli.js';

test('list --groups returns nonzero for a pre-cap registry', async () => {
  const root = mkdtempSync(join(tmpdir(), 'group-exit-'));
  const prior = process.exitCode;
  try {
    await exerciseRegistry(root);
    const cli = new Command().exitOverride();
    registerTriggerCommands(cli.command('loop'), { stateRoot: root });
    process.exitCode = 0;
    await cli.parseAsync(['loop', 'trigger', 'list', '--groups', '--json'], { from: 'user' });
    expect(process.exitCode).toBe(1);
  } finally {
    process.exitCode = prior ?? 0;
    rmSync(root, { recursive: true, force: true });
  }
});
