// LAND-REPAIR-CELL-AUTO — refused PRs whose finisher path is exhausted become LAND-REPAIR-<PR> cells.
// Expectations are literals (rule 11): ids, owners, priorities and reasons are written out, never rebuilt from the product.
import { describe, expect, test } from 'bun:test';
import { cellDoor, type ChecklistAddInput } from '../release-loop/checklist.js';
import type { FinishJob } from './finisher.js';
import type { PrInfo, TickResult } from './land-graph.js';
import { simWorldScenarios } from '../ux-sim/sim-world/supervisors/conflict-rework-auto-dispatch.js';
import { loadRepairCellPolicy, parseRepairCellPolicy, planRepairCells, repairCellPass, type RefusedPr } from './repair-cell.js';

const YAML = `
version: 1
per_tick_max: 2
cell: { id_prefix: LAND-REPAIR-, priority: P0, dispatch_kind: code, owner: OP }
classes:
  merge-conflict: "merge main by hand"
  ratchet-preflight: "run the ratchet"
  no-receipt: "read the RED receipt"
`;
const P = parseRepairCellPolicy(YAML);
const pr = (number: number, o: Partial<PrInfo> = {}): PrInfo =>
  ({ number, head: `${number}`.padEnd(40, 'c'), base: 'main', draft: false, state: 'OPEN', title: `fix thing ${number}`, author: 'hand-1', files: ['src/a.ts'], headRef: `tc/fix-${number}`, ...o });
const ref = (p: PrInfo, cls: string, finisher: string | null = null): RefusedPr => ({ pr: p, cls, why: `${cls} why`, finisher });
const job = (p: PrInfo, kind: FinishJob['kind'], state: FinishJob['state'], o: Partial<FinishJob> = {}): FinishJob =>
  ({ pr: p.number, head: p.head, kind, state, at: '2026-12-03T00:00:00Z', why: `${kind} ${state} detail`, ...o });

describe('parseRepairCellPolicy', () => {
  test('reads every field', () => {
    expect(P).toEqual({ perTickMax: 2, cell: { idPrefix: 'LAND-REPAIR-', priority: 'P0', dispatchKind: 'code', owner: 'OP' },
      classes: { 'merge-conflict': 'merge main by hand', 'ratchet-preflight': 'run the ratchet', 'no-receipt': 'read the RED receipt' } });
  });
  test('a broken policy throws loudly (never defaulted)', () => {
    expect(() => parseRepairCellPolicy('')).toThrow('repair-cell policy: empty or not a mapping');
    expect(() => parseRepairCellPolicy(YAML.replace('per_tick_max: 2', 'per_tick_max: 0'))).toThrow('per_tick_max must be a positive integer');
    expect(() => parseRepairCellPolicy(YAML.replace('priority: P0', 'priority: P9'))).toThrow('cell.priority must be P0|P1|P2');
    expect(() => parseRepairCellPolicy(YAML.replace('dispatch_kind: code', 'dispatch_kind: hack'))).toThrow('cell.dispatch_kind');
    expect(() => parseRepairCellPolicy(YAML.replace('owner: OP', 'owner: nobody'))).toThrow('cell.owner must be a seat name');
    expect(() => parseRepairCellPolicy(YAML.replace('id_prefix: LAND-REPAIR-', 'id_prefix: land'))).toThrow('cell.id_prefix');
    expect(() => parseRepairCellPolicy(YAML.replace('merge-conflict: "merge main by hand"', 'merge-conflict: ""'))).toThrow('classes.merge-conflict: prescription must be a non-empty string');
    expect(() => parseRepairCellPolicy(YAML.replace('merge-conflict:', 'Merge_Conflict:'))).toThrow('classes.Merge_Conflict: not a refusal class name');
  });
  test('the shipped graphs/loop-agents/land-steward/repair-cell.yaml parses', () => {
    const s = loadRepairCellPolicy();
    expect(s.cell.idPrefix).toBe('LAND-REPAIR-');
    expect(s.cell.priority).toBe('P0');
    expect(s.cell.dispatchKind).toBe('code');
    expect(Object.keys(s.classes)).toContain('ratchet-preflight');
    expect(Object.keys(s.classes)).toContain('merge-conflict');
  });
  test('a missing policy file throws', () => {
    expect(() => loadRepairCellPolicy('/nonexistent/repair-cell.yaml')).toThrow('repair-cell policy missing: /nonexistent/repair-cell.yaml');
  });
});

