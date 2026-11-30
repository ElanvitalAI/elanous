// ASSIGN-SINGLE-WRITER-AT-DOOR — `eln seat assign` (every push door: OP · coordinators · the space steward's R1) refuses a
// cell another seat already writes, before any owner write / mail / wake. Fake ledgers; literal expectations.
import { describe, expect, test } from 'bun:test';
import type { ChecklistItem } from '../release-loop/checklist.js';
import type { WriterHold } from '../kit/work-pull/index.js';
import { seatAssign, type SeatAssignDeps } from './seat-assign.js';

const NOW = new Date('2026-11-29T05:40:00.000Z');
const CELL: ChecklistItem = { id: 'ONE-WRITER-CELL', title: 'carry the next dev version', status: 'yellow', owner: 'OP', priority: 'P0',
  doneCriterion: 'release graph carries the dev version', updatedAt: '2026-11-29T05:00:00.000Z', updatedBy: 'HAND-A3' };
const BLOCK: WriterHold = { holder: 'HAND-W', signal: 'block', ref: 'blocked-on:HAND-W by HAND-A3' };

function harness(hold: WriterHold | null, over: Partial<SeatAssignDeps> = {}) {
  const calls = { assign: [] as unknown[], post: 0, wake: 0, logs: [] as { event: string; data: Record<string, unknown> }[] };
  const deps: SeatAssignDeps = {
    now: () => NOW,
    coordinators: () => ({ hq: 'OP', spaces: ['TC'] }),
    federationSeats: () => new Set(['OP', 'TC', 'HAND-A1', 'HAND-A3', 'HAND-W']),
    findCell: (id) => (id === CELL.id ? { version: '0.3.40', item: CELL } : undefined),
    writers: () => [],
    assign: (version, id, seat, options) => { calls.assign.push([version, id, seat, options.actor]); return { from: 'OP', outcome: 'assigned' }; },
    post: () => { calls.post += 1; return { id: 901 }; },
    wake: async () => { calls.wake += 1; return { result: 'injected' }; },
    pool: () => ({ hosts: [], scope: 'test-universe runs', source: 'code-default' }),
    log: (event, data) => { calls.logs.push({ event, data: data as Record<string, unknown> }); },
    writerHold: (_cell, seat) => (hold && hold.holder !== seat ? hold : null),
    ...over,
  };
  return { deps, calls };
}

describe('seat assign door — single writer', () => {
  test('a held cell is refused for another hand: no owner write, no mail, no wake · the refusal names the holder', async () => {
    const { deps, calls } = harness(BLOCK);
    const r = await seatAssign({ seat: 'HAND-A1', cellId: 'ONE-WRITER-CELL', actor: 'TC', steward: true }, deps);
    expect(r).toMatchObject({ ok: false, code: 'single-writer',
      reason: 'seat assign: ONE-WRITER-CELL already has a writer — HAND-W (block blocked-on:HAND-W by HAND-A3); assign another READY cell (eln work next picks one), or a human passes --force' });
    expect(calls.assign).toEqual([]);
    expect(calls.post).toBe(0);
    expect(calls.wake).toBe(0);
    expect(calls.logs.map((l) => l.event)).toEqual(['seat.assign.refused']);
    expect(calls.logs[0]!.data).toMatchObject({ code: 'single-writer', holder: 'HAND-W', signal: 'block', ref: 'blocked-on:HAND-W by HAND-A3' });
  });

  test('the holder itself may be assigned its cell', async () => {
    const { deps, calls } = harness(BLOCK);
    const r = await seatAssign({ seat: 'HAND-W', cellId: 'ONE-WRITER-CELL', actor: 'OP' }, deps);
    expect(r.ok).toBe(true);
    expect(calls.assign).toEqual([['0.3.40', 'ONE-WRITER-CELL', 'HAND-W', 'OP']]);
  });

  test('the awaited seat assigning the blocked cell is its answer — but the steward acting for it is not', async () => {
    const onOp: WriterHold = { holder: 'OP', signal: 'block', ref: 'blocked-on:OP by HAND-A3' };
    const own = harness(onOp);
    expect((await seatAssign({ seat: 'HAND-A1', cellId: 'ONE-WRITER-CELL', actor: 'OP' }, own.deps)).ok).toBe(true);
    expect(own.calls.logs.map((l) => l.event)).toEqual(['seat.assign.block-answered', 'seat.assign']);
    const steward = harness(onOp);
    expect(await seatAssign({ seat: 'HAND-A1', cellId: 'ONE-WRITER-CELL', actor: 'OP', steward: true }, steward.deps)).toMatchObject({ ok: false, code: 'single-writer' });
  });

  test('--force passes a writer hold (logged) · an open-PR or writer-event hold refuses like a block', async () => {
    const forced = harness(BLOCK);
    expect((await seatAssign({ seat: 'HAND-A1', cellId: 'ONE-WRITER-CELL', actor: 'OP', force: true, why: 'OP: writer silent' }, forced.deps)).ok).toBe(true);
    expect(forced.calls.logs.map((l) => l.event)).toEqual(['seat.assign.force-past-single-writer', 'seat.assign']);
    for (const hold of [{ holder: 'HAND-W', signal: 'open-pr', ref: '#40761' }, { holder: 'HAND-W', signal: 'writer', ref: 'writer:HAND-W' }] as const) {
      const h = harness(hold);
      expect(await seatAssign({ seat: 'HAND-A1', cellId: 'ONE-WRITER-CELL', actor: 'OP' }, h.deps)).toMatchObject({ ok: false, code: 'single-writer' });
    }
  });

  test('no hold, or the check throwing, assigns as before (the throw is logged)', async () => {
    const free = harness(null);
    expect((await seatAssign({ seat: 'HAND-A1', cellId: 'ONE-WRITER-CELL', actor: 'OP' }, free.deps)).ok).toBe(true);
    const broken = harness(null, { writerHold: () => { throw new Error('ledger unreadable'); } });
    expect((await seatAssign({ seat: 'HAND-A1', cellId: 'ONE-WRITER-CELL', actor: 'OP' }, broken.deps)).ok).toBe(true);
    expect(broken.calls.logs.map((l) => l.event)).toEqual(['seat.assign.single-writer-unavailable', 'seat.assign']);
  });
});
