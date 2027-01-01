// Exercise the shipped cadence world and observe the actual scheduler wait path, not the lack of a fake sleep.
import { join, resolve } from 'node:path';
import { runElanSimFile } from '../../elan-sim/run.js';
import { listTriggers, openTriggerRegistry, registerTrigger, type TriggerDecl } from '../../../loops/trigger-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAUSE-ELSEWHERE-BEEE502066-2',
  title: 'The cadence world completes without a scheduler pacing wait',
  async run(ctx) {
    const path = join(repo, 'src/ux-sim/elan-sim/scenes/trigger-registry/TRIGGER-SHARE-CADENCE.yaml');
    const original = globalThis.setTimeout;
    let pacingWaits = 0;
    // Observe real timer calls while the shipped entry runs; restore the outside clock even on failure.
    globalThis.setTimeout = ((...args: Parameters<typeof setTimeout>) => {
      if (new Error().stack?.includes('reserveStart')) pacingWaits++;
      return original(...args);
    }) as typeof setTimeout;
    let result: Awaited<ReturnType<typeof runElanSimFile>>;
    try {
      result = await runElanSimFile(path, 'trigger-registry', { repoRoot: repo, universeRoot: ctx.universeRoot });
    } finally {
      globalThis.setTimeout = original;
    }
    const receipt = result.receipt;
    ctx.recorder.event('cadence', { verdict: receipt?.verdict, ticks: receipt?.totals.ticks, pacingWaits, errors: result.errors });
    // source: src/ux-sim/elan-sim/scenes/trigger-registry/TRIGGER-SHARE-CADENCE.yaml
    const checks = receipt?.expect.map(row => ({ ...row.expect, pass: row.pass }));
    if (receipt?.verdict !== 'pass' || receipt.scene !== 'TRIGGER-SHARE-CADENCE' || receipt.totals.ticks !== 40 ||
      JSON.stringify(checks) !== JSON.stringify([
        { kind: 'acted', row: 'fleet-conductor', tick: null, pass: true },
        { kind: 'tick-stop', none: true, tick: null, pass: true },
        { kind: 'incident', none: true, tick: null, pass: true },
      ]) || pacingWaits !== 0 || result.errors.length !== 0) {
      return simWorldFailure(`cadence expected pass, 40 ticks, three passing checks and no pacing waits: ${JSON.stringify({ verdict: receipt?.verdict, ticks: receipt?.totals.ticks, checks, pacingWaits, errors: result.errors })}`);
    }
    // Pin the other admission behaviour exercised by the earlier scene (#65064).
    const db = openTriggerRegistry(join(ctx.universeRoot, 'cap'));
    try {
      const decl = (i: number): TriggerDecl => ({ graphId: `limit-${i}`, file: `graphs/triggers/limit-${i}.yaml`, owner: 'SIM-CAP', cron: '*/5 * * * *', timeZone: 'UTC', goal: { kind: 'file-mtime', path: `{stateRoot}/limit-${i}` }, goalDeadlineMin: 20, maxAttempts: 1, backoffSec: [30], cutoverAfter: 0, staleAfterMin: 20 });
      // source: graphs/policies/trigger-registry.yaml (start_rate.groups.size_warn)
      for (let i = 0; i < 30; i++) registerTrigger(db, decl(i));
      let refusal = '';
      try { registerTrigger(db, decl(30)); } catch (e) { refusal = e instanceof Error ? e.message : String(e); }
      const count = listTriggers(db).length;
      ctx.recorder.event('cap', { count, refusal });
      if (count !== 30 || !refusal.startsWith('TriggerGroupFull: SIM-CAP exceeds 30:')) return simWorldFailure(`expected 30 registered and TriggerGroupFull on 31, observed ${count}, ${refusal}`);
      return { ok: true };
    } finally { db.close(); }
  },
}];
