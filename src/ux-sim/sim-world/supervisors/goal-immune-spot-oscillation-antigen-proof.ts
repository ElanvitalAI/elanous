import { AssertionError, strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadChaosCatalog } from '../../../kit/chaos-drill/catalog.js';
import { drillLedgerPath, readDrillLedger, runDrill } from '../../../kit/chaos-drill/executor.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { proofOnly, type ProofFacts } from '../../../land-graph/train/proof-only.js';
import { landOwned } from '../../../land-graph/train/system-share.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  ['GOAL-IMMUNE-SPOT-OSCILLATION-ANTIGEN-PROOF', 'scheduled'],
  ['GOAL-LAND-REPAIR-59282-PROOF', 'scheduled'],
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
      if (mode === 'scheduled') {
        // Each trace gets its own universe: the executor deliberately reinjects,
        // so one treatment per pass means two heal rows, not one overall.
        for (const trace of [
          { part: 'C1/U1', history: [0, 1, 0, 1, 0], count: 1 },
          { part: 'E1', history: [0, 1, 0], count: 0 },
          { part: 'E1-flat', history: [0, 1, 1, 0, 1], count: 0 },
        ]) {
          const root = join(ctx.universeRoot, `history-${trace.part}`);
          const historyResult = await runDrill(catalog, 'fleet.spot-oscillation', {
            universe: 'test', root, now: new Date('2026-12-20T12:00:00Z'),
            overrides: { case: 'history', history: trace.history },
          });
          const historyRows = readDrillLedger(drillLedgerPath(root, catalog));
          const heals = historyRows.filter(r => r.phase === 'heal');
          const detections = historyRows.filter(r => r.phase === 'detect');
          assert.equal(heals.length, trace.count * 2, `${trace.part}: expected ${trace.count} treatment per pass, observed ${heals.length} across two passes; ${historyResult.lastNote}`);
          assert.equal(detections.length, trace.count * 2, `${trace.part}: expected ${trace.count} detection per pass, observed ${detections.length} across two passes; ${historyResult.lastNote}`);
          assert.equal(historyResult.detectedBy, trace.count ? 'GUARDIAN' : null, `${trace.part}: detection owner`);
          assert.equal(historyResult.healedBy, trace.count ? 'GUARDIAN' : null, `${trace.part}: treatment owner`);
          assert.ok(heals.every(r => r.by === 'GUARDIAN' && String(r.note).includes('launches=1')), `${trace.part}: each treatment must launch exactly once`);
        }
      }
      if (mode === 'scheduled') {
        const policy = parseLandTrainPolicy(readFileSync(resolve(import.meta.dir, '../../../../graphs/policies/land-train.yaml'), 'utf8'));
        const cell = 'IMMUNE-SPOT-OSCILLATION-ANTIGEN';
        const prFiles = [
          { path: 'src/ux-sim/sim-world/supervisors/goal-immune-spot-oscillation-antigen-proof.test.ts', removed: '0' },
          { path: 'src/ux-sim/sim-world/supervisors/goal-immune-spot-oscillation-antigen-proof.ts', removed: '0' },
          { path: 'src/ux-sim/worlds/expect/supervisors/goal-immune-spot-oscillation-antigen-proof.json', removed: '0' },
          { path: 'src/ux-sim/worlds/packs/supervisors/goal-immune-spot-oscillation-antigen-proof.yaml', removed: '0' },
        ];
        const baseFacts: Omit<ProofFacts, 'body'> = {
          ...policy.proofOnly!,
          kinds: policy.systemLands!.kinds,
          names: [cell],
          cells: [{ id: cell, kind: 'code', owner: 'GUARDIAN' }],
        };
        const expectedRefusal = `proof only: ${cell} asks for a repair and this changes no product line. Add it, or write «Changes: tests only — <why>» in the body.`;
        const refused = proofOnly(prFiles, { ...baseFacts, body: `Cell: ${cell}` });
        assert.equal(refused?.cell, cell);
        assert.equal(refused?.reason, expectedRefusal);
        const repairedBody = 'Changes: tests only — adds focused spot oscillation antigen evidence without changing product behavior.';
        assert.equal(proofOnly(prFiles, { ...baseFacts, body: repairedBody }), null);

        let landCalls = 0;
        const ports = (body: string) => ({
          ledger: () => {},
          systemSharePct: () => 100,
          unnamedKinds: () => [],
          landsLeft: () => 1,
          headVerdict: (): 'green' => 'green',
          proofOnly: () => proofOnly(prFiles, { ...baseFacts, body }),
          land: async () => { landCalls++; return { landed: true, detail: 'merged' }; },
        });
        const oldHead = 'de9d7322762170b834fb3ffb4d722f6f2b6dcaa9';
        const repairedHead = '08b77ade2591c81c5a7245e484ee83ed6820628d';
        const oldLand = await landOwned(ports(`Cell: ${cell}`), { pr: 59282, head: oldHead } as never, { checks: 'fast', head: oldHead } as never);
        const newLand = await landOwned(ports(repairedBody), { pr: 59282, head: repairedHead } as never, { checks: 'fast', head: repairedHead } as never);
        assert.equal(oldLand.landed, false);
        assert.equal(newLand.landed, true);
        assert.equal(landCalls, 1);
        ctx.recorder.event('land-repair-59282', {
          pr: 59282, oldRefused: oldLand.detail, repairedLanded: newLand.landed, landCalls,
          bodyLine: repairedBody,
        });
      }
      ctx.recorder.event('immune.spot-oscillation', { mode, ...result });
      return { ok: true };
    } catch (error) {
      if (error instanceof AssertionError) return simWorldFailure(error.message);
      throw error;
    }
  },
}));
