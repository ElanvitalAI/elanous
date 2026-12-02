// FEDERATION-DYNAMIC-HANDS (#41642) moved hand seats out of `seats:` into `dynamic.hands` (snapshot · match globs). Every
// reader of «the federation's declared seats» must still see them — otherwise HAND-CC-* / HAND-AGY-* (hands not in the seat
// registry) stop being valid checklist owners (`잘못된 담당`) and trusted mail senders. Test universe: temp home only.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dynamicHandSeatIds, isDynamicHandSeat, readWorkspaceFile } from '../els/workspace-config.js';
import type { ChecklistItem } from '../release-loop/checklist.js';
import { liveHandPool } from '../seat/hand-pool-live.js';
import { seatAssign, type SeatAssignDeps } from '../seat/seat-assign.js';
import { seatVeto, type SeatVetoDeps } from '../seat/seat-veto.js';
import { loadFederationLadder } from './hand-raise-ladder.js';
import { declaredFederationSeats, declaredFederationSeatsStrict, isDeclaredDynamicHandSeat, isDeclaredFederationSeat } from './seat-mail-trust.js';

const DYNAMIC = `version: 1
seats: { OP: {}, TC: {} }
spaces:
  OP: { coordinator: OP, seats: [TC] }
dynamic:
  hands:
    owner: GUARDIAN
    source: hand-pool
    space: HND
    snapshot:
      note: reference only
      hands:
        - { id: HAND-CC-3, runtime: claude, host: local }
        - { id: hand-agy-1, runtime: agy, host: local }
`;
const NO_DYNAMIC = `version: 1
seats: { OP: {}, TC: {} }
spaces:
  OP: { coordinator: OP, seats: [TC] }
`;

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
function universe(yaml: string): { home: string; cwd: string; stateRoot: string } {
  const root = mkdtempSync(join(tmpdir(), 'fed-dyn-hands-')); roots.push(root);
  const home = join(root, 'home'); const cwd = join(root, 'cwd'); const stateRoot = join(root, 'seat-state');
  mkdirSync(join(home, '.elanous'), { recursive: true }); mkdirSync(cwd, { recursive: true }); mkdirSync(stateRoot, { recursive: true });
  writeFileSync(join(home, '.elanous', 'federation.yaml'), yaml);
  writeFileSync(join(stateRoot, 'seat-registry.json'), JSON.stringify({ version: 1, seats: [] }));
  return { home, cwd, stateRoot };
}

describe('dynamic hands are declared seats', () => {
  test('dynamicHandSeatIds reads snapshot.hands ids (upper-cased) · none without dynamic.hands', () => {
    const u = universe(DYNAMIC);
    const decl = readWorkspaceFile(u.cwd, u.home);
    expect(decl.errors).toEqual([]);
    expect(dynamicHandSeatIds(decl.config)).toEqual(['HAND-CC-3', 'HAND-AGY-1']);
    const plain = universe(NO_DYNAMIC);
    expect(dynamicHandSeatIds(readWorkspaceFile(plain.cwd, plain.home).config)).toEqual([]);
  });

  test('isDynamicHandSeat follows dynamic.hands.match (default HAND-*) — a hand opened after the last export counts', () => {
    const decl = readWorkspaceFile(universe(DYNAMIC).cwd, roots.at(-1) ? join(roots.at(-1)!, 'home') : '');
    expect(isDynamicHandSeat(decl.config, 'HAND-CC-9')).toBe(true);
    expect(isDynamicHandSeat(decl.config, 'hand-agy-7')).toBe(true);
    expect(isDynamicHandSeat(decl.config, 'TC')).toBe(false);
    expect(isDynamicHandSeat(decl.config, 'XHAND-1')).toBe(false);
    const plain = universe(NO_DYNAMIC);
    expect(isDynamicHandSeat(readWorkspaceFile(plain.cwd, plain.home).config, 'HAND-CC-3')).toBe(false);
  });

  test('seat-mail trust: the declared set includes the snapshot hands (cached and strict readers)', () => {
    const u = universe(DYNAMIC);
    const loose = declaredFederationSeats({ ...u, now: 1 });
    expect(['OP', 'TC', 'HAND-CC-3', 'HAND-AGY-1'].every(s => loose.has(s))).toBe(true);
    const strict = declaredFederationSeatsStrict(u);
    expect(strict && ['HAND-CC-3', 'HAND-AGY-1'].every(s => strict.has(s))).toBe(true);
  });
});

