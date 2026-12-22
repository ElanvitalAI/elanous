import { AssertionError, strict as assert } from 'node:assert';
import { loadChaosCatalog } from '../../../kit/chaos-drill/catalog.js';
import { drillLedgerPath, readDrillLedger, runDrill } from '../../../kit/chaos-drill/executor.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  ['GOAL-IMMUNE-SPOT-OSCILLATION-ANTIGEN-PROOF', 'scheduled'],
  ['IMMUNE-SPOT-OSCILLATION-DUPLICATE', 'duplicate'],
  ['IMMUNE-SPOT-OSCILLATION-STALE', 'stale'],
].map(([id, mode]) => ({
  id: id!, title: `Spot oscillation antigen: ${mode}`,
  async run(ctx) {
    try {
      const catalog = loadChaosCatalog();
      const result = await runDrill(catalog, 'fleet.spot-oscillation', {
        universe: 'test', root: ctx.universeRoot, now: new Date('2026-12-20T12:00:00Z'), overrides: { case: mode },
      });
      assert.equal(result.verdict, 'PASS', result.lastNote);
      assert.equal(result.antigen, 'fleet.spot-oscillation');
      assert.equal(result.healedBy, 'GUARDIAN');
      assert.equal(result.reinject?.mttrMin, result.mttrMin, 'Reinjection must also converge');
      const rows = readDrillLedger(drillLedgerPath(ctx.universeRoot, catalog));
      assert.deepEqual(rows.filter(r => r.phase === 'heal').map(r => r.by), ['GUARDIAN', 'GUARDIAN']);
      assert.ok(rows.filter(r => r.phase === 'heal').every(r => String(r.note).includes('launches=1')));
      ctx.recorder.event('immune.spot-oscillation', { mode, ...result });
      return { ok: true };
    } catch (error) {
      if (error instanceof AssertionError) return simWorldFailure(error.message);
      throw error;
    }
  },
}));