describe('planRepairCells', () => {
  test('no finisher kind for the class → a cell with the full shape', () => {
    const p = pr(501);
    const [plan] = planRepairCells([ref(p, 'ratchet-preflight')], [], new Set(), P);
    expect(plan!.kind).toBe('add');
    if (plan!.kind !== 'add') return;
    expect(plan!.id).toBe('LAND-REPAIR-501');
    expect(plan!.input.id).toBe('LAND-REPAIR-501');
    expect(plan!.input.owner).toBe('OP');
    expect(plan!.input.priority).toBe('P0');
    expect(plan!.input.dispatchKind).toBe('code');
    expect(plan!.input.source).toBe('PR #501');
    expect(plan!.input.title).toBe('land repair #501: ratchet-preflight — fix thing 501');
    expect(plan!.input.doneCriterion).toBe('#501 merged or obsolete-closed, or a new head has a green same-head receipt and is no longer refused for ratchet-preflight');
    expect(plan!.input.body).toContain('PR: #501 «fix thing 501»');
    expect(plan!.input.body).toContain('branch: tc/fix-501 · head: 501ccccccccc');
    expect(plan!.input.body).toContain('refusal: ratchet-preflight — ratchet-preflight why');
    expect(plan!.input.body).toContain('finisher: no finisher kind for ratchet-preflight');
    expect(plan!.input.body).toContain('prescription: run the ratchet');
    expect(plan!.input.body).toContain('pregate light → gh pr ready');
  });
  test('finisher owns it and its job is alive or absent → no cell', () => {
    const a = pr(601), b = pr(602);
    const out = planRepairCells([ref(a, 'merge-conflict', 'refresh'), ref(b, 'merge-conflict', 'refresh')], [job(b, 'refresh', 'resolving')], new Set(), P);
    expect(out).toEqual([{ pr: 601, kind: 'skip', why: 'finisher refresh owns it' }, { pr: 602, kind: 'skip', why: 'finisher refresh resolving' }]);
  });
  test('finisher job for this head ended conflict / failed → a cell citing the dead end', () => {
    const a = pr(701), b = pr(702);
    const out = planRepairCells([ref(a, 'merge-conflict', 'refresh'), ref(b, 'no-receipt', 'pregate')],
      [job(a, 'refresh', 'conflict'), job(b, 'pregate', 'failed')], new Set(), P);
    expect(out.map(o => o.kind)).toEqual(['add', 'add']);
    expect(out[0]!.kind === 'add' && out[0]!.deadEnd).toBe('refresh conflict: refresh conflict detail');
    expect(out[1]!.kind === 'add' && out[1]!.deadEnd).toBe('pregate failed: pregate failed detail');
  });
  test('a dead job on an OLDER head does not count for the new head', () => {
    const p = pr(801);
    const out = planRepairCells([ref(p, 'merge-conflict', 'refresh')], [job(p, 'refresh', 'conflict', { head: 'f'.repeat(40) })], new Set(), P);
    expect(out).toEqual([{ pr: 801, kind: 'skip', why: 'finisher refresh owns it' }]);
  });
  test('skips: existing cell (idempotent) · draft · fork · unlisted class omitted', () => {
    const out = planRepairCells([
      ref(pr(901), 'ratchet-preflight'), ref(pr(902, { draft: true }), 'ratchet-preflight'),
      ref(pr(903, { crossRepo: true }), 'ratchet-preflight'), ref(pr(904), 'held'),
    ], [], new Set(['LAND-REPAIR-901']), P);
    expect(out).toEqual([
      { pr: 901, kind: 'skip', why: 'LAND-REPAIR-901 already on the board' },
      { pr: 902, kind: 'skip', why: 'draft' },
      { pr: 903, kind: 'skip', why: 'cross-repo head (no hand can push there)' },
    ]);
  });
  test('per_tick_max caps the adds · one plan per PR', () => {
    const out = planRepairCells([ref(pr(1), 'ratchet-preflight'), ref(pr(1), 'merge-conflict'), ref(pr(2), 'ratchet-preflight'), ref(pr(3), 'ratchet-preflight')], [], new Set(), P);
    expect(out.map(o => `${o.pr}:${o.kind}`)).toEqual(['1:add', '2:add', '3:skip']);
    expect(out[2]).toEqual({ pr: 3, kind: 'skip', why: 'per_tick_max 2 reached' });
  });
});