const DYNAMIC_WITH_HND = `version: 1
seats: { OP: {}, TC: {}, DSP: {} }
spaces:
  OP: { coordinator: OP, seats: [TC] }
  HND: { coordinator: DSP, seats: [] }
dynamic:
  hands:
    owner: GUARDIAN
    source: hand-pool
    space: HND
    snapshot:
      note: reference only
      hands:
        - { id: HAND-CC-1, runtime: claude, host: local }
        - { id: HAND-AGY-1, runtime: agy, host: local }
`;

function assignDepsFor(u: { home: string; cwd: string; stateRoot: string }): SeatAssignDeps {
  const item: ChecklistItem = {
    id: 'CELL-DYN-1',
    title: 'dynamic hand lookup test cell',
    status: 'yellow',
    priority: 'P0',
    doneCriterion: 'passes test',
    updatedAt: '2026-12-01T18:00:00.000Z',
    updatedBy: 'OP',
  };
  return {
    now: () => new Date('2026-12-01T18:30:00.000Z'),
    coordinators: () => ({ hq: 'OP', spaces: ['TC', 'DSP'] }),
    federationSeats: () => declaredFederationSeats({ ...u, now: Date.parse('2026-12-01T18:30:00.000Z') }),
    isDynamicHand: seat => isDeclaredDynamicHandSeat(seat, u),
    findCell: (cellId) => (cellId === item.id ? { version: '0.4.3', item } : undefined),
    writers: () => [],
    assign: () => ({ from: null, outcome: 'assigned' }),
    post: () => ({ id: 101 }),
    wake: async () => ({ result: 'skipped', reason: 'test' }),
    pool: () => ({ hosts: [], scope: 'test', source: 'code-default' }),
  };
}

