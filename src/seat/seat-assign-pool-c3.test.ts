import { expect, test } from 'bun:test';
import { seatAssign, type SeatAssignDeps } from './seat-assign.js';
import { loadSeatAssignPolicy } from './seat-assign-policy.js';
import type { HandPoolEntry } from './hand-pool.js';

const now = new Date('2026-12-19T00:00:00Z');
const idle = (seat: string, since: number): HandPoolEntry => ({ seat, since, home: 'HQ', state: 'idle', pane: 'IDLE', lent: false, closeCandidate: false });
const item = { id: 'NEXT', title: 'Next', status: 'yellow' as const, priority: 'P0' as const, updatedAt: now.toISOString(), updatedBy: 'HQ' };
function setup() {
  const effects: string[] = [];
  const deps: SeatAssignDeps = {
    now: () => now, coordinators: () => ({ hq: 'HQ', spaces: [] }),
    federationSeats: () => new Set(['OWNER', 'WRITER', 'FREE']),
    findCell: () => ({ version: '0.4.29', item }), writers: () => [],
    handPool: () => [idle('OWNER', 1), idle('WRITER', 2), idle('FREE', 3)],
    heldCells: () => [{ ...item, id: 'OLD', owner: 'owner/sub', writer: { seat: 'writer', at: now.toISOString(), by: 'writer' } }],
    wip1Policy: () => loadSeatAssignPolicy().wip1,
    assign: (_version, _id, seat) => { effects.push(`assign ${seat}`); return { from: null, outcome: 'assigned' }; },
    post: mail => { effects.push(`mail ${mail.to}`); return { id: 1 }; },
    wake: async seat => { effects.push(`wake ${seat}`); return { result: 'injected' }; },
    returnToBoard: () => { effects.push('return to board'); return { ok: true, line: 'returned' }; },
    pool: () => ({ hosts: [], scope: 'test', source: 'code-default' }),
  };
  return { deps, effects };
}
const input = { seat: 'POOL', actor: 'HQ', cellId: 'NEXT' };

test('POOL skips both distinct owner and writer before assigning the next hand', async () => {
  const { deps, effects } = setup();
  const result = await seatAssign(input, deps);
  expect(result.ok && result.seat).toBe('FREE');
  expect(effects).toEqual(['assign FREE', 'mail FREE', 'wake FREE']);
});

test('POOL refuses missing or unreadable WIP dependencies without side effects', async () => {
  const cases = [
    { heldCells: undefined },
    { heldCells: () => { throw new Error('board unreadable'); } },
    { heldCells: () => [], wip1Policy: undefined },
    { heldCells: () => [], wip1Policy: () => { throw new Error('policy unreadable'); } },
    // Even when no hand is eligible, the policy must be read before reporting pool availability.
    { handPool: () => [idle('OWNER', 1), idle('WRITER', 2)], wip1Policy: () => { throw new Error('policy unreadable'); } },
  ];
  for (const overrides of cases) {
    const { deps, effects } = setup();
    const result = await seatAssign(input, { ...deps, ...overrides });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('Expected WIP verification to fail');
    expect(result.code).toBe('pool-empty');
    expect(result.reason).toContain('WIP');
    expect(effects).toEqual([]);
  }
});
