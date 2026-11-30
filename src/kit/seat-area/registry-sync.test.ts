// HAND-TAB-ONE-CONTRACT 3/3 — the registry follows the live els panes · live-pane anomalies · dead-row prune · one scope rule.
// Expected values are independent literals (rule 11) · synthetic seat ids and hosts (resource-facts ratchet).
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { reconcileElsBindings, type SeatRegistryEntry } from '../../loops/seat-registry.js';
import { removeSeatRegistryRows, syncSeatRegistryFromEls } from '../../loops/msg-wake.js';
import { contractCardRows, pruneCandidates, seatContract, workScopeOf, type ContractLadder } from './contract.js';
import { loadSeatRoles } from './index.js';
import { buildFederationLadder } from '../../msg/hand-raise-ladder.js';
import { declaredSeatsOf } from './contract.js';

const policy = loadSeatRoles();
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmp = (): string => { const d = mkdtempSync(join(tmpdir(), 'registry-sync-')); dirs.push(d); return d; };

const row = (address: string, over: Partial<SeatRegistryEntry> = {}): SeatRegistryEntry => ({ address, host: 'local', wake: 'els', target: `els:w0/t0/${address.toLowerCase()}`, replyBody: 'agent', optIn: true, runtime: 'eln', ...over });

describe('ⓑ reconcileElsBindings — the live els list is the truth for local els rows', () => {
  test('stale els row → rebound (opt-in kept) · herdr row with an els pane → rebound (opt-in off) · gone pane → unbound · new seat → added', () => {
    const rows = [
      row('TC-H-01'),
      row('HAND-Q1', { wake: 'herdr', target: 'w8:p3', optIn: true, runtime: 'eln' }),
      row('TC-H-02'),
      row('FAR-1', { host: 'remote-b', wake: 'herdr', target: 'w5:p1', runtime: undefined }),
    ];
    const live = [
      { seat: 'TC-H-01', address: 'w1/t1/p1', kind: 'eln' },
      { seat: 'HAND-Q1', address: 'w1/t2/p2', kind: 'codex' },
      { seat: 'ADMIN', address: 'w1/t3/p3', kind: 'eln' },
      { seat: 'FAR-1', address: 'host-x:w9/t9/p9', kind: 'eln' },
    ];
    const { seats, changes } = reconcileElsBindings(rows, live);
    expect(changes.map((c) => `${c.seat} ${c.change} ${c.from ?? '-'} ${c.to ?? '-'}`)).toEqual([
      'TC-H-01 rebound els:w0/t0/tc-h-01 els:w1/t1/p1',
      'HAND-Q1 rebound w8:p3 els:w1/t2/p2',
      'HAND-Q1 runtime eln codex',
      'TC-H-02 unbound els:w0/t0/tc-h-02 -',
      'ADMIN added - els:w1/t3/p3',
    ]);
    const by = new Map(seats.map((s) => [s.address, s]));
    expect([by.get('TC-H-01')?.optIn, by.get('HAND-Q1')?.optIn, by.get('HAND-Q1')?.runtime, by.get('TC-H-02')?.wake, by.get('TC-H-02')?.target, by.get('ADMIN')?.optIn])
      .toEqual([true, false, 'codex', 'none', undefined, false]);
    // a remote row and a host-prefixed (federated) address are never touched
    expect(by.get('FAR-1')).toEqual(rows[3]);
  });

  test('a seat `els seat` just opened gets wake opt-in · two live panes for one seat = ambiguous, row left as is', () => {
    const opened = reconcileElsBindings([row('TC-H-01', { optIn: false })], [{ seat: 'TC-H-01', address: 'w1/t1/p1' }], new Set(['TC-H-01']));
    expect(opened.seats[0]).toMatchObject({ target: 'els:w1/t1/p1', optIn: true });
    const two = reconcileElsBindings([row('TC-H-01')], [{ seat: 'TC-H-01', address: 'w1/t1/p1' }, { seat: 'TC-H-01', address: 'w1/t1/p2' }]);
    expect([two.changes.map((c) => c.change), two.seats[0]]).toEqual([['ambiguous'], row('TC-H-01')]);
  });

  test('the writer applies it under the registry lock and leaves an unchanged file alone', () => {
    const d = tmp();
    const registryPath = join(d, 'seat-registry.json');
    writeFileSync(registryPath, JSON.stringify({ version: 1, seats: [row('TC-H-01')] }));
    const first = syncSeatRegistryFromEls([{ seat: 'TC-H-01', address: 'w1/t1/p1', kind: 'eln' }], new Set(), { registryPath, seatStateRoot: d });
    expect([first.written, (JSON.parse(readFileSync(registryPath, 'utf8')) as { seats: SeatRegistryEntry[] }).seats[0]?.target]).toEqual([true, 'els:w1/t1/p1']);
    const again = syncSeatRegistryFromEls([{ seat: 'TC-H-01', address: 'w1/t1/p1', kind: 'eln' }], new Set(), { registryPath, seatStateRoot: d });
    expect([again.written, again.changes]).toEqual([false, []]);
    expect(removeSeatRegistryRows(new Set(['TC-H-01', 'NOT-THERE']), { registryPath, seatStateRoot: d }).removed).toEqual(['TC-H-01']);
  });
});

