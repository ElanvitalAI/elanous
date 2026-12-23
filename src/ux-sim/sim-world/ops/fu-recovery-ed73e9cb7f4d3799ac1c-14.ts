import { strict as assert } from 'node:assert';
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Command } from 'commander';
import { runCeoTick } from '../../../kit/op-mandate/live.js';
import { sweepOpRevival } from '../../../kit/op-mandate/nexus-watch.js';
import { registerTriggerCommands } from '../../../loops/trigger-cli.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger } from '../../../loops/trigger-registry.js';
import { acquireTickLock, tickGuardPolicy } from '../../../loops/trigger-tick-guard.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-RECOVERY-ED73E9CB7F4D3799AC1C-14',
  title: 'OP resumes its CEO ledger while another registry pass holds the lock',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'state');
    mkdirSync(join(root, 'loop-logs'), { recursive: true, mode: 0o700 });
    const repo = resolve(import.meta.dir, '../../../..');
    const now = new Date('2026-12-21T07:35:00Z');
    const last = new Date('2026-12-21T07:03:27.234Z');
    const dir = join(root, 'elan/organs/op');
    const ledger = join(dir, 'ceo-ticks.jsonl');
    mkdirSync(dir, { recursive: true });
    writeFileSync(ledger, '');
    utimesSync(ledger, last, last);
    const db = openTriggerRegistry(root);
    try {
      registerTrigger(db, readTriggerDecl('graphs/triggers/op-ceo-tick.yaml', repo), { now: last });
    } finally { db.close(); }

    const proc = { startMs: () => now.getTime(), command: () => 'eln loop trigger tick', kill: () => assert.fail('live holder'), toleranceMs: 0 };
    const lock = acquireTickLock(root, { now, proc, policy: tickGuardPolicy(),
      self: { pid: 123, pidStartedAt: now.toISOString(), at: now.toISOString() } });
    assert.ok(lock.acquired);
    const fired: string[] = [];
    try {
      const spawn = async (command: string) => {
        // The live watch quotes each argument as JSON. Replace only the process boundary.
        const args = Array.from(command.matchAll(/"(?:[^"\\]|\\.)*"/g), m => JSON.parse(m[0]) as string).slice(1);
        const cli = new Command().exitOverride();
        registerTriggerCommands(cli.command('loop'), {
          stateRoot: root, root: repo, now: () => now, tickLockProcess: proc, hqGate: null, isolate: null,
          postCard: async () => 'sim-card',
          runGraph: async (_, input, runId) => {
            fired.push(input.graphId);
            await runCeoTick({ root, nowMs: now.getTime(), version: '0.4.23',
              ports: { fedKpi: () => null, loadPerCpu: () => 0 }, door: () => ({ rc: 0, out: '' }) });
            utimesSync(ledger, now, now);
            return { status: 'done', runId };
          },
        });
        await cli.parseAsync(args, { from: 'user' });
        return { code: Number(process.exitCode ?? 0) };
      };
      const first = await sweepOpRevival({ stateRoot: root, now, spawn });
      ctx.recorder.event('op-restart', { ...first, fired });
      assert.equal(first.status, 'restarted');
      assert.deepEqual(fired, ['op-ceo-tick']);
      assert.equal(JSON.parse(readFileSync(ledger, 'utf8')).at, '2026-12-21T07:35:00.000Z');
      const next = await sweepOpRevival({ stateRoot: root, now: new Date('2026-12-21T07:40:00Z'), spawn });
      assert.equal(next.status, 'recovered');
      assert.equal(fired.length, 1);
      ctx.recorder.event('op-recovered', { ...next });
      return { ok: true };
    } finally { lock.release(); }
  },
}];
