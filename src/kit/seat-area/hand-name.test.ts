// HAND-NAME-GENERAL — general names (seat-roles.yaml naming) · one alias table (seat-registry.json `aliases`) that mail,
// cell owners and live tabs follow · `eln seat rename`. Expected values are independent literals (rule 11).
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { contractCardRows, generalName, nextGeneralHandName, renameTargetName, seatContract, type ContractLadder } from './contract.js';
import { loadSeatRoles, parseSeatRoles, seatTakesCell } from './index.js';
import { aliasMapOf, readSeatRegistry, reconcileElsBindings, type SeatRegistryEntry } from '../../loops/seat-registry.js';
import { renameSeatRegistryRow } from '../../loops/msg-wake.js';
import { canonicalSeatId, setSeatAliasReader } from '../../msg/msg-store.js';
import { workNext, type BoardCell } from '../../steward/space/work-next.js';

const policy = loadSeatRoles();
const dirs: string[] = [];
afterEach(() => { setSeatAliasReader(null); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmp = (): string => { const d = mkdtempSync(join(tmpdir(), 'hand-name-')); dirs.push(d); return d; };

describe('general names (seat-roles.yaml naming)', () => {
  test('HAND-<nn> and JUD-<n> are general; a space, runtime or use in the name is not', () => {
    expect(generalName('HAND-01', policy)).toEqual({ ok: true, kind: 'hand', n: 1 });
    expect(generalName('hand-12', policy)).toEqual({ ok: true, kind: 'hand', n: 12 });
    expect(generalName('JUD-3', policy)).toEqual({ ok: true, kind: 'judge', n: 3 });
    for (const bad of ['TC-H-01', 'HAND-GROK-1', 'HAND-ELN-ELS', 'HAND-1', 'HAND-001', 'HAND-00', 'JUD-B', 'MVP-B', 'UX-H-12']) expect([bad, generalName(bad, policy).ok]).toEqual([bad, false]);
  });
  test('rename target: a general name, or a seat declared by its exact key (BRD · ADMIN) — never a glob row or an undeclared word', () => {
    expect(renameTargetName('HAND-03', policy)).toEqual({ ok: true, kind: 'hand', n: 3 });
    expect(renameTargetName('brd', policy)).toEqual({ ok: true, kind: 'declared' });
    expect(renameTargetName('ADMIN', policy)).toEqual({ ok: true, kind: 'declared' });
    for (const bad of ['BOARD', 'HAND-*', 'TC-H-07', 'ZZ-NEW']) expect([bad, renameTargetName(bad, policy).ok]).toEqual([bad, false]);
  });
  test('the next free name skips taken names and aliases; no naming rule = no name', () => {
    expect(nextGeneralHandName(new Set(['HAND-01', 'HAND-02', 'HAND-04']), policy)).toBe('HAND-03');
    expect(nextGeneralHandName(new Set(), parseSeatRoles('version: 1\nseats: {}\n'))).toBeNull();
    expect(() => parseSeatRoles('version: 1\nnaming:\n  hand: { prefix: hand, digits: 2 }\n  judge: { prefix: JUD }\n')).toThrow('naming.hand.prefix must be an upper-case word');
    expect(policy.hands).toEqual({ homeWorkspace: 'HND' });
  });
  test('a registered hand with a legacy name is flagged; an unregistered one is only «unregistered»', () => {
    const ladder: ContractLadder = { parentOf: () => 'TC', depthOf: () => 3 };
    const base = { policy, ladder, defaultLeaseMin: 45, seatsRoot: '/x/hq' };
    expect(seatContract('HAND-TUI-Q', base).anomalies.map((a) => a.kind)).toEqual(['legacy-name']);
    expect(seatContract('TC-H-07', base).anomalies.map((a) => a.kind)).toEqual(['legacy-name']);
    expect(seatContract('HAND-07', base).anomalies).toEqual([]);
    expect(seatContract('ZZ-OLD-1', base).anomalies.map((a) => a.kind)).toEqual(['unregistered']);
  });
  test('a shared hand card: the pool, every board, ✋ to the owner of the cell', () => {
    const ladder: ContractLadder = { parentOf: () => 'TC', depthOf: () => 3 };
    const rows = contractCardRows(seatContract('HAND-07', { policy, ladder, defaultLeaseMin: 45, seatsRoot: '/x/hq' }));
    expect(rows[0]).toBe('등록: seat-roles.yaml HAND-* · kind hand · pool true');
    expect(rows[3]).toBe('범위(work next): 공용 풀 — 모든 조율자 판에서 영역·스킬로 당김 (집 보드 TC 먼저 · 현재 판 먼저) — 일 받기 = `eln work next`');
    expect(rows[7]).toBe('✋: 그 칸 주인 조율자 (주인 없는 칸 = TC) — 막힘 = `eln work block <칸> --on <기다리는 자리> --reason "<한 줄>"` (칸은 주인 보드로 돌아감)');
  });
});

describe('one alias table — seat-registry.json `aliases`', () => {
  const row = (address: string, over: Partial<SeatRegistryEntry> = {}): SeatRegistryEntry => ({ address, host: 'local', wake: 'els', target: 'els:w1/t1/p1', replyBody: 'agent', optIn: true, runtime: 'eln', ...over });
  test('parsed, upper-cased, and one name maps to one seat', () => {
    const ok = readSeatRegistry('x', JSON.stringify({ version: 1, seats: [row('HAND-01', { aliases: ['tc-old-1'] })] }));
    expect(ok.status === 'ready' && [...aliasMapOf(ok.registry.seats)]).toEqual([['TC-OLD-1', 'HAND-01']]);
    expect(readSeatRegistry('x', JSON.stringify({ version: 1, seats: [row('HAND-01', { aliases: ['HAND-02'] }), row('HAND-02')] }))).toEqual({ status: 'invalid', reason: 'alias HAND-02 of HAND-01 is a seat address' });
    expect(readSeatRegistry('x', JSON.stringify({ version: 1, seats: [row('HAND-01', { aliases: ['OLD'] }), row('HAND-02', { aliases: ['OLD'] })] }))).toEqual({ status: 'invalid', reason: 'alias OLD belongs to HAND-01 and HAND-02' });
  });
  test('mail addresses, cell owners and a caller under the old name resolve to the renamed seat', () => {
    setSeatAliasReader(() => new Map([['TC-OLD-1', 'HAND-01']]));
    expect([canonicalSeatId('tc-old-1'), canonicalSeatId('HAND-01'), canonicalSeatId('COO')]).toEqual(['HAND-01', 'HAND-01', 'OP']);
    const cell = { id: 'C-1', title: 'held under the old name', owner: 'TC-OLD-1' };
    expect(seatTakesCell('HAND-01', cell, policy)).toEqual({ ok: true, rule: 'owner (HAND-01 holds C-1)', area: true });
    const cells: BoardCell[] = [{ id: 'C-1', title: 'mine under my old name', status: 'yellow', owner: 'TC-OLD-1', priority: 'P1', updatedAt: '2026-11-29T00:00:00.000Z' }];
    const deps = { now: () => Date.parse('2026-11-29T01:00:00.000Z'), version: '9.9.9', cells: () => cells, scopeOf: () => 'TC', lastActiveMs: () => undefined, swap: () => ({ outcome: 'swapped' as const }) };
    expect(workNext('HAND-01', deps)).toMatchObject({ code: 4, cell: { id: 'C-1' } });
    expect(workNext('TC-OLD-1', deps)).toMatchObject({ code: 4, cell: { id: 'C-1' } });
  });
  test('a live tab still under the old name binds to the renamed row; when it closes the row unbinds (the name retires)', () => {
    const rows = [row('HAND-01', { aliases: ['TC-OLD-1'], target: 'els:w0/t0/p0' })];
    const open = reconcileElsBindings(rows, [{ seat: 'TC-OLD-1', address: 'w1/t1/p7', kind: 'eln' }]);
    expect([open.changes.map((c) => `${c.seat} ${c.change}`), open.seats.map((s) => `${s.address} ${s.target} ${s.aliases?.join(',')}`)]).toEqual([['HAND-01 rebound'], ['HAND-01 els:w1/t1/p7 TC-OLD-1']]);
    const closed = reconcileElsBindings(open.seats, []);
    expect(closed.seats.map((s) => `${s.address} ${s.wake} ${s.aliases?.join(',')}`)).toEqual(['HAND-01 none TC-OLD-1']);
  });
  test('rename: the row keeps its binding, the old name joins its aliases; a taken name is refused', () => {
    const d = tmp();
    const registryPath = join(d, 'seat-registry.json');
    writeFileSync(registryPath, JSON.stringify({ version: 1, seats: [row('TC-OLD-1'), row('HAND-02')] }));
    const r = renameSeatRegistryRow('tc-old-1', 'HAND-01', { registryPath, seatStateRoot: d });
    expect(r.row).toEqual({ ...row('HAND-01'), aliases: ['TC-OLD-1'] });
    expect((JSON.parse(readFileSync(registryPath, 'utf8')) as { seats: Array<{ address: string }> }).seats.map((s) => s.address)).toEqual(['HAND-01', 'HAND-02']);
    expect(() => renameSeatRegistryRow('HAND-01', 'HAND-02', { registryPath, seatStateRoot: d })).toThrow('HAND-02 is already a seat or an alias');
    expect(() => renameSeatRegistryRow('HAND-02', 'TC-OLD-1', { registryPath, seatStateRoot: d })).toThrow('TC-OLD-1 is already a seat or an alias');
  });
});
