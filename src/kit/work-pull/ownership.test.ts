// CELL-OWNERSHIP-SPLIT — owner = accountable · executor = the leased hand. Expected values are literals.
import { describe, expect, test } from 'bun:test';
import { legacyPullPolicy, loadPullPolicy, missingRequires, offPoolLane, parseOwnershipPolicy, isSupervisorSeat, requiresOf } from './index.js';
import { workNext, type BoardCell, type WorkNextDeps } from '../../steward/space/work-next.js';
import { workClaim } from '../stage-ledger/work-claim.js';

const OWN = parseOwnershipPolicy({ split: true, supervisor_seats: ['op'], off_pool_lanes: ['*-MAIL-*', 'LAND-REPAIR-*'], requires: { crown: ['\u{1F451}'], 'security4-human': ['보안4'] } })!;
const NOW = Date.parse('2026-12-17T01:40:00.000Z');

describe('ownership policy reader', () => {
  test('the shipped policy splits ownership and names OP a supervisor', () => {
    const own = loadPullPolicy().ownership;
    expect(own?.split).toBe(true);
    expect(own?.supervisorSeats).toContain('OP');
    // LAND-REPAIR-HAND-POOL (12-18): repair cells left the off-pool list (repair-cells.test.ts)
    expect(own?.offPoolLanes).toEqual(['*-MAIL-*']);
  });
  test('absent = undefined (pre-split) · bad shapes are named', () => {
    expect(parseOwnershipPolicy(undefined)).toBeUndefined();
    expect(legacyPullPolicy().ownership).toBeUndefined();
    expect(() => parseOwnershipPolicy({ split: 'yes' })).toThrow('ownership.split');
    expect(() => parseOwnershipPolicy({ off_pool_lanes: 'x' })).toThrow('ownership.off_pool_lanes');
  });
  test('lane globs · supervisor · requires marks — all off when split is false', () => {
    expect(offPoolLane('TC-MAIL-631', OWN)).toBe('*-MAIL-*');
    expect(offPoolLane('LAND-REPAIR-46992', OWN)).toBe('LAND-REPAIR-*');
    expect(offPoolLane('MAILBOX-UI', OWN)).toBeUndefined();
    expect(isSupervisorSeat('op', OWN)).toBe(true);
    expect(isSupervisorSeat('HAND-01', OWN)).toBe(false);
    const off = { ...OWN, split: false };
    expect(offPoolLane('TC-MAIL-1', off)).toBeUndefined();
    expect(isSupervisorSeat('OP', off)).toBe(false);
    expect(requiresOf({ title: '\u{1F451} 서명', evidence: 'x\n보안4 below head' }, OWN)).toEqual(['crown']);
    expect(requiresOf({ title: 'plain', skills: ['security4-human'] }, OWN)).toEqual(['security4-human']);
    expect(missingRequires({ title: '\u{1F451} 서명' }, ['crown'], OWN)).toEqual([]);
  });
});

