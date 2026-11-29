// STEWARD-HQ live planner (STEWARDS-LIVE) — fixture snapshot → expected pairs. Expected values are literals (rule 11).
import { describe, expect, test } from 'bun:test';
import { loadHqPolicy, parseHqPolicy, planHqPairs, type HqPolicy } from './index.js';
import type { Snapshot } from '../../steward/space/model.js';
import { checklistStatusArgs } from '../../steward/space/sources.js';

const NOW = Date.parse('2026-11-28T00:30:00.000Z');
const ago = (min: number): string => new Date(NOW - min * 60_000).toISOString();
const POLICY: HqPolicy = { mode: 'live', caps: { assign: 4, pregate: 3, judge: 2 }, idleMin: 2, priorities: ['P0', 'P1'], stallMin: 120 };

function snap(over: Partial<Snapshot> = {}): Snapshot {
  return {
    nowMs: NOW, hq: 'OP', coordinators: ['JUD', 'MK', 'TC'],
    parent: { 'TC-H-1': 'TC', 'TC-H-2': 'TC', 'TC-H-3': 'TC', 'TC-H-4': 'TC', 'JUD-B': 'JUD', TC: 'OP', JUD: 'OP', MK: 'OP' },
    seats: [
      { seat: 'TC-H-1', activity: 'idle', idleForMs: 5 * 60_000 },
      { seat: 'TC-H-2', activity: 'idle', idleForMs: 30 * 60_000 },
      { seat: 'TC-H-3', activity: 'idle', idleForMs: 60_000 },
      { seat: 'TC-H-4', activity: 'idle', idleForMs: 20 * 60_000 },
      { seat: 'JUD-B', activity: 'idle', idleForMs: 90 * 60_000 },
      { seat: 'MK', activity: 'idle', idleForMs: 40 * 60_000 },
    ],
    version: '0.3.39',
    cells: [
      { id: 'HQ-OLD-P0', title: 'x', status: 'yellow', owner: 'OP', priority: 'P0', updatedAt: ago(300) },
      { id: 'HQ-P1', title: 'y', status: 'yellow', priority: 'P1', updatedAt: ago(500) },
      { id: 'TC-NEW-P0', title: 'z', status: 'yellow', owner: 'TC', priority: 'P0', updatedAt: ago(10) },
      { id: 'MINE', title: 'm', status: 'yellow', owner: 'TC-H-2', priority: 'P1', updatedAt: ago(10) },
      { id: 'LOW', title: 'l', status: 'yellow', priority: 'P2', updatedAt: ago(900) },
      { id: 'DONE', title: 'd', status: 'green', priority: 'P0', updatedAt: ago(900) },
    ],
    prs: [], merged: [], receipts: [], verdicts: [], hosts: [], utilAgeMs: null,
    openHands: [{ receiver: 'TC', waitedMs: 60_000, sender: 'TC-H-4' }],
    sourceErrors: [],
    ...over,
  };
}

