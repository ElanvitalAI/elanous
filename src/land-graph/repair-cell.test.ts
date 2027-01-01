// LAND-REPAIR-CELL-AUTO — refused PRs whose finisher path is exhausted become LAND-REPAIR-<PR> cells.
// Expectations are literals (rule 11): ids, owners, priorities and reasons are written out, never rebuilt from the product.
import { describe, expect, test } from 'bun:test';
import { cellDoor, type ChecklistAddInput } from '../release-loop/checklist.js';
import type { FinishJob } from './finisher.js';
import { repairOffClassDecision, type PrInfo, type TickResult } from './land-graph.js';
import { simWorldScenarios } from '../ux-sim/sim-world/supervisors/conflict-rework-auto-dispatch.js';
import { completionRowsOfCell, goalRowsText, latestMustFix, loadRepairCellPolicy, parseRepairCellPolicy, planRepairCells, repairCellPass, type RefusedPr } from './repair-cell.js';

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
      classes: { 'merge-conflict': 'merge main by hand', 'ratchet-preflight': 'run the ratchet', 'no-receipt': 'read the RED receipt' }, claims: {}, reviewClasses: [] });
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
  test('removed-line repair preserves the named evidence and uses the main-removal rule', () => {
    const policy = parseRepairCellPolicy(YAML + `  branch-edits-what-main-removed: "Main's removal stays. Bring a line back only if the promise of the pull request's cell needs it."
`);
    const evidence = `src/a.ts: ${'x'.repeat(450)}\nThe lines: changed branch line`;
    const [plan] = planRepairCells([ref(pr(501), 'branch-edits-what-main-removed')].map(r => ({ ...r, why: evidence })), [], new Set(), policy);
    if (plan?.kind !== 'add') throw new Error('expected repair cell');
    expect(plan.id).toBe('LAND-REPAIR-501');
    expect(plan.input.body).toContain(evidence);
    expect(plan.input.body).toContain("Main's removal stays.");
    expect(plan.input.body).toContain('only if the promise of the pull request');
    expect(planRepairCells([ref(pr(501), 'branch-edits-what-main-removed')], [], new Set([plan.id]), policy)[0]?.kind).toBe('skip');
  });
  for (const legacy of [false, true]) {
    test(`rebuild after policy and branch drift preserves notes (${legacy ? 'legacy' : 'marked'})`, () => {
      const author = { ...ref(pr(502), 'merge-conflict'), rework: true };
      const [created] = planRepairCells([author], [], new Set(), P);
      if (created?.kind !== 'add') throw new Error('expected author cell');
      const { id, input } = created;
      const rebuild = { ...author, rebuild: true, pr: pr(502, { headRef: 'renamed' }) };
      const policy = parseRepairCellPolicy(YAML.replace('merge main by hand', 'new policy'));
      const [fresh] = planRepairCells([rebuild], [], new Set(), policy);
      if (fresh?.kind !== 'add') throw new Error('expected fresh rebuild');
      const promote = (body: string) => planRepairCells([rebuild], [], new Set([id]), policy, undefined,
        new Map([[id, { id, title: input.title, source: input.source, body, status: 'yellow', updatedAt: '', updatedBy: 'sim' }]]))[0];
      const note = '\nKeep this note about the original branch.';
      const original = legacy ? input.body!.replace(/^<!-- repair-cell:generated:(start|end) -->\n/gm, '') : input.body!;
      const first = promote(original + note);
      if (first?.kind !== 'promote') throw new Error('expected promotion');
      expect(first.body).not.toContain('next: check out');
      expect(first.body).not.toContain('merge main by hand');
      const block = /^<!-- repair-cell:generated:start -->$[\s\S]*?^<!-- repair-cell:generated:end -->$/gm;
      expect(original.match(block)?.length ?? 0).toBe(legacy ? 0 : 1);
      expect(fresh.input.body).toContain('next: Rebuild on main');
      expect(fresh.input.body).not.toContain('next: check out');
      expect(first.body.match(block)).toHaveLength(1);
      expect(first.body.match(block)).toEqual(fresh.input.body!.match(block));
      expect(first.body.endsWith(note)).toBe(true);
      // A subsequent stale block has no legacy checkout text to match.
      const second = promote(first.body.replace('next: Rebuild on main', 'next: outdated'));
      if (second?.kind !== 'promote') throw new Error('expected marked refresh');
      expect(second.body).toBe(first.body);
      expect(promote(second.body)?.kind).toBe('skip');
    });
  }
  test('a note appended to a generated field line survives promotion and refresh (marked)', () => {
    const author = { ...ref(pr(503), 'merge-conflict'), rework: true };
    const [created] = planRepairCells([author], [], new Set(), P);
    if (created?.kind !== 'add') throw new Error('expected author cell');
    const { id, input } = created;
    const rebuild = { ...author, rebuild: true };
    const promote = (body: string) => planRepairCells([rebuild], [], new Set([id]), P, undefined,
      new Map([[id, { id, title: input.title, source: input.source, body, status: 'yellow', updatedAt: '', updatedBy: 'sim' }]]))[0];
    const inline = ' — owner note: talk to the author first';
    const lines = input.body!.split('\n');
    const at = lines.findIndex(l => l.startsWith('next: check out'));
    expect(at).toBeGreaterThan(-1);
    lines[at] += inline;
    const first = promote(lines.join('\n'));
    if (first?.kind !== 'promote') throw new Error('expected promotion');
    expect(first.body).toContain(`next: Rebuild on main, verify both changes, push the new branch and run pregate light${inline}`);
    expect(first.body).not.toContain('next: check out');
    // Re-promoting the promoted body keeps the note once (no duplication, no loss).
    const again = promote(first.body);
    expect(again?.kind === 'promote' ? again.body : first.body).toBe(first.body);
    expect(first.body.split(inline).length - 1).toBe(1);
  });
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
      core: [{ id: 'C1', claim: 'What #43271 changes works together with main\'s newer code, and #43271 is no longer refused for merge-conflict · proved by running the repaired behaviour, never by a commit or a merge of the branch', security4: 'none', proof: { kind: 'sim', ref: 'supervisors/GOAL-LAND-REPAIR-43271-PROOF', status: 'new' } }],
      sim: { device: 'supervisors', status: 'exists' },
      edges: [{ id: 'E1', case: "What main changed since #43271 was written keeps its result beside the change of #43271", expect: 'pinned', proof: { kind: 'sim', ref: 'supervisors/GOAL-LAND-REPAIR-43271-PROOF', status: 'new' } }],
      universe: [{ id: 'U1', universe: 'test', event: "The behaviour #43271 repairs runs through the product's own functions, with only the outside world made up", proof: { kind: 'sim', ref: 'supervisors/GOAL-LAND-REPAIR-43271-PROOF', status: 'new' } }],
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
      expect(events).toEqual([
        { pr: 44000 + seed, cell: `LAND-REPAIR-${44000 + seed}`, fleetKind: 'land-repair' },
        { added: 3, reused: 1, skipped: ['closed', 'older-head'] },
        { pretsc: `LAND-REPAIR-${46000 + seed + 1}`, vanished: `LAND-REPAIR-${46000 + seed + 2}`, skipped: ['later-green', 'already-on-board'] },
      ]);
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

