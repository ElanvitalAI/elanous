import { readFileSync } from 'node:fs';
import { writeClamp, readClamps } from '../../../kit/res-organs/index.js';
import { observeFederationHealth, recoverFederationHealth } from '../../../kit/fed-health-sweep/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'IMMUNE-STALE-CLAMP-HEAL',
  title: 'Stale stage clamp is pruned once',
  async run(ctx) {
    const now = new Date('2026-12-22T12:00:00Z');
    writeClamp(ctx.universeRoot, { stage: 'test', current: 4, step: 1, untilMs: +now - 1, at: '2026-12-21T12:00:00.000Z', why: 'Synthetic pressure' }, +now - 86_400_000);
    const observed = observeFederationHealth(ctx.universeRoot, now);
    const recovery = recoverFederationHealth(ctx.universeRoot, observed, 'execute-recover', now);
    const applied = recovery.actions.filter(a => a.action === 'prune-stage-clamp' && a.outcome === 'applied');
    const after = observeFederationHealth(ctx.universeRoot, now);
    const ledger = readFileSync(recovery.ledgerPath, 'utf8');
    if (observed.staleClampCount !== 1 || applied.length !== 1 || applied[0]?.target !== 'test' || readClamps(ctx.universeRoot).length !== 0 || after.staleClampCount !== 0 || !ledger.includes('prune-stage-clamp:test:applied')) {
      return simWorldFailure('stale-clamp treatment mismatch', JSON.stringify({ observed: observed.staleClampCount, applied, remaining: readClamps(ctx.universeRoot), after: after.staleClampCount }));
    }
    return { ok: true };
  },
}];
