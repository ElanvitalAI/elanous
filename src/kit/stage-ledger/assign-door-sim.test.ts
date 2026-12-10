// ASSIGN-ONE-DOOR (0.4.1 P0 · 대표 11-30 20:4x · 우산 STAGE-LEDGER-1TO1) — four scenes, seeds 1~5, two engines each:
// A = the pure rules (kit/stage-ledger assignRows · vacancies · DSP withVacancyRank ⊕ pairs · workNext / workClaim / workBlock)
// B = the real checklist ledger in an isolated config dir (claimItem · assignItem · swapOwnerIf · setWriterIf write the assign
//     stage ledger through the door) read back with readStage.
// Expected values are literals (paths · outcomes · minutes), never computed from the product's tables.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { resetElanousConfigDir, setElanousConfigDir } from '../../elanous-config-dir.js';
import { addItem, assignItem, listChecklist, setWriterIf, swapOwnerIf } from '../../release-loop/checklist.js';
import { pairs, type Cell, type Hand } from '../../loop-agent/bodies/hand-steward.js';
import { workNext, type BoardCell, type WorkNextDeps } from '../../steward/space/work-next.js';
import { seatAssign } from '../../seat/seat-assign.js';
import { workClaim } from './work-claim.js';
import { workBlock } from '../../steward/space/cell-block.js';
import { pathCounts, projectStage, readStage } from './index.js';
import { FALLBACK_ASSIGN_POLICY, NEVER_WORK_KINDS, withVacancyRank, assignRefusal, assignRows, liveAssignPolicy, openVacancies, parseAssignPolicy, recordAssign, vacancies, type AssignRequest } from './assign.js';