describe('repairCellPass (tick wiring)', () => {
  const p = pr(1001);
  const decisions: TickResult['decisions'] = [
    { pr: 1001, head: p.head, action: 'refuse', cls: 'ratchet-preflight', why: 'ratchet grew', next: { owner: 'hand-1', action: 'ratchet-preflight' } },
    { pr: 1002, head: 'x'.repeat(40), action: 'land', why: 'ready' },
  ];
  const prs = new Map([[1001, p]]);
  const deps = (added: ChecklistAddInput[], o: { addThrows?: boolean; policyThrows?: boolean; board?: null } = {}) => ({
    policy: () => { if (o.policyThrows) throw new Error('bad yaml'); return P; },
    board: () => (o.board === null ? null : { version: '0.4.3', ids: new Set<string>() }),
    add: (_v: string, input: ChecklistAddInput) => { if (o.addThrows) throw new Error('write refused'); added.push(input); },
  });
  test('live adds · plan reports would-add without writing', () => {
    const added: ChecklistAddInput[] = [];
    expect(repairCellPass(deps(added), decisions, prs, [], true)).toEqual({ version: '0.4.3', outcomes: [{ pr: 1001, id: 'LAND-REPAIR-1001', action: 'added', why: 'no finisher kind for ratchet-preflight' }] });
    expect(added.map(i => i.id)).toEqual(['LAND-REPAIR-1001']);
    const none: ChecklistAddInput[] = [];
    expect(repairCellPass(deps(none), decisions, prs, [], false).outcomes).toEqual([{ pr: 1001, id: 'LAND-REPAIR-1001', action: 'would-add', why: 'no finisher kind for ratchet-preflight' }]);
    expect(none).toEqual([]);
  });
  test('failure paths are reported, never thrown', () => {
    expect(repairCellPass(deps([], { addThrows: true }), decisions, prs, [], true).outcomes).toEqual([{ pr: 1001, id: 'LAND-REPAIR-1001', action: 'add-failed', why: 'Error: write refused' }]);
    expect(repairCellPass(deps([], { policyThrows: true }), decisions, prs, [], true)).toEqual({ outcomes: [], error: 'policy unreadable: Error: bad yaml' });
    expect(repairCellPass(deps([], { board: null }), decisions, prs, [], true)).toEqual({ outcomes: [], error: 'no current board' });
  });
  test('a finisher-owned decision reads its kind from next.action', () => {
    const d2: TickResult['decisions'] = [{ pr: 1001, head: p.head, action: 'refuse', cls: 'merge-conflict', why: 'conflict', next: { owner: 'land-graph', action: 'finisher refresh' } }];
    expect(repairCellPass(deps([]), d2, prs, [], true).outcomes).toEqual([{ pr: 1001, action: 'skip', why: 'finisher refresh owns it' }]);
  });
});

describe('CONFLICT-REWORK-AUTO-DISPATCH — the cell carries goal-contract@1', () => {
  const origin = { by: 'generator', generator: 'land-graph', purpose: 'work' } as const;
  test('a merge-conflict cell passes the real cell door (before: core-edge-proof · Incomplete contract: sim, edges, universe)', () => {
    const [plan] = planRepairCells([ref(pr(43271), 'merge-conflict')], [], new Set(), P);
    if (plan!.kind !== 'add') throw new Error('expected add');
    expect(plan!.input.contract).toEqual({
      contract: 'goal-contract@1',
      core: [{ id: 'C1', claim: '#43271 merges origin/main keeping both behaviours and is no longer refused for merge-conflict', security4: 'none', proof: { kind: 'sim', ref: 'supervisors/GOAL-LAND-REPAIR-43271-PROOF', status: 'new' } }],
      sim: { device: 'supervisors', status: 'exists' },
      edges: [{ id: 'E1', case: "The merged head of #43271 still conflicts or turns red on main's new definitions", expect: 'pinned', proof: { kind: 'sim', ref: 'supervisors/GOAL-LAND-REPAIR-43271-PROOF', status: 'new' } }],
      universe: [{ id: 'U1', universe: 'test', event: "A land tick reads #43271's repaired head with a green same-head receipt", proof: { kind: 'sim', ref: 'supervisors/GOAL-LAND-REPAIR-43271-PROOF', status: 'new' } }],
    });
    expect(() => cellDoor({ ...plan!.input, origin })).not.toThrow();
    const { contract: _c, ...bare } = plan!.input;
    expect(() => cellDoor({ ...bare, origin })).toThrow('core-edge-proof');
  });
  test('the CONFLICT-REWORK-AUTO-DISPATCH scene is green on seeds 1..3', async () => {
    for (const seed of [1, 2, 3]) {
      const events: unknown[] = [];
      const out = await simWorldScenarios[0]!.run({ seed, recorder: { event: (_k: string, v: unknown) => events.push(v) } } as never);
      expect(out).toEqual({ ok: true });
      expect(events).toEqual([{ pr: 44000 + seed, cell: `LAND-REPAIR-${44000 + seed}`, fleetKind: 'land-repair' }, { added: 3, reused: 1, skipped: ['closed', 'older-head'] }]);
    }
  });
});