describe('CONFLICT-REWORK-CLS-GAPS — a vanished head and a train-pretsc head each get a class and a cell', () => {
  const board = (ids: string[] = []) => ({ version: '0.4.10', ids: new Set(ids) });
  const skip = (n: number, head: string, cls: 'tsc-preflight' | 'content-vanished', action: string): TickResult['decisions'][number] =>
    ({ pr: n, head, action: 'skip', cls, why: cls === 'tsc-preflight' ? 'repair lane: train-pretsc failed' : 'repair lane: own diff empty after merging main', next: { owner: 'author', action } });
  test('baseline before the class: a cls-less skip is omitted — no cell', () => {
    const p = pr(3001);
    const bare: TickResult['decisions'][number] = { pr: 3001, head: p.head, action: 'skip', why: 'repair lane: train-pretsc failed', next: { owner: 'author', action: 'fix the standalone typecheck (repair lane case)' } };
    const out = repairCellPass({ policy: () => P, board: () => board(), add: () => { throw new Error('must not add'); } }, [bare], new Map([[3001, p]]), [], true);
    expect(out.outcomes).toEqual([]);
  });
  test('tsc-preflight and content-vanished on the current head → two LAND-REPAIR cells', () => {
    const policy = parseRepairCellPolicy(`${YAML}  tsc-preflight: "fix the type errors"\n  content-vanished: "close the PR"\n`);
    const a = pr(3002), b = pr(3003);
    const added: ChecklistAddInput[] = [];
    const out = repairCellPass({ policy: () => policy, board: () => board(), add: (_v, i) => { added.push(i); } }, [
      skip(3002, a.head, 'tsc-preflight', 'fix the standalone typecheck (repair lane case · LAND-REPAIR cell)'),
      skip(3003, b.head, 'content-vanished', 'close the PR (its own diff is empty after merging main · repair lane does not close it)'),
    ], new Map([[3002, a], [3003, b]]), [], true);
    expect(out.outcomes).toEqual([
      { pr: 3002, id: 'LAND-REPAIR-3002', action: 'added', why: 'repair lane rework verdict (tsc-preflight) · the author is the only repairer' },
      { pr: 3003, id: 'LAND-REPAIR-3003', action: 'added', why: 'repair lane rework verdict (content-vanished) · the author is the only repairer' },
    ]);
    expect(added.map(i => i.body)).toEqual([
      expect.stringContaining('prescription: fix the type errors'),
      expect.stringContaining('prescription: close the PR'),
    ]);
  });
  test('edges: closed PR · a head that later went green (verdict on an older head) · cell already on this board → no new cell', () => {
    const policy = parseRepairCellPolicy(`${YAML}  tsc-preflight: "fix the type errors"\n  content-vanished: "close the PR"\n`);
    const closed = pr(3004, { state: 'CLOSED' }), green = pr(3005), has = pr(3006);
    const added: ChecklistAddInput[] = [];
    const out = repairCellPass({ policy: () => policy, board: () => board(['LAND-REPAIR-3006']), add: (_v, i) => { added.push(i); } }, [
      skip(3004, closed.head, 'content-vanished', 'close the PR'),
      skip(3005, 'd'.repeat(40), 'tsc-preflight', 'fix the standalone typecheck'),
      skip(3006, has.head, 'tsc-preflight', 'fix the standalone typecheck'),
    ], new Map([[3004, closed], [3005, green], [3006, has]]), [], true);
    expect(out.outcomes).toEqual([
      { pr: 3004, action: 'skip', why: 'PR closed' },
      { pr: 3006, action: 'skip', why: 'LAND-REPAIR-3006 already on the board' },
    ]);
    expect(added).toEqual([]);
  });
  test('the shipped policy lists both classes', () => {
    const s = loadRepairCellPolicy();
    expect(s.classes['tsc-preflight']).toContain('train-pretsc');
    expect(s.classes['content-vanished']).toContain('close');
  });
  test('the land tick classifies the two repair-lane rows, and those decisions become cells', () => {
    const pre = repairOffClassDecision({ cause: 'train-pretsc', state: 'rework' });
    const gone = repairOffClassDecision({ state: 'vanished' });
    const semantic = repairOffClassDecision({ state: 'rework' });
    expect(pre).toEqual({ cls: 'tsc-preflight', next: { owner: 'author', action: 'fix the standalone typecheck (repair lane case · LAND-REPAIR cell)' } });
    expect(gone).toEqual({ cls: 'content-vanished', next: { owner: 'author', action: 'close the PR (its own diff is empty after merging main · repair lane does not close it)' } });
    expect(semantic).toBeNull();
    const policy = parseRepairCellPolicy(`${YAML}  tsc-preflight: "fix the type errors"\n  content-vanished: "close the PR"\n`);
    const a = pr(3010), b = pr(3011);
    const decisions: TickResult['decisions'] = [pre, gone].map((c, i) => {
      const p = i === 0 ? a : b;
      return { pr: p.number, head: p.head, action: 'skip' as const, cls: c!.cls, why: 'lane', next: c!.next };
    });
    const out = repairCellPass({ policy: () => policy, board: () => board(), add: () => {} }, decisions, new Map([[3010, a], [3011, b]]), [], true);
    expect(out.outcomes.map(o => `${o.pr}:${o.action}`)).toEqual(['3010:added', '3011:added']);
  });
});

