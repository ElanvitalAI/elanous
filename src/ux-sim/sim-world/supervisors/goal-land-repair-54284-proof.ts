import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { adoptionCellGate, adoptionTick, latestAdoption, loadGraphAdoptionPolicy } from '../../../kit/ops-work/adoption.js';
import { tickLand } from '../../../land-graph/land-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-54284-PROOF',
  title: 'Legacy adoption observation and same-head landing tick',
  async run(ctx) {
    const now = new Date('2026-12-11T01:00:00Z');
    const policy = loadGraphAdoptionPolicy();
    const dir = join(ctx.universeRoot, 'ops-graphs');
    mkdirSync(dir, { recursive: true });
    const ledgerPath = join(dir, 'adoption.jsonl');
    const stampPath = join(dir, 'adoption.stamp');
    const graphFile = 'graphs/ops/direct-land.yaml';
    const row = { at: '2026-12-11T00:00:00Z', graphId: basename(graphFile, '.yaml'), file: graphFile, owner: 'TRAIN-MANAGER', windowH: 24, runs: 1, okRuns: 1, ledgerRuns: 1, legacyCalls: 0, legacySources: [], registered: false, lastRunAt: '2026-12-11T00:00:00Z' };
    const cell = { id: 'DIRECT-LAND', title: 'adoption: direct land', evidence: 'effect-after: calls 1', contract: { adoption: {
      graph: row.file, sim: { ref: 'supervisors/REPLAY', replay: 'ledger', diff_zero: true },
      callers: [{ id: 'train', cell: 'TRAIN', file: 'train.ts' }], live: { window_h: 24, min_rows: 1, legacy_calls: 0, effect: { metric: 'calls', before: 0 } }, rollback: 'policy' } } };
    writeFileSync(ledgerPath, JSON.stringify(row) + '\n');
    writeFileSync(join(dir, 'direct-land.jsonl'), JSON.stringify({ at: '2026-12-11T00:00:00Z', runId: 'r1', outcome: 'ok' }) + '\n');
    writeFileSync(stampPath, now.toISOString());
    const tick = adoptionTick({ entries: [], declaredAt: () => null, runs: () => ({ runs: 0, okRuns: 0, lastRunAt: null }), legacy: () => ({ count: 0, sources: [] }), registered: () => false, policy, now }, {
      ledgerPath, stampPath, openKeys: () => [], raise: () => 'opened', resolve: () => {},
    });
    const measured = latestAdoption(ledgerPath, 'direct-land');
    if (!tick.skipped || measured?.ledgerRuns !== 1 || measured.ledgerRows !== 1 || readFileSync(ledgerPath, 'utf8') !== JSON.stringify(row) + '\n' || adoptionCellGate(cell, id => latestAdoption(ledgerPath, id), policy, now).need !== 'met') return simWorldFailure('legacy observation must be measured without waiting for the stamped daily tick');

    const head = 'a'.repeat(40);
    const pr = { number: 54284, head, base: 'main', draft: false, state: 'OPEN' as const, title: 'repair', author: 'TC', files: ['src/kit/ops-work/adoption.ts'] };
    const receipt = { dir: `/r/54284-${head.slice(0, 12)}-sim`, head, host: 'sim', focused: ['src/kit/ops-work/adoption.sim.test.ts'], rawDir: '/raw', contractScenes: 'green' as const };
    const runLand = async (receiptHead: string, state: string) => {
      const landed: number[] = [];
      const result = await tickLand({
        now: () => now, stateRoot: join(ctx.universeRoot, state), mode: 'live', synthetic: true, slots: 1,
        listPrs: async () => [pr], prNow: async () => pr, receipt: () => ({ ...receipt, head: receiptHead }),
        olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
        land: async p => { landed.push(p.number); return { rc: 0, text: '' }; }, post: () => {}, record: () => {},
      });
      return { landed, result };
    };
    const same = await runLand(head, 'land-same');
    if (!same.result.landed.includes(pr.number) || !same.landed.includes(pr.number)) return simWorldFailure(`same-head simulated receipt did not reach the land port: ${JSON.stringify(same.result.decisions)}`);
    const stale = await runLand('b'.repeat(40), 'land-stale');
    if (stale.landed.length || stale.result.landed.length || !stale.result.decisions.some(d => d.cls === 'no-receipt')) return simWorldFailure(`a receipt for another head must not land: ${JSON.stringify(stale.result.decisions)}`);
    ctx.recorder.event('repair.54284', { legacyAccepted: true, dailyTickSkipped: true, simulatedHead: head, landed: same.result.landed, staleRejected: true });
    return { ok: true };
  },
}];