describe('FED-DYNAMIC-HANDS-SEAT-LOOKUP — seatAssign, seatVeto, ladder, and hand pool', () => {
  test('isDeclaredFederationSeat and seatAssign accept HAND-CC and HAND-AGY (snapshot and match-glob) with 0 unknown-seat refusals, while still rejecting unknown seats', async () => {
    const u = universe(DYNAMIC_WITH_HND);
    expect(isDeclaredDynamicHandSeat('HAND-CC-1', u)).toBe(true);
    expect(isDeclaredDynamicHandSeat('HAND-AGY-3', u)).toBe(true);
    expect(isDeclaredDynamicHandSeat('NOBODY', u)).toBe(false);
    expect(isDeclaredFederationSeat('HAND-CC-1', { ...u, now: 1 })).toBe(true);
    expect(isDeclaredFederationSeat('HAND-AGY-3', { ...u, now: 1 })).toBe(true);
    expect(isDeclaredFederationSeat('NOBODY', { ...u, now: 1 })).toBe(false);

    const deps = assignDepsFor(u);
    const ccRes = await seatAssign({ seat: 'HAND-CC-1', cellId: 'CELL-DYN-1', actor: 'OP' }, deps);
    expect(ccRes.ok).toBe(true);
    if (ccRes.ok) expect(ccRes.seat).toBe('HAND-CC-1');

    // HAND-AGY-3 is not in snapshot.hands yet, but matches dynamic.hands.match (HAND-*)
    const agyRes = await seatAssign({ seat: 'HAND-AGY-3', cellId: 'CELL-DYN-1', actor: 'OP' }, deps);
    expect(agyRes.ok).toBe(true);
    if (agyRes.ok) expect(agyRes.seat).toBe('HAND-AGY-3');

    const badRes = await seatAssign({ seat: 'NOBODY', cellId: 'CELL-DYN-1', actor: 'OP' }, deps);
    expect(badRes.ok).toBe(false);
    if (!badRes.ok) expect(badRes.code).toBe('unknown-seat');

    // Without dynamic.hands declaration, an unlisted HAND-CC-1 is still refused as unknown-seat
    const plain = universe(NO_DYNAMIC);
    expect(isDeclaredFederationSeat('HAND-CC-1', { ...plain, now: 1 })).toBe(false);
    const plainRes = await seatAssign({ seat: 'HAND-CC-1', cellId: 'CELL-DYN-1', actor: 'OP' }, assignDepsFor(plain));
    expect(plainRes.ok).toBe(false);
    if (!plainRes.ok) expect(plainRes.code).toBe('unknown-seat');
  });

  test('seatVeto accepts dynamic hands (snapshot and match-glob) and rejects unknown seats', () => {
    const u = universe(DYNAMIC_WITH_HND);
    const item: ChecklistItem = {
      id: 'CELL-DYN-2',
      title: 'veto target',
      status: 'yellow',
      owner: 'HAND-CC-1',
      updatedAt: '2026-12-01T18:00:00.000Z',
      updatedBy: 'OP',
    };
    const deps: SeatVetoDeps = {
      findCell: (id) => (id === item.id ? { version: '0.4.3', item } : undefined),
      liveStewardScope: () => 'DSP',
      federationSeats: () => declaredFederationSeats({ ...u, now: 1 }),
      isDynamicHand: seat => isDeclaredDynamicHandSeat(seat, u),
      swapOwner: (_v, _c, i) => ({ outcome: 'swapped', owner: i.to }),
      post: () => ({ id: 202 }),
      hq: 'OP',
    };

    const okSnap = seatVeto({ cellId: 'CELL-DYN-2', actor: 'OP', to: 'HAND-AGY-1', reason: 'rebalance' }, deps);
    expect(okSnap.ok).toBe(true);
    const okGlob = seatVeto({ cellId: 'CELL-DYN-2', actor: 'OP', to: 'HAND-AGY-3', reason: 'rebalance' }, deps);
    expect(okGlob.ok).toBe(true);
    const bad = seatVeto({ cellId: 'CELL-DYN-2', actor: 'OP', to: 'NOBODY', reason: 'rebalance' }, deps);
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.code).toBe('unknown-seat');
  });

  test('loadFederationLadder attaches dynamic.hands.snapshot seats under dynamic.hands.space coordinator, and liveHandPool discovers live match-glob panes', async () => {
    const u = universe(DYNAMIC_WITH_HND);
    const ladder = loadFederationLadder({ cwd: u.cwd, home: u.home, journalPath: join(u.stateRoot, 'no-journal.json') });
    expect(ladder.parentOf('HAND-CC-1')).toBe('DSP');
    expect(ladder.parentOf('HAND-AGY-1')).toBe('DSP');
    expect(ladder.depthOf('HAND-CC-1')).toBe(3);

    const nowMs = Date.parse('2026-12-01T18:30:00.000Z');
    const pool = await liveHandPool({
      ...u,
      now: nowMs,
      panes: [
        { seat: 'HAND-CC-1', status: { state: 'IDLE', since: nowMs } },
        { seat: 'HAND-CC-9', status: { state: 'IDLE', since: nowMs } },
        { seat: 'XHAND-1', status: { state: 'IDLE', since: nowMs } },
      ],
    });
    const poolSeats = pool.map(e => e.seat);
    expect(poolSeats).toContain('HAND-CC-1');
    expect(poolSeats).toContain('HAND-CC-9');
    expect(poolSeats).not.toContain('XHAND-1');
  });
});
