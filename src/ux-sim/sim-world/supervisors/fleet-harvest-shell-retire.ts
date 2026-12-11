import { mkdirSync, writeFileSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { adoptionCellGate, latestAdoption, loadGraphAdoptionPolicy, type AdoptionObserved } from '../../../kit/ops-work/adoption.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-HARVEST-SHELL-RETIRE',
  title: 'Harvest conversion gate observes the adoption ledger',
  async run(ctx) {
    const policy = loadGraphAdoptionPolicy();
    const now = new Date('2026-12-11T00:00:00Z');
    const path = policy.detect.ledger.replaceAll('{stateRoot}', ctx.universeRoot);
    mkdirSync(dirname(path), { recursive: true });
    const cell = { id: 'FLEET-HARVEST-SHELL-RETIRE', title: '전환: 수확 셸', evidence: 'effect-after: accepted', contract: { adoption: {
      graph: 'graphs/ops/fleet-conductor.yaml', sim: { ref: 'supervisors/FLEET-HARVEST-SHELL-RETIRE', replay: 'replay.jsonl', diff_zero: true },
      callers: [{ id: 'harvest', cell: 'HARVEST-CALLER', file: 'caller' }],
      live: { window_h: policy.cells.live.windowH, min_rows: policy.cells.live.minRows, legacy_calls: policy.cells.live.legacyCalls, effect: { metric: 'intake', before: 'manual' } }, rollback: 'restore caller',
    } } };
    const row: AdoptionObserved = { at: now.toISOString(), graphId: basename(cell.contract.adoption.graph, '.yaml'), file: cell.contract.adoption.graph, owner: 'OP', registered: true, lastRunAt: now.toISOString(), windowH: policy.cells.live.windowH, runs: policy.cells.live.minRows, okRuns: policy.cells.live.minRows, legacyCalls: policy.cells.live.legacyCalls, legacySources: [] };
    const check = (value: AdoptionObserved) => {
      writeFileSync(path, JSON.stringify(value) + '\n');
      return adoptionCellGate(cell, id => latestAdoption(path, id), policy, now);
    };
    const met = check(row);
    const noRuns = check({ ...row, runs: 0 });
    const legacy = check({ ...row, legacyCalls: policy.cells.live.legacyCalls + 1 });
    const wide = check({ ...row, windowH: policy.cells.live.windowH * 2 });
    ctx.recorder.event('adoption.gate', { met, noRuns, legacy, wide });
    if (met.need !== 'met' || noRuns.need !== 'missing' || !noRuns.why.includes('실제 런 부족') || legacy.need !== 'missing' || !legacy.why.includes('옛 경로') || wide.need !== 'missing' || !wide.why.includes('관측 창 불일치')) {
      return { ok: false, diff: JSON.stringify({ met, noRuns, legacy, wide }) };
    }
    return { ok: true };
  },
}];