describe('live-pane anomalies on the contract', () => {
  // A general hand name (HAND-<nn>): a legacy TC-H-* name would add its own `legacy-name` anomaly to these lists.
  const ladder: ContractLadder = { parentOf: () => 'OP', depthOf: (s) => (s === 'OP' ? 1 : s === 'TC' ? 2 : 3) };
  const base = { policy, ladder, defaultLeaseMin: 45, seatsRoot: '/x/hq' };
  test('stale-target and runtime-mismatch are named; a matching pane names nothing', () => {
    const binding = { address: 'HAND-01', host: 'local', target: 'els:w0/t0/p0', wake: 'els', runtime: 'eln' as const };
    const stale = seatContract('HAND-01', { ...base, binding, live: [{ seat: 'HAND-01', address: 'w1/t1/p1', kind: 'codex' }] });
    expect(stale.anomalies.map((a) => a.kind)).toEqual(['stale-target', 'runtime-mismatch']);
    expect(contractCardRows(stale).at(-1)).toBe('⚠ runtime-mismatch: HAND-01 row says eln but its live pane runs codex — the next els tab open / close records codex');
    const fine = seatContract('HAND-01', { ...base, binding: { ...binding, target: 'els:w1/t1/p1' }, live: [{ seat: 'HAND-01', address: 'w1/t1/p1', kind: 'eln' }] });
    expect(fine.anomalies).toEqual([]);
  });
  test('no-runtime now names the door that writes it', () => {
    const c = seatContract('HAND-01', { ...base, binding: { address: 'HAND-01', host: 'local', target: 'w8:p3', wake: 'herdr' } });
    expect(c.anomalies[0]?.reason).toBe("HAND-01 binding (herdr w8:p3) declares no runtime — `els seat HAND-01` (or any els tab open / close) writes the live pane's runtime into seat-registry.json");
  });
});

describe('dead unregistered rows', () => {
  test('only unregistered ∧ no live pane ∧ no open cell ∧ no ROLE.md ∧ (herdr: local and absent from the census)', () => {
    const b = (address: string, over: Partial<SeatRegistryEntry> = {}) => ({ address, host: 'local', wake: 'herdr', target: `w5:${address.toLowerCase()}`, ...over });
    const plan = pruneCandidates([
      b('GONE-1'), b('GONE-2', { wake: 'els', target: 'els:w0/t0/p0' }), b('TC-H-01'), b('LIVE-1'), b('HERDR-1'), b('FAR-1', { host: 'remote-b' }),
      b('CELL-1'), b('ROLE-1'), b('ALIAS-1', { host: 'this-box' }),
    ], { policy, live: [{ seat: 'LIVE-1', address: 'w1/t1/p1' }], herdrLive: new Set(['w5:herdr-1']), holders: new Set(['CELL-1']),
      hasRole: (s) => s === 'ROLE-1', isLocalHost: (h) => h === 'local' || h === 'this-box' });
    expect(plan.prune).toEqual(['GONE-1', 'GONE-2', 'ALIAS-1']);
    expect(plan.kept.map((k) => `${k.seat}:${k.why}`)).toEqual(['TC-H-01:registered', 'LIVE-1:live els pane', 'HERDR-1:live herdr pane',
      'FAR-1:herdr pane unknown (remote host or census unreadable)', 'CELL-1:holds an open board cell', 'ROLE-1:declared role file (ROLE.md)']);
    const unreadable = pruneCandidates([b('GONE-1')], { policy, live: [], herdrLive: null, holders: new Set(), hasRole: () => false });
    expect(unreadable.prune).toEqual([]);
  });
});

describe('one scope rule — a ladder coordinator is its own board even with a declared scope', () => {
  test('MVP-B as an els workspace coordinator: scope MVP-B and ✋ OP (the card and the ladder agree)', () => {
    const l = buildFederationLadder({ hq: 'OP', spaces: [{ coordinator: 'MVP-B', seats: [] }], declared: declaredSeatsOf(policy) });
    expect(workScopeOf('MVP-B', policy, l)).toEqual({ scope: 'MVP-B', source: 'coordinator' });
    expect(seatContract('MVP-B', { policy, ladder: l, defaultLeaseMin: 45, seatsRoot: '/x/hq' }).handRaise).toBe('OP');
    const hand = buildFederationLadder({ hq: 'OP', spaces: [{ coordinator: 'TC', seats: ['MVP-B'] }], declared: declaredSeatsOf(policy) });
    expect(workScopeOf('MVP-B', policy, hand)).toEqual({ scope: 'TC', source: 'ladder' }); // DSP-DISPATCHER: no declared scope — the pane's ladder
  });
  test('ADMIN is declared: a hand outside the pool, its board OP', () => {
    const l = buildFederationLadder({ hq: 'OP', spaces: [], declared: declaredSeatsOf(policy) });
    const c = seatContract('ADMIN', { policy, ladder: l, defaultLeaseMin: 45, seatsRoot: '/x/hq' });
    expect([c.registered, c.kind, c.pool, c.scope, c.handRaise]).toEqual([true, 'hand', false, 'OP', 'OP']);
  });
  // BRD = 판·피처 서브 조율자 (CEO 11-30 · was BOARD)
  test('BRD is declared like ADMIN: a hand outside the pool, its board OP', () => {
    const l = buildFederationLadder({ hq: 'OP', spaces: [], declared: declaredSeatsOf(policy) });
    const c = seatContract('BRD', { policy, ladder: l, defaultLeaseMin: 45, seatsRoot: '/x/hq' });
    expect([c.registered, c.kind, c.pool, c.scope, c.handRaise]).toEqual([true, 'hand', false, 'OP', 'OP']);
  });
});