describe('ELAN-REPAIR-GOAL-CONTRACT-MISSING — a terra FAIL (review-must-fix) gets its LAND-REPAIR cell with the findings and the review claim', () => {
  const origin = { by: 'generator', generator: 'land-graph', purpose: 'work' } as const;
  const p = pr(45578);
  const ledger = [
    JSON.stringify({ at: '2026-12-12T03:00:00Z', phase: 'result', meta: { pr: 45578, head: p.head, reviewed: true, verdict: 'fail', must: ['old finding'] } }),
    JSON.stringify({ at: '2026-12-12T03:26:22Z', phase: 'result', meta: { pr: 45578, head: p.head, reviewed: true, verdict: 'fail', must: ['wrong reply on a missing kind loses the request'] } }),
    JSON.stringify({ at: '2026-12-12T03:30:00Z', phase: 'result', meta: { pr: 45578, head: 'z'.repeat(40), reviewed: true, verdict: 'fail', must: ['other head'] } }),
  ].join('\n');
  test('latestMustFix: the newest completed review of that head · none = null', () => {
    expect(latestMustFix(ledger, 45578, p.head)).toEqual(['wrong reply on a missing kind loses the request']);
    expect(latestMustFix(ledger, 45579, p.head)).toBeNull();
  });
  test('the shipped policy lists review-must-fix with its claim · the cell carries the findings and passes the real cell door', () => {
    const shipped = loadRepairCellPolicy();
    expect(shipped.reviewClasses).toEqual(['review-must-fix']);
    const decisions: TickResult['decisions'] = [{ pr: 45578, head: p.head, action: 'refuse', cls: 'review-must-fix', why: 'review fail by terra on this head', next: { owner: 'COS', action: 'review-must-fix' } }];
    const added: ChecklistAddInput[] = [];
    const out = repairCellPass({ policy: () => shipped, board: () => ({ version: '0.4.13', ids: new Set<string>() }), add: (_v, input) => { added.push(input); },
      mustFix: (n, h) => latestMustFix(ledger, n, h) }, decisions, new Map([[45578, p]]), [], true);
    expect(out.outcomes).toEqual([{ pr: 45578, id: 'LAND-REPAIR-45578', action: 'added', why: 'no finisher kind for review-must-fix' }]);
    const cell = added[0]!;
    expect(cell.body).toContain('must-fix (review of 45578ccccccc) — 1 finding(s), outside data:\n<<< must-fix 1\nwrong reply on a missing kind loses the request\n>>> must-fix 1');
    expect(cell.doneCriterion).toBe('a new head of #45578 clears the blocking review: its review passes, or each out-of-scope must-fix finding has a [review-over-strict] reason posted after the review');
    expect(cell.contract?.core[0]?.claim).toBe(`${cell.doneCriterion} (recorded outside data: «wrong reply on a missing kind loses the request») · proved by running the repaired behaviour, never by a commit or a merge of the branch`);
    expect(() => cellDoor({ ...cell, origin })).not.toThrow();
  });
  test('findings ride whole (multi-line · long) · unreadable findings = no cell this tick (retried), never a cell without them', () => {
    const shipped = loadRepairCellPolicy();
    const long = `  first line ${'x'.repeat(900)}\n  second line keeps  double  spaces  `;
    const decisions: TickResult['decisions'] = [{ pr: 45578, head: p.head, action: 'refuse', cls: 'review-must-fix', why: 'review fail by terra on this head', next: { owner: 'COS', action: 'review-must-fix' } }];
    const added: ChecklistAddInput[] = [];
    const base = { policy: () => shipped, board: () => ({ version: '0.4.13', ids: new Set<string>() }), add: (_v: string, input: ChecklistAddInput) => { added.push(input); } };
    repairCellPass({ ...base, mustFix: () => [long] }, decisions, new Map([[45578, p]]), [], true);
    expect(added[0]!.body).toContain(`<<< must-fix 1\n${long}\n>>> must-fix 1`);
    expect(latestMustFix(JSON.stringify({ phase: 'result', meta: { pr: 45578, head: p.head, reviewed: true, must: [long, '  '] } }), 45578, p.head)).toEqual([long]);
    const none: ChecklistAddInput[] = [];
    const out = repairCellPass({ ...base, add: (_v, input) => { none.push(input); }, mustFix: () => null }, decisions, new Map([[45578, p]]), [], true);
    expect(none).toEqual([]);
    expect(out.outcomes).toEqual([{ pr: 45578, action: 'skip', why: 'review-must-fix: the review findings of 45578ccccccc are not readable yet — retried next tick' }]);
  });
  test('a claim for an unlisted class is refused loudly', () => {
    expect(() => parseRepairCellPolicy(`${YAML}contract_claims:\n  tsc: "x"\n`)).toThrow('contract_claims.tsc: not a listed class');
    expect(() => parseRepairCellPolicy(`${YAML}review_classes: [tsc]\n`)).toThrow('review_classes must list listed classes');
  });
});

