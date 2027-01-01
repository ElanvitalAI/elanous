import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendCouncilRow, readCouncilRows, type CouncilRow } from './ledger.js';
import { buildRoomView, buildRoomViewFromLedger, writeMinutesFile } from './view.js';

const rows: CouncilRow[] = [
  { speaker: 'DSP', at: '2026-12-16T21:10:00Z', metrics: [{ name: 'queue', value: 7, unit: ' jobs' }], prescription: 'refill the pool', owner: 'SUP', stage: 'supply' },
  { speaker: 'TC', at: '2026-12-16T21:11:00Z', metrics: [{ name: 'wait', value: 2, unit: 'm' }], prescription: 'review the stuck PR', owner: 'TC', stage: 'land' },
];

test('ledger rows keep their order, a torn line is skipped, and a missing file is empty', () => {
  const dir = mkdtempSync(join(tmpdir(), 'council-room-'));
  try {
    const path = join(dir, 'rows.jsonl');
    expect(readCouncilRows(path)).toEqual([]);
    rows.forEach(r => appendCouncilRow(path, r));
    appendCouncilRow(path, { speaker: 'x' } as never);
    expect(readCouncilRows(path)).toEqual(rows);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the shipped ledger entry reads rows before projecting the view@1 contract', () => {
  const dir = mkdtempSync(join(tmpdir(), 'council-room-entry-'));
  try {
    const path = join(dir, 'rows.jsonl');
    rows.forEach(r => appendCouncilRow(path, r));
    const view = buildRoomViewFromLedger(path, { mode: 'replay', dimension: '2d', surface: 'desktop', redCells: ['land'] });
    expect(view.turns.map(t => t.speaker)).toEqual(['DSP', 'TC']);
    expect(view.turns.map(t => t.point)).toEqual([null, 'land']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('speaker order, bubbles = minutes, red-cell pointing and seats for 2D and 3D share view@1', () => {
  const two = buildRoomView(rows, { mode: 'replay', dimension: '2d', surface: 'desktop', redCells: ['land'] });
  const three = buildRoomView(rows, { mode: 'live', dimension: '3d', surface: 'pwa', redCells: ['land'] });
  for (const v of [two, three]) {
    expect(v.contract).toBe('view@1');
    expect(v.turns.map(t => t.speaker)).toEqual(['DSP', 'TC']);
    expect(v.turns.map(t => t.point)).toEqual([null, 'land']);
    expect(v.turns.map(t => t.bubble)).toEqual([...v.minutes]);
  }
  expect(two.minutes[0]).toBe('DSP: queue 7 jobs — refill the pool. SUP, this one is yours (2026-12-16T21:10:00Z).');
  expect(two.seats.map(s => s.position)).toEqual([[0, 0], [1, 0]]);
  expect(three.seats.map(s => s.position)).toEqual([[1, 0, 0], [-1, 0, 0]]);
  expect(three.minutes).toEqual(two.minutes);
});

test('an empty ledger or an unknown speaker is an empty room labelled 회의 없음 with no lines and no file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'council-room-'));
  try {
    for (const input of [[], [{ ...rows[0]!, speaker: '  ' }, rows[1]!]]) {
      const v = buildRoomView(input, { mode: 'live', dimension: '2d', surface: 'pwa' });
      expect([v.status, v.label, v.seats, v.turns, v.minutes]).toEqual(['empty', '회의 없음', [], [], []]);
      expect(writeMinutesFile(dir, v)).toBeNull();
    }
    const file = writeMinutesFile(dir, buildRoomView(rows, { mode: 'replay', dimension: '2d', surface: 'desktop' }));
    expect(readFileSync(file!, 'utf8')).toBe('# Council minutes\n\n1. DSP: queue 7 jobs — refill the pool. SUP, this one is yours (2026-12-16T21:10:00Z).\n'
      + '2. TC: wait 2m — review the stuck PR. TC, this one is yours (2026-12-16T21:11:00Z).\n');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
