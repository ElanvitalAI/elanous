// HAND-NAME-GENERAL (대표 11:5x «HAND-01 식으로 · 공용 · 오너는 왔다 갔다 · TC 스페이스에 머물러도 된다») sim scene — 20 shared
// hands HAND-01…20, all living in the pool space HND (no coordinator of its own), pull a board whose cells are held by four coordinators (OP · TC · UX ·
// MK). Each hand writes a cell while its coordinator stays owner (the owner changes per cell, the hand does not), and a
// block sends each cell back to ITS owner's board — the ✋ goes to the owner of the cell, not to a home fixed on the hand.
// Before / after: a legacy TC-H hand's card says «✋ TC»; a HAND-<nn> card says «✋ = the owner of the cell».
// Expected values are literals.
import { expect, test } from 'bun:test';
import { contractCardRows, declaredSeatsOf, pickBurstHands, seatContract, workScopeOf } from '../kit/seat-area/contract.js';
import { loadSeatRoles } from '../kit/seat-area/index.js';
import { buildFederationLadder } from '../msg/hand-raise-ladder.js';
import { workNext, type BoardCell } from '../steward/space/work-next.js';
import { workBlock } from '../steward/space/cell-block.js';

const policy = loadSeatRoles();
const hands = Array.from({ length: 20 }, (_, i) => `HAND-${String(i + 1).padStart(2, '0')}`);
// The home workspace = HND (seat-roles.yaml hands.home_workspace): every hand pane sits there — a space with no coordinator,
// so no hand belongs to a coordinator's space; TC keeps its own workspace (coordinator TC).
const ladder = buildFederationLadder({ hq: 'OP', spaces: [{ coordinator: 'TC', seats: [] }], declared: declaredSeatsOf(policy) });
const owners = ['OP', 'TC', 'UX', 'MK'] as const;
const NOW = Date.parse('2026-11-29T03:00:00.000Z');

test('20 shared hands · cells owned by OP/TC/UX/MK · writer per cell, owner stays · a block returns to the owner board', () => {
  const cells: Array<BoardCell & { owner: string }> = Array.from({ length: 20 }, (_, i) => ({
    id: `CELL-${String(i + 1).padStart(2, '0')}`, title: `cell ${i + 1}`, status: 'yellow', owner: owners[i % 4]!, priority: 'P1', doneCriterion: 'focused test green',
    updatedAt: new Date(NOW - (20 - i) * 60_000).toISOString(),
  }));
  const writers = new Map<string, string>();
  const view = () => cells.map((c) => (writers.has(c.id) ? { ...c, writer: { seat: writers.get(c.id)!, at: new Date(NOW).toISOString() } } : c));
  const setWriter = (id: string, input: { to: string | null }) => { if (input.to) writers.set(id, input.to); else writers.delete(id); return { outcome: 'swapped' as const }; };
  const claimedBy = new Map<string, string>();
  for (const hand of hands) {
    const r = workNext(hand, {
      now: () => NOW, version: '9.9.9', cells: view, scopeOf: (s) => ladder.parentOf(s), homeScope: workScopeOf(hand, policy, ladder).scope,
      isCoordinator: (s) => ladder.depthOf(s) <= 2, lastActiveMs: () => NOW, setWriter,
      swap: () => ({ outcome: 'lost' as const }), // a coordinator-held cell is written, never re-owned
    });
    expect([hand, r.code]).toEqual([hand, 0]);
    if (r.code === 0) claimedBy.set(hand, r.cell.id);
  }
  // owners never moved; every cell has exactly one hand writing it
  expect(cells.map((c) => c.owner).join(' ')).toBe('OP TC UX MK OP TC UX MK OP TC UX MK OP TC UX MK OP TC UX MK');
  expect(new Set(writers.values()).size).toBe(20);
  // each hand blocks its cell on a reviewer: the cell goes back to the board of the coordinator that owns it
  const boards: Record<string, number> = {};
  for (const hand of hands) {
    const r = workBlock(hand, claimedBy.get(hand)!, { on: 'JUD', reason: 'needs a verdict' }, {
      now: () => NOW, version: '9.9.9', cells: view, scopeOf: (s) => ladder.parentOf(s), blocks: () => [], hq: 'OP',
      swap: () => ({ outcome: 'lost' }), setWriter, mail: () => undefined, record: () => {},
    });
    if (r.code === 0) boards[r.board] = (boards[r.board] ?? 0) + 1;
  }
  expect(boards).toEqual({ OP: 5, TC: 5, UX: 5, MK: 5 });
  expect(writers.size).toBe(0);
});

test('before / after: the card ✋ line and where a burst opens a hand', () => {
  const legacy = contractCardRows(seatContract('TC-H-07', { policy, ladder, defaultLeaseMin: 45, seatsRoot: '/x/hq' }));
  const shared = contractCardRows(seatContract('HAND-07', { policy, ladder, defaultLeaseMin: 45, seatsRoot: '/x/hq' }));
  // abd2653dfc (DSP-DISPATCHER): ✋ 은 두 이름 모두 «그 칸 주인 조율자» 로 간다 — 옛 TC-H 줄(TC 연방 사다리 부모)은 낡았다.
  expect(shared[7]).toBe('✋: 그 칸 주인 조율자 (주인 없는 칸 = OP) — 막힘 = `eln work block <칸> --on <기다리는 자리> --reason "<한 줄>"` (칸은 주인 보드로 돌아감)');
  expect(legacy[7]).toBe(shared[7]);
  const burst = pickBurstHands({ bindings: hands.map((address) => ({ address, host: 'local', wake: 'none' })), policy, live: [], taken: new Set(hands),
    workspaces: [{ name: 'OP', id: 'w-op' }, { name: 'TC', id: 'w-tc', coordinatorSeat: 'TC' }, { name: 'HND', id: 'w-hnd' }], count: 22 });
  expect(new Set(burst.picks.map((p) => p.ws))).toEqual(new Set(['w-hnd']));
  expect(burst.picks.slice(-2).map((p) => `${p.seat} ${p.mint}`)).toEqual(['HAND-21 true', 'HAND-22 true']);
});