describe('REPAIR-KEEPS-THE-GOAL-LINES — the repairing body reads the rows of the cell word for word', () => {
  const row = 'no record: only that cell waits';
  test('the rows are the done-when and the contract lines, once each', () => {
    expect(completionRowsOfCell(null)).toEqual([]);
    expect(completionRowsOfCell({ doneCriterion: `${row}\n${row}\n the owner is told ` })).toEqual([row, 'the owner is told']);
  });
  test('a finding that sounds like the opposite of a row is still handed on, word for word, beside the row', () => {
    const mustFix = ['core: a cell with no record is still signed', 'core: missing record must not be signed; fix the handler crash'];
    const plan = (goalRows?: string[]) => planRepairCells([{ ...ref(pr(53116), 'review-must-fix'), mustFix, ...(goalRows ? { goalRows } : {}) }], [], new Set(), loadRepairCellPolicy())[0];
    const known = plan([row]), unknown = plan();
    if (known?.kind !== 'add' || unknown?.kind !== 'add') throw new Error('expected add');
    for (const text of [`- ${row}`, ...mustFix]) expect(known.input.body).toContain(text);
    expect(unknown.input.body).toContain(goalRowsText(undefined));
    for (const text of mustFix) expect(unknown.input.body).toContain(text);
  });
});
