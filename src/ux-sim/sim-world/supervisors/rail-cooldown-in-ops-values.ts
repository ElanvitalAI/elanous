import { chmodSync, mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Command } from 'commander';
import { setOpsValue } from '../../../kit/ops-values/door.js';
import { defaultConditionProbes } from '../../../loops/trigger-conditions.js';
import { registerTriggerCommands } from '../../../loops/trigger-cli.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger } from '../../../loops/trigger-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RAIL-COOLDOWN-IN-OPS-VALUES', title: 'Rail cooldown release time',
  async run(ctx) {
    const root = ctx.universeRoot, repo = resolve('.'); chmodSync(root, 0o700);
    const stamp = new Date('2030-01-01T00:00:00.000Z');
    let now = new Date('2030-01-01T00:02:00.000Z'), runs = 0;
    const key = 'rail-cooldown.yaml#cooldown_min';
    mkdirSync(join(root, 'ops-graphs'), { recursive: true });
    const done = join(root, 'ops-graphs/rail.done'); writeFileSync(done, 'done'); utimesSync(done, stamp, stamp);
    const db = openTriggerRegistry(root, repo);
    try { registerTrigger(db, readTriggerDecl('graphs/ops/rail.yaml', repo), { now: new Date('2030-01-01T00:00:00Z'), packageRoot: repo }); } finally { db.close(); }
    const set = async (value: number) => {
      const result = await setOpsValue({ key, value, by: 'OP', why: 'synthetic cooldown' }, { root: repo, stateRoot: root });
      if (!result.ok) throw new Error(JSON.stringify(result));
    };
    const emit = async () => {
      const program = new Command().exitOverride();
      registerTriggerCommands(program.command('loop'), { root: repo, stateRoot: root, now: () => now,
        probes: { ...defaultConditionProbes(), now: () => now }, launcher: null, isolate: null, hqGate: null, outcomes: {},
        runGraph: async (_decl, _input, runId) => { runs++; return { status: 'done', runId }; }, postCard: async () => 'card' });
      let output = ''; const log = console.log, error = console.error; console.log = (...args: unknown[]) => { output += args.join(' '); }; console.error = (...args: unknown[]) => { output += args.join(' '); };
      try { await program.parseAsync(['loop', 'trigger', 'emit', 'rail.now', '--data', 'why=synthetic', 'actor=OP'], { from: 'user' }); }
      finally { console.log = log; console.error = error; }
      return output;
    };
    try {
      await set(5);
      const held = await emit();
      if (!held.includes('cooldown-held') || !held.includes('2030-01-01T00:05:00.000Z') || runs !== 0)
        return simWorldFailure(`held emit: ${held}, runs=${runs}`, 'held emit must give reason and release time');
      await set(1); now = new Date('2030-01-01T00:03:00.000Z');
      const released = await emit();
      if (Number(runs) !== 1) return simWorldFailure(`next tick: ${released}, runs=${runs}`, 'changed ops value must release on next tick');
      ctx.recorder.event('rail-cooldown', { held, released, runs });
      return { ok: true };
    } catch (e) { return simWorldFailure(String(e), 'rail cooldown scene failed'); }
  },
}];