describe('CONFLICT-REWORK-SKIP-VERDICT — repair-lane rework verdicts (skip · merge-conflict) become cells', () => {
  const rework = (n: number, head: string): TickResult['decisions'][number] => ({ pr: n, head, action: 'skip', cls: 'merge-conflict',
    why: 'repair lane: semantic conflict — the author reworks (own-file hunks left: src/a.ts)', next: { owner: 'author', action: 'rework the semantic conflict (repair lane case · LAND-REPAIR cell)' } });
  const board = (ids: string[] = []) => ({ version: '0.4.10', ids: new Set(ids) });
  test('three rework verdicts with no finisher job → three LAND-REPAIR cells citing the rework verdict', () => {
    const prs = new Map([pr(2001), pr(2002), pr(2003)].map(p => [p.number, p]));
    const added: ChecklistAddInput[] = [];
    const out = repairCellPass({ policy: () => P, board: () => board(), add: (_v, i) => { added.push(i); } }, [...prs.values()].map(p => rework(p.number, p.head)), prs, [], true);
    expect(out.outcomes).toEqual([
      { pr: 2001, id: 'LAND-REPAIR-2001', action: 'added', why: 'repair lane rework verdict (merge-conflict) · the author is the only repairer' },
      { pr: 2002, id: 'LAND-REPAIR-2002', action: 'added', why: 'repair lane rework verdict (merge-conflict) · the author is the only repairer' },
      { pr: 2003, action: 'skip', why: 'per_tick_max 2 reached' },
    ]);
    expect(added.map(i => i.contract?.contract)).toEqual(['goal-contract@1', 'goal-contract@1']);
  });
  test('an id on another board is re-registered on the current board (reused) — not add-failed every tick', () => {
    const p = pr(43271);
    const calls: Array<boolean | undefined> = [];
    const out = repairCellPass({ policy: () => P, board: () => board(), add: (_v, _i, o) => { calls.push(o?.reuse); if (!o?.reuse) throw new Error('CliUserError: 다른 판에 이미 있는 칸: LAND-REPAIR-43271'); } },
      [rework(43271, p.head)], new Map([[43271, p]]), [], true);
    expect(calls).toEqual([undefined, true]);
    expect(out.outcomes).toEqual([{ pr: 43271, id: 'LAND-REPAIR-43271', action: 'reused', why: 'id on another board — re-registered on 0.4.10 · repair lane rework verdict (merge-conflict) · the author is the only repairer' }]);
  });
  test('a closed PR · a verdict on an older head · an id already on this board → no cell', () => {
    const closed = pr(2101, { state: 'MERGED' }), moved = pr(2102), has = pr(2103);
    const prs = new Map([closed, moved, has].map(p => [p.number, p]));
    const added: ChecklistAddInput[] = [];
    const out = repairCellPass({ policy: () => P, board: () => board(['LAND-REPAIR-2103']), add: (_v, i) => { added.push(i); } },
      [rework(2101, closed.head), rework(2102, 'b'.repeat(40)), rework(2103, has.head)], prs, [], true);
    expect(out.outcomes).toEqual([{ pr: 2101, action: 'skip', why: 'PR merged' }, { pr: 2103, action: 'skip', why: 'LAND-REPAIR-2103 already on the board' }]);
    expect(added).toEqual([]);
  });
});