describe('work next on the split', () => {
  const cell = (id: string, owner: string | undefined, extra: Partial<BoardCell> = {}): BoardCell =>
    ({ id, title: id, status: 'yellow', priority: 'P0', ...(owner ? { owner } : {}), updatedAt: '2026-12-17T00:00:00.000Z', updatedBy: 'BRD', ...extra } as BoardCell);
  const deps = (cells: BoardCell[], split: boolean, skills: string[] = []) => {
    const writes: string[] = [];
    const rows: Record<string, unknown>[] = [];
    const d: WorkNextDeps = {
      now: () => NOW, version: '0.4.18', cells: () => cells, scopeOf: () => 'TC',
      isCoordinator: (s) => ['OP', 'TC'].includes(s), isJudge: () => false, lastActiveMs: () => undefined,
      policy: () => ({ ...legacyPullPolicy(), ownership: { ...OWN, split } }),
      skillsOf: () => skills,
      swap: (id) => { writes.push(`owner:${id}`); return { outcome: 'swapped' }; },
      setWriter: (id) => { writes.push(`writer:${id}`); return { outcome: 'swapped' }; },
      record: (row) => { rows.push(row); },
    };
    return { d, writes, rows };
  };

  test('C1: a coordinator-accountable ready cell is a hand\'s to write (owner stays) · split false = skipped as before', () => {
    const on = deps([cell('CODE', 'TC')], true);
    expect(workNext('HAND-01', on.d, { handPull: true })).toMatchObject({ code: 0, from: 'TC', cell: { id: 'CODE' } });
    expect(on.writes).toEqual(['writer:CODE']);
    const off = deps([cell('CODE', 'TC')], false);
    expect(workNext('HAND-01', off.d, { handPull: true }).code).toBe(3);
    expect((off.rows.at(-1)?.skipped as Record<string, unknown>)['coordinator-owned']).toEqual(['CODE']);
  });

  test('C3: mail / incident lane cells never reach a hand pull — unowned too', () => {
    const { d, writes, rows } = deps([cell('TC-MAIL-1', 'TC'), cell('LAND-REPAIR-1', undefined)], true);
    expect(workNext('HAND-01', d, { handPull: true }).code).toBe(3);
    expect(writes).toEqual([]);
    expect((rows.at(-1)?.skipped as Record<string, unknown>)['off-pool-lane']).toEqual(expect.arrayContaining(['TC-MAIL-1: *-MAIL-*', 'LAND-REPAIR-1: LAND-REPAIR-*']));
  });

  test('C2 adapter: a \u{1F451} coordinator cell stays unless the hand carries the crown tag', () => {
    const plain = deps([cell('SIGN', 'OP', { title: '\u{1F451} 서명' })], true);
    expect(workNext('HAND-01', plain.d, { handPull: true }).code).toBe(3);
    expect((plain.rows.at(-1)?.skipped as Record<string, unknown>).requires).toEqual(['SIGN: requires crown']);
    const crowned = deps([cell('SIGN', 'OP', { title: '\u{1F451} 서명' })], true, ['crown']);
    expect(workNext('HAND-01', crowned.d, { handPull: true }).code).toBe(0);
  });

  test('E3: a supervisor seat takes no execution lease — pool pull, --cell, or work claim (r1 ②)', () => {
    const { d, writes, rows } = deps([cell('FREE', undefined)], true);
    expect(workNext('OP', d).code).toBe(3);
    expect(rows.at(-1)).toMatchObject({ outcome: 'supervisor-no-lease' });
    expect(workNext('OP', d, { targetCell: 'FREE' }).code).toBe(3);
    expect(workClaim('OP', 'FREE', d).code).toBe(3);
    expect(writes).toEqual([]);
    const off = deps([cell('FREE', undefined)], false);
    expect(workNext('OP', off.d, { targetCell: 'FREE' }).code).toBe(0);
  });

  test('r1 ①: marks match case-insensitively (SECURITY4 · [CROWN])', () => {
    expect(requiresOf({ title: 'SECURITY4 authz' }, { ...OWN, requires: { 'security4-human': ['security4'] } })).toEqual(['security4-human']);
    expect(requiresOf({ title: 'x', evidence: '[CROWN] sign' }, { ...OWN, requires: { crown: ['[crown]'] } })).toEqual(['crown']);
  });

  test('r1 ② ③: work claim cannot bypass the lane / requires guards · an unowned marked cell needs the tag too', () => {
    const cells = [cell('TC-MAIL-9', 'TC'), cell('LAND-REPAIR-9', undefined), cell('SEC', 'TC', { title: '보안4 authz' }), cell('FREE-SIGN', undefined, { title: '\u{1F451} 서명' })];
    const { d, writes } = deps(cells, true);
    for (const id of ['TC-MAIL-9', 'LAND-REPAIR-9', 'SEC', 'FREE-SIGN']) expect(workClaim('HAND-01', id, d).code).toBe(3);
    const pull = workNext('HAND-01', d, { handPull: true });
    expect(pull.code).toBe(3);
    expect(pull.code === 3 && pull.breakdown).toContain('off-pool-lane 2');
    expect(pull.code === 3 && pull.breakdown).toContain('requires 2');
    expect(writes).toEqual([]);
    const sec = deps([cell('SEC', 'TC', { title: '보안4 authz' })], true, ['security4-human']);
    expect(workClaim('HAND-01', 'SEC', sec.d).code).toBe(0);
    // split off = the pre-split claim (no new guards)
    // r1b must — a plain call (no handPull, no targetCell: DSP claim-for · HQ read model) keeps the guards too
    const plain = workNext('HAND-01', d);
    expect(plain.code).toBe(3);
    expect(writes).toEqual([]);
    // a coordinator caller keeps its own lanes
    expect(workNext('TC', deps([cell('TC-MAIL-9', undefined)], true).d).code).toBe(0);
    const off = deps([cell('LAND-REPAIR-9', undefined)], false);
    expect(workClaim('HAND-01', 'LAND-REPAIR-9', off.d).code).toBe(0);
  });
});
