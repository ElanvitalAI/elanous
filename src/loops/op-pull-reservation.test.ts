import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { reserveOpPulls } from './op-pull-reservation.js';
import { executeNextActions, planNextActions, type NextActionState } from './op-next-action.js';

test('one reservation per cell and hand across ticks, expires after 60 minutes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pull-reservation-'));
  try {
    const path = join(dir, 'pulls.sqlite');
    const entries = [{ seat: 'hand-1', cell: 'A' }, { seat: 'HAND-2', cell: 'A' }, { seat: 'HAND-1', cell: 'B' }];
    expect(reserveOpPulls(path, entries, 2_000_000)).toEqual([{ seat: 'HAND-1', cell: 'A' }]);
    expect(reserveOpPulls(path, entries, 2_000_001)).toEqual([]);
    expect(reserveOpPulls(path, entries, 3_800_000)).toEqual([]);
    expect(reserveOpPulls(path, entries, 5_600_000)).toEqual([{ seat: 'HAND-1', cell: 'A' }]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a held hand receives no pull and a repeated tick sends no second pull', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pull-ticks-'));
  try {
    const now = Date.parse('2026-11-26T15:24:00Z');
    const state: NextActionState = {
      now: new Date(now).toISOString(), version: '0.3.38', released: '0.3.37',
      cells: [
        { id: 'HELD', title: 'held', status: 'yellow', priority: 'P0', owner: 'TC-H1', doneCriterion: 'done', updatedAt: new Date(now).toISOString() },
        { id: 'FREE', title: 'free', status: 'yellow', priority: 'P0', doneCriterion: 'done', updatedAt: new Date(now).toISOString() },
      ],
      hands: [
        { seat: 'TC-H1', home: 'TC', state: 'idle', since: now - 600_000 },
        { seat: 'TC-H2', home: 'TC', state: 'idle', since: now - 600_000 },
      ],
      directives: [], handRaises: [], land: { readyToLand: 0, landedLastHour: 3, mode: 'live' }, releases: [], bulletin: { ageMin: 5 },
    };
    const plan = planNextActions(state);
    const mails: string[] = [];
    const act = {
      hint: () => 'hint', wake: (seat: string) => { mails.push(seat); return 'mail'; },
      reservePulls: (entries: readonly { seat: string; cell: string }[]) => reserveOpPulls(join(dir, 'pulls.sqlite'), entries, now),
    };
    await executeNextActions(plan, act, 'live');
    expect(mails).toEqual(['TC-H2']);
    await executeNextActions(plan, act, 'live');
    expect(mails).toEqual(['TC-H2']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
