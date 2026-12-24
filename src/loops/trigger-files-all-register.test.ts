// supervisors/TRIGGER-FILES-ALL-REGISTER: rail's real register door over the shipped pack,
// followed by the grid's caller-driven graph in the same isolated universe.
import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Command } from 'commander';
import { registerTriggerCommands } from './trigger-cli.js';
import { listTriggers, openTriggerRegistry, readTriggerDecl, shippedTriggerFiles } from './trigger-registry.js';
import { callerDrivenRound } from '../ux-sim/sim-world/supervisors/TRIGGER-FILES-ALL-REGISTER.js';

test('supervisors/TRIGGER-FILES-ALL-REGISTER: install twice and the caller-driven graph still runs', async () => {
  const root = resolve(import.meta.dir, '../..');
  const stateRoot = mkdtempSync(join(tmpdir(), 'all-trigger-files-'));
  const prior = process.exitCode;
  const stderr = console.error;
  const errors: string[] = [];
  console.error = (...args: unknown[]) => { errors.push(args.join(' ')); };
  try {
    for (let pass = 0; pass < 2; pass++) {
      process.exitCode = 0;
      const p = new Command().exitOverride();
      registerTriggerCommands(p.command('loop'), { root, stateRoot, reconcileTabs: async () => {} });
      await p.parseAsync(['loop', 'trigger', 'register', '--update', '--json'], { from: 'user' });
      expect(Number(process.exitCode ?? 0)).toBe(0);
      expect(errors.filter(line => line.startsWith('refused graphs/triggers/'))).toEqual([]);
      const summary = JSON.parse(readFileSync(join(stateRoot, 'loops', 'trigger-register-last.json'), 'utf8'));
      expect(summary).toMatchObject({ state: 'done', rejectedRegistered: 0 });
    }
    const db = openTriggerRegistry(stateRoot, root);
    try {
      const ids = new Set(listTriggers(db).map(row => row.graphId));
      for (const file of shippedTriggerFiles(root).filter(file => file.startsWith('graphs/triggers/'))) {
        expect(ids.has(readTriggerDecl(file, root).graphId)).toBe(true);
      }
      expect(ids.has('carry-round')).toBe(false);
    } finally { db.close(); }
    expect(await callerDrivenRound()).toEqual({ over: 'the captain has ended', back: 1 });
  } finally {
    console.error = stderr;
    process.exitCode = prior ?? 0;
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 120_000);
