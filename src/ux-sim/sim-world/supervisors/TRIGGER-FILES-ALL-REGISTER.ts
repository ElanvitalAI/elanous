import { strict as assert } from 'node:assert';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { listTriggers, openTriggerRegistry, readTriggerDecl, shippedTriggerFiles } from '../../../loops/trigger-registry.js';
import { carryOnce, type CarryBook, type CarryPorts } from '../../../kit/grid/carry.js';
import type { SimWorldScenario } from '../types.js';

/** One round of the graph a caller drives: HQ sees that the captain has ended, gives its seat back and closes the chunk. */
export async function callerDrivenRound(): Promise<{ readonly over?: string; readonly back: number }> {
  const root = mkdtempSync(join(tmpdir(), 'sim-caller-round-')), now = 1_000_000;
  const book: CarryBook = { batch: 'round', captain: 'captain', at: 'server-a', dir: '~/round', until: now + 60_000, want: 1, done: [], running: {},
    seats: [{ seat: 's1', epoch: 1, residence: 'r-1', kinds: ['subagent'], places: 1, until: now + 60_000 }],
    chunk: { batch: 'round', captain: 'captain', base: 'a'.repeat(40), places: 1, tries: 1, envelopes: [] } };
  let back = 0;
  const ports: CarryPorts = { root, now: () => now, save: () => {}, working: () => {}, alive: () => {}, put: () => true, renew: async () => book.seats, lend: async () => [],
    look: () => ({ out: [], keep: [], without: [], ended: true, quiet: 0 }), back: async seats => { back += seats.length; }, hostOf: () => null, start: () => ({ no: 'nothing starts here' }),
    bring: () => null, launch: () => ({ ok: false, detail: 'nothing starts here' }), read: () => null, keep: () => ({ ok: true }) };
  try { await carryOnce(book, ports); return { over: book.over, back }; } finally { rmSync(root, { recursive: true, force: true }); }
}

export async function triggerFilesAllRegisterScene() {
  const root = resolve(import.meta.dir, '../../../..');
  const stateRoot = mkdtempSync(join(tmpdir(), 'sim-trigger-files-'));
  try {
    // Enumerate the shipped directory independently of the registration discovery function.
    const files = readdirSync(join(root, 'graphs/triggers'), { withFileTypes: true })
      // Recipes and rhythm tables are runner configuration, not trigger graphs.
      .filter(entry => entry.isFile() && /\.ya?ml$/.test(entry.name) && entry.name !== 'recipes.yaml' && !entry.name.endsWith('.rhythm.yaml'))
      .map(entry => `graphs/triggers/${entry.name}`).sort();
    assert.ok(files.length > 0, 'the shipped trigger directory must not be empty');
    assert.deepEqual(shippedTriggerFiles(root).filter(file => file.startsWith('graphs/triggers/')).sort(), files);

    // Separate processes keep process.exitCode and output isolated from the world runner.
    const script = `
      import { Command } from 'commander';
      import { registerTriggerCommands } from './src/loops/trigger-cli.ts';
      const p = new Command().exitOverride();
      registerTriggerCommands(p.command('loop'), { root: process.cwd(), stateRoot: process.env.SIM_TRIGGER_STATE, reconcileTabs: async () => {} });
      await p.parseAsync(['loop', 'trigger', 'register', '--update', '--json'], { from: 'user' });
    `;
    for (let pass = 0; pass < 2; pass++) {
      const child = Bun.spawn([process.execPath, '-e', script], {
        cwd: root, env: { ...process.env, SIM_TRIGGER_STATE: stateRoot }, stdout: 'ignore', stderr: 'pipe',
      });
      const stderr = new Response(child.stderr).text();
      const status = await child.exited;
      assert.equal(status, 0, `registration pass ${pass + 1}: ${await stderr}`);
      const summary = JSON.parse(readFileSync(join(stateRoot, 'loops', 'trigger-register-last.json'), 'utf8'));
      assert.equal(summary.state, 'done');
      assert.equal(summary.rejectedRegistered, 0);
    }

    const db = openTriggerRegistry(stateRoot, root);
    try {
      const ids = new Set(listTriggers(db).map(row => row.graphId));
      for (const file of files) assert.ok(ids.has(readTriggerDecl(file, root).graphId), `not registered: ${file}`);
      assert.equal(ids.has('carry-round'), false);
    } finally { db.close(); }

    assert.deepEqual(await callerDrivenRound(), { over: 'the captain has ended', back: 1 });
    return { ok: true } as const;
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'TRIGGER-FILES-ALL-REGISTER', title: 'Shipped trigger registration and caller-driven graph', run: triggerFilesAllRegisterScene },
];
