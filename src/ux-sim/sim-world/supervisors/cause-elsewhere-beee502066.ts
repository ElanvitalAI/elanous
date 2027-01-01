// The shipped cadence world registers 90 cron triggers; a single owner cannot pass the real group admission limit.
import { join, resolve } from 'node:path';
import { runElanSimFile } from '../../elan-sim/run.js';
import { listTriggers, openTriggerRegistry, registerTrigger, type TriggerDecl } from '../../../loops/trigger-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAUSE-ELSEWHERE-BEEE502066',
  title: 'Simulated triggers respect owner group limits',
  async run(ctx) {
    const path = join(repo, 'src/ux-sim/elan-sim/scenes/trigger-registry/TRIGGER-SHARE-CADENCE.yaml');
    const result = await runElanSimFile(path, 'trigger-registry', { repoRoot: repo, universeRoot: ctx.universeRoot });
    ctx.recorder.event('cadence', { verdict: result.receipt?.verdict, reason: result.receipt?.reason, errors: result.errors });
    if (result.receipt?.verdict !== 'pass') return simWorldFailure(`cadence world expected pass, observed ${result.receipt?.verdict}: ${result.receipt?.reason ?? result.errors.join('; ')}`);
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
