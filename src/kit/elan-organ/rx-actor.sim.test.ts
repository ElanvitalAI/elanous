// RX-ACTOR-READS — the organ prescription's actor reads it: DSP ranks the named cell first (synthetic organ ledgers · test universe).
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { withVacancyRank } from '../stage-ledger/assign.js';
import { liveOwedCells, owedCells, rxUnitOf } from './rx-actor.js';

const row = (o: Record<string, unknown>) => JSON.stringify({ kind: 'rx', elan: 'TC', kpi: 'seat_cells_waiting', symptom: 's', door: 'eln work next --seat TC', due: '2026-12-11T00:00:00.000Z', verify: 'seat_cells_waiting <= 200', succession: ['TC', 'OP'], step: 0, at: '2026-12-10T00:00:00.000Z', ...o });

test('rxUnitOf: the organ row id names organ · cell · board · another id shape = null', () => {
  expect(rxUnitOf('tc:INTER-ROUND-VERDICT-DRIVES-STOP@0.4.11@2026-12-09T13:18:51.416Z')).toEqual({ organ: 'tc', cell: 'INTER-ROUND-VERDICT-DRIVES-STOP', board: '0.4.11' });
  expect(rxUnitOf('tc:mail#346913')).toBeNull();
  expect(rxUnitOf('guardian:host-down:msb1')).toBeNull();
});

test('LIVE: open rows to DSP on this board rank first · other board · other actor · done/verified · torn line never do', () => {
  const root = mkdtempSync(join(tmpdir(), 'rx-actor-'));
  const put = (organ: string, lines: string[]) => { mkdirSync(join(root, 'elan', 'organs', organ), { recursive: true }); writeFileSync(join(root, 'elan', 'organs', organ, 'prescriptions.jsonl'), `${lines.join('\n')}\n`); };
  put('tc', [
    row({ id: 'tc:FRONT-RED@0.4.11@2026-12-09T13:18:51.416Z', actor: 'DSP', status: 'open' }),
    row({ id: 'tc:NEXT-BOARD@0.4.12@2026-12-09T13:18:51.416Z', actor: 'DSP', status: 'open' }),
    row({ id: 'tc:CLOSED@0.4.11@2026-12-09T10:00:00.000Z', actor: 'DSP', status: 'open' }),
    row({ id: 'tc:CLOSED@0.4.11@2026-12-09T10:00:00.000Z', actor: 'DSP', status: 'verified' }),   // the latest row per id wins
    row({ id: 'tc:MOVED-ON@0.4.11@2026-12-09T09:00:00.000Z', actor: 'OP', status: 'open' }),      // succession moved it past DSP
    '{ torn',
  ]);
  put('ux', [row({ id: 'ux:DESKTOP-DIRECTOR-CHAT@0.4.11@2026-12-09T20:52:41.971Z', elan: 'UX', actor: 'DSP', status: 'assigned' })]);
  const owed = liveOwedCells(root, 'DSP', '0.4.11', ['tc', 'ux', 'mk']);   // mk has no ledger yet = nothing, not an error
  expect([...owed].sort()).toEqual(['DESKTOP-DIRECTOR-CHAT', 'FRONT-RED']);
  const cells = [{ id: 'OLD-P0', rank: 0 }, { id: 'FRONT-RED', rank: 37 }, { id: 'DESKTOP-DIRECTOR-CHAT', rank: 12 }];
  const ranked = withVacancyRank(cells, owed).sort((a, b) => (a.rank ?? 99) - (b.rank ?? 99)).map(c => c.id);
  expect(ranked.slice(0, 2).sort()).toEqual(['DESKTOP-DIRECTOR-CHAT', 'FRONT-RED']);
  expect(ranked[2]).toBe('OLD-P0');
});

test('EDGE: actor match is case-blind · no rows = empty', () => {
  expect([...owedCells([{ id: 'mk:BRAND@0.4.11@x', actor: 'dsp', status: 'handoff' }], 'DSP', '0.4.11')]).toEqual(['BRAND']);
  expect(owedCells([], 'DSP', '0.4.11').size).toBe(0);
});
