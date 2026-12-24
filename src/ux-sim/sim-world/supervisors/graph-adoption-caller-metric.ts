import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { adoptionCellGate, latestAdoption, liveRuns, loadGraphAdoptionPolicy } from '../../../kit/ops-work/adoption.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GRAPH-ADOPTION-CALLER-METRIC',
  title: 'The conversion door requires measured counts and ledger runs',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'ops-graphs'); mkdirSync(dir, { recursive: true });
    const path = join(dir, 'adoption.jsonl');
    const policy = loadGraphAdoptionPolicy();
    const cell = { id: 'DIRECT-LAND', title: 'adoption: direct land', evidence: 'effect-after: calls 1', contract: { adoption: {
      graph: 'graphs/ops/direct-land.yaml', sim: { ref: 'supervisors/REPLAY', replay: 'ledger', diff_zero: true },
      callers: [{ id: 'train', cell: 'TRAIN', file: 'train.ts' }], live: { window_h: 24, min_rows: 1, legacy_calls: 0, effect: { metric: 'calls', before: 0 } }, rollback: 'policy' } } };
    const graphId = 'direct-land';
    const row = { at: '2026-12-11T00:00:00Z', graphId, file: 'graphs/ops/direct-land.yaml', owner: 'TRAIN-MANAGER', windowH: 24, runs: 1, okRuns: 1, ledgerRuns: 1, ledgerRows: 1, legacyCalls: 0, legacySources: [], registered: false, lastRunAt: '2026-12-11T00:00:00Z' };
    const verdict = (change: object) => { writeFileSync(path, JSON.stringify({ ...row, ...change }) + '\n'); return adoptionCellGate(cell, id => latestAdoption(path, id), policy, new Date('2026-12-11T01:00:00Z')).need; };
    if (verdict({}) !== 'met') return simWorldFailure('measured zero and a ledger run must pass');
    if (verdict({ legacyCalls: 1 }) !== 'missing') return simWorldFailure('legacy calls must prevent closure');
    if (verdict({ legacyCalls: null }) !== 'missing') return simWorldFailure('unknown legacy count must prevent closure');
    if (verdict({ ledgerRuns: 0 }) !== 'missing') return simWorldFailure('missing ledger runs must prevent closure');
    const graphLedger = join(dir, `${graphId}.jsonl`);
    writeFileSync(graphLedger, '{"at":"2026-12-11T00:00:00Z","runId":"a","outcome":"ok"}\n{"at":"2026-12-11T00:01:00Z","runId":"a","outcome":"ok"}\n');
    if (liveRuns(ctx.universeRoot, graphId, new Date('2026-12-10T00:00:00Z')).ledgerRows !== 2) return simWorldFailure('live ledger rows must be counted, not runs');
    writeFileSync(graphLedger, '{broken\n');
    if (liveRuns(ctx.universeRoot, graphId, new Date('2026-12-10T00:00:00Z')).ledgerRows !== null) return simWorldFailure('broken ledger must be unknown');
    ctx.recorder.event('adoption.door', { checked: 6 });
    return { ok: true };
  },
}];
