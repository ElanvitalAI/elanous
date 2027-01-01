// ELAN-SWEEP-MACROPHAGE-BREACH-NO-ACTION-C1 — MACROPHAGE breach-no-action is 0 in elan sim patrol
import { runMacrophageBreach } from '../../elan-sim/scenes/macrophage/breach-no-action.js';
import { ledgerPaths, readRows } from '../../elan-sim/sweep/findings.js';
import { loadSweepPolicy } from '../../elan-sim/sweep/policy.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'ELAN-SWEEP-MACROPHAGE-BREACH-NO-ACTION-C1',
    title: 'MACROPHAGE breach-no-action is 0 in elan sim patrol',
    async run(ctx) {
      const error = await runMacrophageBreach(ctx.universeRoot);
      if (error) return simWorldFailure(error);
      const policy = loadSweepPolicy();
      const rows = readRows(ledgerPaths(ctx.universeRoot, policy).findings);
      const breachNoActionRows = rows.filter(row => row.key === 'MACROPHAGE|breach-no-action');
      if (breachNoActionRows.length !== 0) {
        return simWorldFailure(`expected 0 MACROPHAGE|breach-no-action rows, got ${breachNoActionRows.length}`);
      }
      ctx.recorder.event('patrol-checked', { breachNoActionCount: breachNoActionRows.length });
      return { ok: true };
    },
  },
];
