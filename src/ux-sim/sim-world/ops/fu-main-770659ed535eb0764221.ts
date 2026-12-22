// Reproduce the reported legacy ledger scenario against the real reader and sweep in an isolated universe.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadElanLedgerPolicy, readRx, sweepRxFile } from '../../../kit/elan-ledger/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-770659ED535EB0764221',
  title: 'Legacy prescription aliases resolve to the current organ',
  async run(ctx) {
    mkdirSync(ctx.universeRoot, { recursive: true });
    const file = join(ctx.universeRoot, 'mixed.jsonl');
    writeFileSync(file, [
      JSON.stringify({ id: 'doc-1', issued_by: 'OP', owner: 'GATE-DESK', action: 'drain pregate', due_at: '2026-12-09T10:30:00.000Z', verify: 'kpi:pregate_waiting <= 3', state: 'ongoing' }),
      JSON.stringify({ id: 'cos-1', owner: 'TRAIN-MANAGER', deputy: 'JUDGE-BUTLER', dueAt: '2026-12-09T10:30:00.000Z', verify: 'landing count >= 1', status: 'handed' }),
      JSON.stringify({ at: '2026-12-09T10:00:00.000Z', organ: 'mk', unit: 'MK-11@0.4.10', since: '2026-12-09T06:00:00.000Z', owner: 'DSP', door: 'eln work next --seat MK', due: '2026-12-09T11:00:00.000Z', verify: 'oldest_cell_wait_min <= 1440' }),
      '{torn',
    ].join('\n') + '\n');
    const actual = readRx(file).map(r => [r.id, r.elan, r.kpi, r.actor, r.door, r.status, r.succession.join('>')]);
    const expected = [
      ['doc-1', 'OP', 'pregate_waiting', 'GATE-DESK', 'drain pregate', 'assigned', ''],
      ['cos-1', '?', '?', 'TRAIN-MANAGER', '?', 'handoff', 'REVIEW-LOOP>OP'],
      ['mk:MK-11@0.4.10@2026-12-09T06:00:00.000Z', 'mk', 'oldest_cell_wait_min', 'DSP', 'eln work next --seat MK', 'open', ''],
    ];
    ctx.recorder.event('legacy-rows', { actual });
    if (JSON.stringify(actual) !== JSON.stringify(expected)) return simWorldFailure('legacy rows differ from literals', 'legacy normalization');
    const steps = sweepRxFile(file, new Date('2026-12-09T11:01:00.000Z'), k => k === 'pregate_waiting' ? 2 : k === 'oldest_cell_wait_min' ? 2000 : null, loadElanLedgerPolicy());
    const transitions = steps.map(s => [s.id, s.to, s.row.actor]);
    ctx.recorder.event('transitions', { transitions });
    if (JSON.stringify(transitions) !== JSON.stringify([['doc-1', 'verified', 'GATE-DESK'], ['cos-1', 'handoff', 'REVIEW-LOOP'], ['mk:MK-11@0.4.10@2026-12-09T06:00:00.000Z', 'handoff', 'OP']])) return simWorldFailure('transitions differ from literals', 'legacy sweep');
    const last = JSON.parse(readFileSync(file, 'utf8').trim().split('\n').pop()!);
    if (JSON.stringify([last.unit, last.since, last.organ, last.actor, last.status]) !== JSON.stringify(['MK-11@0.4.10', '2026-12-09T06:00:00.000Z', 'mk', 'OP', 'handoff'])) return simWorldFailure('organ fields not preserved', 'legacy append');
    return { ok: true };
  },
}];