const SEEDS = [1, 2, 3, 4, 5];
function rng(seed: number): () => number { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; }; }
const pick = <T>(r: () => number, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!;
const T0 = Date.parse('2026-11-30T12:00:00.000Z');
const P = FALLBACK_ASSIGN_POLICY;
const ROOT = resolve(import.meta.dir, '../../..');

let dir = '';
afterEach(() => { resetElanousConfigDir(); if (dir) rmSync(dir, { recursive: true, force: true }); dir = ''; });
function isolated(): string { dir = mkdtempSync(join(tmpdir(), 'assign-door-')); setElanousConfigDir(dir); return dir; }

describe('assign.yaml — one stage · one door · one owner', () => {
  test('the file parses: owner = door = DSP · force needs a reason · P0 vacancy in 10 min', () => {
    const doc = parse(readFileSync(join(ROOT, 'graphs/policies/stage-ledger/assign.yaml'), 'utf8'));
    const { policy, errors } = parseAssignPolicy(doc);
    expect(errors).toEqual([]);
    expect(policy!.owner).toBe('DSP');
    expect(policy!.door).toBe('DSP');
    expect(policy!.forceRequiresReason).toBe(true);
    expect(policy!.vacancyPriorities).toEqual(['P0']);
    expect(policy!.reassignWithinMin).toBe(10);
    expect(policy!.paths.map(p => p.id)).toEqual(['dsp', 'cos-auto', 'tc-legacy', 'op-assign', 'op-force', 'self-claim', 'other']);
    expect(liveAssignPolicy().errors).toEqual([]);
  });
  test('never-dispatch kinds: assign.yaml = dispatch.yaml = work next', () => {
    const assign = parse(readFileSync(join(ROOT, 'graphs/policies/stage-ledger/assign.yaml'), 'utf8')).never_dispatch_kinds;
    const dispatch = parse(readFileSync(join(ROOT, 'graphs/policies/dispatch.yaml'), 'utf8')).route.never_dispatch_kinds;
    expect(assign).toEqual(['umbrella', 'decision']);
    expect(dispatch).toEqual(['umbrella', 'decision']);
    expect([...NEVER_WORK_KINDS]).toEqual(['umbrella', 'decision']);
  });
  test('a door that is not the owner is refused', () => {
    expect(parseAssignPolicy({ version: 1, stage: 'assign', owner: 'DSP', door: 'OP', paths: [{ id: 'other' }], vacancy: { priorities: ['P0'], reassign_within_min: 10, overdue_case_owner: 'OP' }, never_dispatch_kinds: ['umbrella'] }).errors)
      .toContain('door: OP must be the owner DSP (one stage · one door · one owner)');
  });
});

// ── scene 1: five paths, one ledger line each ────────────────────────────────────────────────────────────────────────
const FIVE: ReadonlyArray<{ path: string; req: (cell: string, hand: string) => AssignRequest }> = [
  { path: 'dsp', req: (cell, hand) => ({ version: '9.9.1', cell, via: 'writer', field: 'writer', actor: 'DSP', reason: 'claim-for', from: null, to: hand }) },
  { path: 'op-assign', req: (cell, hand) => ({ version: '9.9.1', cell, via: 'assign', field: 'owner', actor: 'OP', reason: 'seat assign by OP', from: 'OP', to: hand, force: true }) },
  { path: 'self-claim', req: (cell, hand) => ({ version: '9.9.1', cell, via: 'writer', field: 'writer', actor: hand, reason: 'work next', from: null, to: hand }) },
  { path: 'cos-auto', req: (cell, hand) => ({ version: '9.9.1', cell, via: 'swap', field: 'writer', actor: 'COS', reason: 'auto-answer:A', from: hand, to: null }) },
  { path: 'tc-legacy', req: (cell, hand) => ({ version: '9.9.1', cell, via: 'assign', field: 'owner', actor: 'TC', reason: 'old TC assignment', from: 'TC', to: hand }) },
];

describe('scene 1 — every one of the five paths is one line of the DSP door ledger', () => {
  for (const seed of SEEDS) {
    test(`seed ${seed} — A pure`, () => {
      const r = rng(seed);
      const order = [...FIVE].sort(() => r() - 0.5);
      const rows = order.flatMap((p, i) => assignRows(P, p.req(`CELL-${seed}-${i}`, `HAND-0${1 + Math.floor(r() * 8)}`), 'done', new Date(T0 + i * 60_000)));
      const { lines } = projectStage(rows);
      expect(lines.length).toBe(5);
      expect(pathCounts(lines)).toEqual({ dsp: 1, 'op-assign': 1, 'self-claim': 1, 'cos-auto': 1, 'tc-legacy': 1 });
      for (const l of lines) { expect(l.actor.length).toBeGreaterThan(0); expect(l.reason.length).toBeGreaterThan(0); expect(l.outcome).toBe('done'); }
    });
    test(`seed ${seed} — B ledger`, () => {
      const root = isolated();
      const r = rng(seed);
      const hand = `HAND-0${1 + Math.floor(r() * 8)}`;
      for (const id of ['A', 'B', 'C', 'D']) addItem('9.9.1', { id: `${id}-${seed}`, title: id, owner: id === 'D' ? 'TC' : 'OP', priority: 'P1' });
      expect(setWriterIf('9.9.1', `A-${seed}`, { expectedOwner: 'OP', expectedWriter: null, to: hand, actor: 'DSP', reason: 'claim-for' }).outcome).toBe('swapped');
      expect(assignItem('9.9.1', `B-${seed}`, 'HAND-09', { actor: 'OP', reason: 'OP: demo path', force: true }).outcome).toBe('assigned');
      expect(swapOwnerIf('9.9.1', `C-${seed}`, { expectedOwner: 'OP', to: 'HAND-10', actor: 'HAND-10', reason: 'work next' }).outcome).toBe('swapped');
      expect(assignItem('9.9.1', `D-${seed}`, 'HAND-11', { actor: 'TC', reason: 'old TC assignment' }).outcome).toBe('assigned');
      recordAssign({ version: '9.9.1', cell: `A-${seed}`, via: 'swap', field: 'writer', actor: 'COS', reason: 'auto-answer:A-release', from: hand, to: null }, 'done');
      const { lines } = projectStage(readStage(root, 'assign'));
      expect(pathCounts(lines)).toEqual({ dsp: 1, 'op-assign': 1, 'self-claim': 1, 'tc-legacy': 1, 'cos-auto': 1 });
      expect(lines.every(l => l.outcome === 'done')).toBe(true);
    });
  }
});

// ── scene 2: a P0 writer empties → DSP reassigns within 10 min ────────────────────────────────────────────────────────
const cellOf = (id: string, over: Partial<Cell> = {}): Cell => ({ id, title: id, status: 'yellow', priority: 'P1', paths: [], ...over });

describe('scene 2 — a P0 cell whose writer empties is refilled by DSP within 10 minutes', () => {
  for (const seed of SEEDS) {
    test(`seed ${seed} — A pure (DSP ranks the vacancy first · the fill closes it · an unfilled one is overdue at 11 min)`, () => {
      const r = rng(seed);
      const vacated = `P0-VAC-${seed}`;
      const others = Array.from({ length: 3 + Math.floor(r() * 4) }, (_, i) => cellOf(`OTHER-${seed}-${i}`, { priority: pick(r, ['P0', 'P1', 'P2']), rank: i }));
      const cells = withVacancyRank([...others, cellOf(vacated, { priority: 'P0', owner: 'OP', coordinatorHeld: true, rank: others.length + 5 })], new Set([vacated]));
      const hands: Hand[] = [{ seat: 'HAND-07', state: 'idle', since: T0 - 30 * 60_000 }];
      expect(pairs(hands, cells, {})[0]!.cell.id).toBe(vacated);
      const release = assignRows(P, { version: '9.9.1', cell: vacated, via: 'writer', field: 'writer', actor: 'HAND-03', reason: 'work release', from: 'HAND-03', to: null, priority: 'P0' }, 'done', new Date(T0), { vacancy: true });
      expect(release.filter(x => x.phase === 'event').length).toBe(1);
      const k = 1 + Math.floor(r() * 9); // DSP tick inside the window: 1..9 min
      const fill = assignRows(P, { version: '9.9.1', cell: vacated, via: 'writer', field: 'writer', actor: 'DSP', reason: 'claim-for', from: null, to: 'HAND-07', priority: 'P0' }, 'done', new Date(T0 + k * 60_000));
      const v = vacancies([...release, ...fill], T0 + k * 60_000)[0]!;
      expect(v.filledBy).toBe('HAND-07');
      expect((Date.parse(v.filledAt!) - Date.parse(v.at)) / 60_000).toBeLessThanOrEqual(10);
      expect(openVacancies([...release], T0 + 11 * 60_000)[0]!.overdue).toBe(true);
      expect(openVacancies([...release], T0 + 9 * 60_000)[0]!.overdue).toBe(false);
    });
    test(`seed ${seed} — B ledger (release · a pushed move · the refill)`, () => {
      const root = isolated();
      const r = rng(seed);
      const hand = `HAND-0${1 + Math.floor(r() * 8)}`;
      addItem('9.9.1', { id: 'LAND-AUTHOR', title: 'p0 a', owner: 'OP', priority: 'P0' });
      addItem('9.9.1', { id: 'OTHER-P0', title: 'p0 b', owner: 'OP', priority: 'P0' });
      addItem('9.9.1', { id: 'P2-CELL', title: 'p2', owner: 'OP', priority: 'P2' });
      // a release (the hand returns the cell) → one vacancy
      setWriterIf('9.9.1', 'LAND-AUTHOR', { expectedOwner: 'OP', expectedWriter: null, to: hand, actor: hand, reason: 'work next' });
      setWriterIf('9.9.1', 'LAND-AUTHOR', { expectedOwner: 'OP', expectedWriter: hand, to: null, actor: hand, reason: 'work release' });
      expect(openVacancies(readStage(root, 'assign'), Date.now()).map(v => v.cell)).toEqual(['LAND-AUTHOR']);
      // DSP refills it → closed
      setWriterIf('9.9.1', 'LAND-AUTHOR', { expectedOwner: 'OP', expectedWriter: null, to: 'HAND-12', actor: 'DSP', reason: 'claim-for' });
      expect(openVacancies(readStage(root, 'assign'), Date.now())).toEqual([]);
      // a pushed move: HAND-12 is assigned another cell → its P0 writer row empties (a vacancy, not a silent hold)
      assignItem('9.9.1', 'P2-CELL', 'HAND-12', { actor: 'OP', reason: 'OP moves HAND-12' });
      expect(listChecklist('9.9.1').items.find(i => i.id === 'LAND-AUTHOR')!.writer).toBeUndefined();
      expect(openVacancies(readStage(root, 'assign'), Date.now()).map(v => v.cell)).toEqual(['LAND-AUTHOR']);
      // a P2 writer that empties is not a vacancy
      setWriterIf('9.9.1', 'OTHER-P0', { expectedOwner: 'OP', expectedWriter: null, to: 'HAND-13', actor: 'HAND-13', reason: 'work next' });
      expect(openVacancies(readStage(root, 'assign'), Date.now()).map(v => v.cell)).toEqual(['LAND-AUTHOR']);
    });
  }
});

// ── scene 3: a forced assignment with no reason is refused ────────────────────────────────────────────────────────────
describe('scene 3 — a forced assignment without a reason is refused (and recorded)', () => {
  for (const seed of SEEDS) {
    test(`seed ${seed} — A pure`, () => {
      const r = rng(seed);
      const blank = pick(r, ['', ' ', '\t', '  \n']);
      expect(assignRefusal(P, { force: true, reason: blank, cell: `C-${seed}` })).toContain('needs a reason');
      expect(assignRefusal(P, { force: true, reason: 'OP approved the move', cell: `C-${seed}` })).toBeUndefined();
      expect(assignRefusal(P, { force: false, reason: blank, cell: `C-${seed}` })).toBeUndefined();
    });
    test(`seed ${seed} — B seat assign (a human --force with no --why is refused before any guard or write)`, async () => {
      isolated();
      const r = await seatAssign({ seat: 'HAND-09', cellId: `ANY-${seed}`, actor: 'OP', force: true }, {} as Parameters<typeof seatAssign>[1]);
      expect(r).toMatchObject({ ok: false, code: 'force-needs-reason' });
    });
    test(`seed ${seed} — B ledger`, () => {
      const root = isolated();
      addItem('9.9.1', { id: `F-${seed}`, title: 'f', owner: 'HAND-01', priority: 'P0' });
      expect(() => assignItem('9.9.1', `F-${seed}`, 'HAND-02', { actor: 'OP', reason: '', force: true })).toThrow('사유');
      expect(listChecklist('9.9.1').items.find(i => i.id === `F-${seed}`)!.owner).toBe('HAND-01');
      const { lines } = projectStage(readStage(root, 'assign'));
      expect(lines.map(l => [l.path, l.outcome])).toEqual([['op-assign', 'refused']]);
    });
  }
});

// ── scene 4: `work next` never returns an umbrella cell ───────────────────────────────────────────────────────────────
function board(seed: number): BoardCell[] {
  const r = rng(seed);
  const at = new Date(T0 - 60 * 60_000).toISOString();
  const cells: BoardCell[] = [
    { id: `UMB-${seed}`, title: 'umbrella', status: 'yellow', owner: 'HAND-01', priority: 'P0', dispatchKind: 'umbrella', updatedAt: at, doneCriterion: 'children green' },
    { id: `DEC-${seed}`, title: 'decision', status: 'yellow', priority: 'P0', dispatchKind: 'decision', updatedAt: at, doneCriterion: 'decided' },
  ];
  for (let i = 0; i < 2 + Math.floor(r() * 3); i++) cells.push({ id: `WORK-${seed}-${i}`, title: 'w', status: 'yellow', priority: pick(r, ['P0', 'P1']), dispatchKind: 'code', updatedAt: at, doneCriterion: 'tests pass' });
  return cells;
}
function pureDeps(cells: BoardCell[]): WorkNextDeps {
  return { now: () => T0, version: '9.9.1', cells: () => cells, scopeOf: () => 'OP', lastActiveMs: () => T0,
    swap: (id, input) => { const c = cells.find(x => x.id === id)!; (c as { owner?: string }).owner = input.to; return { outcome: 'swapped' }; } };
}

describe('scene 4 — `work next` returns an umbrella cell 0 times · claim and block agree', () => {
  for (const seed of SEEDS) {
    test(`seed ${seed} — A pure`, () => {
      const cells = board(seed);
      const r = workNext('HAND-01', pureDeps(cells));
      expect(r.code).toBe(0);
      expect('cell' in r && r.cell.dispatchKind).toBe('code');
      expect(workClaim('HAND-02', `UMB-${seed}`, pureDeps(board(seed))).code).toBe(2);
      expect(workClaim('HAND-02', `DEC-${seed}`, pureDeps(board(seed))).code).toBe(2);
      const blocked = workBlock('HAND-01', `UMB-${seed}`, { on: 'OP', reason: 'q' }, { version: '9.9.1', now: () => T0, cells: () => board(seed), scopeOf: () => 'OP',
        swap: () => ({ outcome: 'swapped' }), blocks: () => [], record: () => undefined, mail: () => undefined } as unknown as Parameters<typeof workBlock>[3]);
      expect(blocked.code).toBe(2);
      // a named ready cell: claimed, and never a different one
      const fresh = board(seed);
      const named = workClaim('HAND-05', `WORK-${seed}-1`, pureDeps(fresh));
      expect(named.code).toBe(0);
      expect('cell' in named && named.cell.id).toBe(`WORK-${seed}-1`);
    });
    test(`seed ${seed} — B ledger (the hand writes an umbrella cell · work next hands it real work)`, () => {
      const root = isolated();
      addItem('9.9.1', { id: `UMB-${seed}`, title: 'umbrella', owner: 'OP', priority: 'P0', dispatchKind: 'umbrella' });
      addItem('9.9.1', { id: `WORK-${seed}`, title: 'work', owner: 'OP', priority: 'P0', dispatchKind: 'code', contract: { contract: 'goal-contract@1', core: [{ id: 'C1', claim: 'The fixture completes', security4: 'none', proof: { kind: 'test', ref: 'src/kit/stage-ledger/assign-door-sim.test.ts', status: 'exists' } }], sim: { device: 'supervisors', status: 'exists' },
      edges: [{ id: 'E1', case: 'Repeat the cell write', expect: 'pinned', proof: { kind: 'sim', ref: 'supervisors/GOAL-CONTRACT-DOOR', status: 'exists' } }],
      universe: [{ id: 'U1', universe: 'test', event: 'Write a test cell', proof: { kind: 'sim', ref: 'supervisors/GOAL-CONTRACT-DOOR', status: 'exists' } }] }, doneCriterion: 'tests pass' });
      setWriterIf('9.9.1', `UMB-${seed}`, { expectedOwner: 'OP', expectedWriter: null, to: 'HAND-01', actor: 'HAND-01', reason: 'old pull' });
      const read = (): BoardCell[] => listChecklist('9.9.1').items.map(i => ({ ...i, updatedAt: i.updatedAt ?? new Date(T0).toISOString() }) as unknown as BoardCell);
      const deps: WorkNextDeps = { now: () => Date.now(), version: '9.9.1', cells: read, scopeOf: () => 'OP', lastActiveMs: () => Date.now(), isCoordinator: s => s === 'OP',
        swap: (id, input) => swapOwnerIf('9.9.1', id, input), setWriter: (id, input) => setWriterIf('9.9.1', id, input) };
      const r = workNext('HAND-01', deps);
      expect(r.code).toBe(0);
      expect('cell' in r && r.cell.id).toBe(`WORK-${seed}`);
      expect(listChecklist('9.9.1').items.find(i => i.id === `WORK-${seed}`)!.writer?.seat).toBe('HAND-01');
      expect(workClaim('HAND-02', `UMB-${seed}`, deps).code).toBe(2);
      expect(pathCounts(projectStage(readStage(root, 'assign')).lines)['self-claim']).toBe(2);
    });
  }
});