describe('steward:hq live planner', () => {
  test('the shipped policy holds the §5a caps and is live (no shadow stage · no agreement gate)', () => {
    const p = loadHqPolicy();
    expect(p.mode).toBe('live');
    expect(p.caps).toEqual({ assign: 4, pregate: 3, judge: 2 });
    expect(Object.keys(p).sort()).toEqual(['caps', 'idleMin', 'live', 'mode', 'priorities', 'stallMin']);
    expect(() => parseHqPolicy('mode: shadow\ncaps: {assign: 4, pregate: 3, judge: 2}\npriorities: [P0]\nidle_min: 2\nstall_min: 1')).toThrow('mode must be live|off');
  });

  test('free = idle ≥ idle_min ∧ WIP 0 ∧ not waiting · best backlog cell (P0 · oldest) · maker ≠ judge', () => {
    const t = planHqPairs(snap(), POLICY, { at: ago(0), runId: 'r1' });
    // idle ≥ 2 min: TC-H-1 · TC-H-2 · TC-H-4 · JUD-B (TC-H-3 is 1 min · MK is a coordinator, not a hand)
    expect(t.idle).toBe(4);
    // TC-H-2 owns MINE (WIP 1) · TC-H-4 waits on its ✋
    expect(t.free).toBe(2);
    expect(t.pairs).toEqual([{ hand: 'TC-H-1', from: 'TC', cell: 'HQ-OLD-P0', to: 'OP', priority: 'P0', side: 'maker', idleMin: 5 }]);
    expect(t.noCell).toBe(1); // JUD-B: no judge-side backlog
    expect(t.inScope).toBe(0);
    expect(t.backlog).toEqual({ OP: 2, TC: 1 });
  });

  test('the assign cap holds per tick', () => {
    const seats = ['A', 'B', 'C', 'D', 'E'].map((x) => ({ seat: `TC-H-${x}`, activity: 'idle', idleForMs: 10 * 60_000 }));
    const parent = Object.fromEntries(seats.map((s) => [s.seat, 'TC']));
    const cells = ['1', '2', '3', '4', '5'].map((n) => ({ id: `C${n}`, title: n, status: 'yellow', priority: 'P0', updatedAt: ago(Number(n)) }));
    const t = planHqPairs(snap({ seats, parent, cells, openHands: [] }), POLICY, { at: ago(0), runId: 'r' });
    expect(t.pairs.length).toBe(4);
    expect(t.overCap).toBe(1);
  });

  test('seats and cells this run already acted on are never paired again (one supervisor per hand per tick)', () => {
    const t = planHqPairs(snap(), POLICY, { at: ago(0), runId: 'r' }, { seats: new Set(['TC-H-1']) });
    expect(t.pairs).toEqual([]);
    const u = planHqPairs(snap(), POLICY, { at: ago(0), runId: 'r' }, { cells: new Set(['HQ-OLD-P0']) });
    expect(u.pairs).toEqual([{ hand: 'TC-H-1', from: 'TC', cell: 'TC-NEW-P0', to: 'TC', priority: 'P0', side: 'maker', idleMin: 5 }]);
  });

  test('a non-pool seat (seat-roles.yaml pool: false · ADMIN 11-29) is never paired', () => {
    const seatRoles = { fallback: { kind: 'hand' as const, pool: true }, seats: [{ key: 'TC-H-1', rule: { kind: 'hand' as const, pool: false } }] };
    const t = planHqPairs(snap({ seatRoles } as Partial<Snapshot>), POLICY, { at: ago(0), runId: 'r' });
    expect(t.pairs).toEqual([]);
  });

  // STEWARD-HQ 11-28 22:10Z: the board read carried no --version → the installed eln read the published 0.3.38 board
  // (yellow 4 · all P2) while 0.3.39 was in play → backlog {} · «free 6 · no backlog 6» · would-pair 0.
  test('11-28 replay: the published board yields backlog 0 · the board in play yields a pair · the plan names the board', () => {
    const idleHands = { seats: [{ seat: 'TC-H-REMOTE-1', activity: 'idle' as const, idleForMs: 140_132 }, { seat: 'JUD-3', activity: 'idle' as const, idleForMs: 547_919 }],
      parent: { 'TC-H-REMOTE-1': 'OP', 'JUD-3': 'JUD', TC: 'OP', JUD: 'OP', MK: 'OP' }, openHands: [] };
    const published = planHqPairs(snap({ ...idleHands, version: '0.3.38', cells: [
      { id: 'OLD-P2', title: 'p2', status: 'yellow', priority: 'P2', updatedAt: ago(900) },
      { id: 'OLD-GREEN', title: 'g', status: 'green', priority: 'P0', updatedAt: ago(900) },
    ] }), POLICY, { at: ago(0), runId: 'r38' });
    expect([published.free, published.noCell, published.pairs.length, published.version]).toEqual([2, 2, 0, '0.3.38']);
    expect(published.backlog).toEqual({});
    const inPlay = planHqPairs(snap({ ...idleHands, version: '0.3.39', cells: [
      { id: 'THEME-UNTANGLE', title: 't', status: 'yellow', owner: 'OP', priority: 'P0', updatedAt: ago(60) },
      { id: 'YAML-FIRST-RATCHET', title: 'y', status: 'yellow', owner: 'TC', priority: 'P1', updatedAt: ago(60) },
    ] }), POLICY, { at: ago(0), runId: 'r39' });
    expect(inPlay.pairs).toEqual([{ hand: 'TC-H-REMOTE-1', from: 'OP', cell: 'THEME-UNTANGLE', to: 'OP', priority: 'P0', side: 'maker', idleMin: 2 }]);
    expect(inPlay.backlog).toEqual({ OP: 1, TC: 1 });
    expect(inPlay.noCell).toBe(1); // JUD-3: no judge-side cell
    expect(inPlay.version).toBe('0.3.39');
  });

  test('the board read names its version (never the child package default)', () => {
    expect(checklistStatusArgs('0.3.39')).toEqual(['release', 'checklist', 'status', '--version', '0.3.39', '--json']);
  });
});
