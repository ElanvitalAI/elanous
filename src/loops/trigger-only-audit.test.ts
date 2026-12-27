import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerTriggerCommands } from './trigger-cli.js';

test('a single-row tick reports its declaration audit as deferred, not clean', async () => {
  const root = mkdtempSync(join(tmpdir(), 'trigger-only-audit-'));
  const lines: string[] = [];
  const original = console.log;
  console.log = (...args: unknown[]) => { lines.push(args.map(String).join(' ')); };
  try {
    const command = new Command().exitOverride();
    registerTriggerCommands(command.command('loop'), {
      root, stateRoot: join(root, 'state'), launcher: null, hqGate: null, isolate: null, outcomes: {},
      now: () => new Date('2026-12-08T09:00:30Z'),
      runGraph: async (_decl, _input, runId) => ({ status: 'done', runId }),
      postCard: async () => 'card',
    });
    await command.parseAsync(['loop', 'trigger', 'tick', '--only', 'missing'], { from: 'user' });
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]!)).toMatchObject({ anomalies: null, anomalyAudit: 'deferred to full tick' });
  } finally {
    console.log = original;
    rmSync(root, { recursive: true, force: true });
  }
});
