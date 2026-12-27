// FLEET-GOAL-AUTO-DECOMPOSE pure core — expected values are literals (never derived from product constants).
import { isInsideOpsRoot } from '../instance/test-write-guard.js';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { productReader } from '../ux-sim/sim-world/product-files.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadRefillPolicy, skipReason } from '../kit/supply-refill/index.js';
import { checkSplit } from '../ux-sim/sim-world/ops/fleet-decompose-launch-via-conductor.js';
import { simWorldScenarios as hotSplitScenarios } from '../ux-sim/sim-world/fleet/fleet-decompose-hot-split.js';
import { createSimWorldRecorder } from '../ux-sim/sim-world/recorder.js';
import {
  childResultPr, subCellVerdict, countDoneWhenClauses, scoutCandidates, countPastFailures, loadFleetDecomposePolicy, outcomeState, parseCellText, parsePlanText, planLanes,
  runLane, sizeGoal, subcellContract, subcellContractFor, subcellGoalText, verifyPlan, type DecomposePlan, type SizeVerdict, type SubCell,
} from './fleet-decompose.js';
import { createDecomposePlanningHandlers } from './fleet-decompose-planning.js';

// The release ledger follows an explicit config override, even when the preload isolated state.
let restoreLedger: () => void;
beforeAll(() => {
  const previous = getElanousConfigDirOverride();
  const source = getElanousConfigDirOverrideSource();
  const root = mkdtempSync(join(isInsideOpsRoot(tmpdir()) ? '/tmp' : tmpdir(), 'fleet-decompose-board-'));
  setElanousConfigDir(root);
  restoreLedger = () => {
    if (previous) setElanousConfigDir(previous, source);
    else resetElanousConfigDir();
    rmSync(root, { recursive: true, force: true });
  };
});
afterAll(() => restoreLedger());

const policy = loadFleetDecomposePolicy();
const s = (id: string, files: string[], dependsOn: string[] = [], over: Partial<SubCell> = {}): SubCell =>
  ({ id, title: id, files, doneWhen: 'bun test x.test.ts passes', dependsOn, sim: `eln sim new fleet/${id} --cell ${id}`, ...over });

describe('parseCellText', () => {
  test('cell done-when clauses, named files, title scope items · the wrapper steps are not counted', () => {
    const p = parseCellText([
      'DESKTOP-UI-ENGLISH-REST — 남은 한글 화면 본문 영어화 — 설정·셋업 본문·vault·터미널·라이브 런 등 라우트 페이지 (제품 문구 · #42316)',
      'Done-when (cell): settings page English; vault page English; terminal page English',
      '3. Done-when for this goal: (a) a focused test (b) sim (c) PR (d) more',
      'touch `apps/desktop/src/routes/settings.tsx` and src/kit/x.ts.',
    ].join('\n'), policy);
    expect(p.doneWhenClauses).toBe(3);
    expect(p.titleScopeItems).toBe(5);
    expect(p.namedFiles).toEqual(['apps/desktop/src/routes/settings.tsx', 'src/kit/x.ts']);
    expect(p.openQuestions).toEqual([]);
  });
  test('one product file with its scene, pack, expected value and test is one piece; four product files are not', () => {
    const goal = (files: string[]) => { const text = `X — y\nFiles: ${files.join(' ')}`; return sizeGoal({ goal: { id: 'X', goal: text }, parsed: parseCellText(text, policy), files, radiusFiles: files.length, pastFailures: 0 }, policy); };
    const proof = ['src/ux-sim/sim-world/fleet/x.ts', 'src/ux-sim/sim-world/fleet/x.test.ts', 'src/ux-sim/worlds/packs/fleet/x.yaml', 'src/ux-sim/worlds/expect/fleet/x.json', 'test/x.test.ts'];
    expect(goal(['src/kit/x.ts', ...proof])).toMatchObject({ size_class: 'small', named_files: 1, reasons: [] });
    expect(goal(['src/kit/a.ts', 'src/kit/b.ts', 'src/kit/c.ts', 'graphs/policies/d.yaml', ...proof])).toMatchObject({ size_class: 'big', named_files: 4 });
  });
  test('the size step counts no proof file in any measure: named, listed or radius', () => {
    const proof = Array.from({ length: 45 }, (_, i) => `src/kit/x${i}.test.ts`);
    const size = (files: string[], importers: string[]) => createDecomposePlanningHandlers({ policy, fileExists: () => true, pastFailures: () => 0,
      radiusOf: (f: readonly string[]) => f.includes('src/kit/x.ts') ? importers : [] } as never).size({ graphInput: { goal: { id: 'X', cellId: 'X', goal: `X — y\nFiles: ${files.join(' ')}`, files } } } as never) as { result: SizeVerdict };
    expect(size(['src/kit/x.ts', ...proof.slice(0, 5)], proof).result).toMatchObject({ size_class: 'small', as_is: true, named_files: 1, listed_files: 6, radius_files: 1 });
    expect(size(['src/kit/x.ts', 'src/kit/a.ts', 'src/kit/b.ts', 'src/kit/c.ts', ...proof.slice(0, 5)], proof.map((f) => f.replace('.test', ''))).result)
      .toMatchObject({ size_class: 'big', as_is: false, named_files: 4, listed_files: 9, radius_files: 49 });
    expect(size(proof.slice(0, 5), []).result).toMatchObject({ named_files: 5, listed_files: 5 });
  });
  test('open questions: inline and bullets', () => {
    const p = parseCellText('X — y\nDecision needed: which table owns invites?\nOpen questions:\n- a?\n- b?\n\nrest', policy);
    expect(p.openQuestions).toEqual(['which table owns invites?', 'a?', 'b?']);
  });
  test('the launcher wrapper (Steps / Rules / Finish) is not the cell — its file names are not counted', () => {
    const p = parseCellText('X — fix `src/a.ts`\n\nSteps:\n1. run scripts/ci-typecheck-changed.ts\nRules (read AGENTS.md):\n- test/rules-contract.test.ts', policy);
    expect(p.namedFiles).toEqual(['src/a.ts']);
  });
  test('«Open questions: none» is no question', () => {
    expect(parseCellText('X — y\nOpen questions: none', policy).openQuestions).toEqual([]);
  });
  test('clause counter', () => {
    expect(countDoneWhenClauses('(a) one (b) two (c) three')).toBe(3);
    expect(countDoneWhenClauses('one check')).toBe(1);
    expect(countDoneWhenClauses('')).toBe(0);
  });
});

describe('outcomes ledger', () => {
  test('CHILD_RESULT pr · a done child without a PR is interim · failures counted per cell', () => {
    expect(childResultPr('blah\nCHILD_RESULT ENT-1 pr=42485 head=abc tests=9/0 ok')).toBe(42485);
    expect(childResultPr('CHILD_RESULT ENT-1 pr=none no change')).toBe(null);
    expect(outcomeState('done', 'partial progress pushed')).toBe('interim');
    expect(outcomeState('done', 'CHILD_RESULT A pr=7 head=x')).toBe('done');
    const rows = [{ cell: 'A', state: 'failed', summary: '', at: '' }, { cell: 'a', state: 'interim', summary: '', at: '' },
      { cell: 'A', state: 'done', summary: '', at: '' }, { cell: 'B', state: 'failed', summary: '', at: '' }];
    expect(countPastFailures(rows, 'A', policy)).toBe(2);
  });
});

describe('childResultPr — false-OK guards', () => {
  test('only the LAST line counts · the cell id must match · pr=0 is no PR', () => {
    expect(childResultPr('CHILD_RESULT ENT-1 pr=42485 head=abc\n', 'ENT-1')).toBe(42485);
    expect(childResultPr('`CHILD_RESULT ent-1 pr=#42485 head=abc`', 'ENT-1')).toBe(42485);
    expect(childResultPr('CHILD_RESULT ENT-1 pr=42485 head=abc', 'ENT-2')).toBe(null);
    expect(childResultPr('CHILD_RESULT ENT-1 pr=0 head=abc', 'ENT-1')).toBe(null);
    expect(childResultPr('I will end with CHILD_RESULT ENT-1 pr=42485\nthen I stopped on the tool cap', 'ENT-1')).toBe(null);
    expect(childResultPr('example: CHILD_RESULT ENT-1 pr=42485', 'ENT-1')).toBe(null);
    expect(outcomeState('done', 'CHILD_RESULT B pr=7 head=x', 'A')).toBe('interim');
  });
});

describe('childResultPr — the graph engine end line (FLEET-DECOMPOSE-GRAPH-PR)', () => {
  const opened = 'graph pr-opened · engine graph · run run-1 · graph-run si-run-1 · kinds agent 3 · gate 4 · git 2 · judge 1 · pr https://github.com/o/r/pull/43945';
  test('pr-opened / merged with a pr url → the PR · the envelope is done, not interim · the sub-cell try is ok', () => {
    expect(childResultPr(opened, 'HETERO-M1-VERB-ON-HAND-TAB-4-1')).toBe(43945);
    expect(childResultPr('graph merged · engine graph · run r4 · pr https://github.com/o/r/pull/4')).toBe(4);
    expect(outcomeState('done', opened, 'X-1')).toBe('done');
    expect(subCellVerdict('done', opened, 'X-1')).toEqual({ ok: true, pr: 43945 });
  });
  test('false-OK guards: a failed stage · no pr segment · a quoted line · a blocked envelope', () => {
    expect(childResultPr('graph gate-failed · engine graph · run r · pr https://github.com/o/r/pull/9 · gate failed after main-sync')).toBe(null);
    expect(childResultPr('graph pr-opened · engine graph · run r')).toBe(null);
    expect(childResultPr('the child said: graph pr-opened · engine graph · pr https://github.com/o/r/pull/9')).toBe(null);
    expect(childResultPr('graph pr-opened · engine graph · run r · detail pr https://github.com/o/r/pull/9')).toBe(null);
    expect(subCellVerdict('blocked', opened, 'X-1')).toEqual({ ok: false, pr: 43945 });
  });
});

describe('verifyPlan', () => {
  test('a valid chain passes with its order', () => {
    const v = verifyPlan({ subcells: [s('P-1', ['a.ts']), s('P-2', ['b.ts'], ['P-1'])] }, policy);
    expect(v).toEqual({ ok: true, reasons: [], order: ['P-1', 'P-2'] });
  });
  test('cycle named', () => {
    const v = verifyPlan({ subcells: [s('P-1', ['a.ts'], ['P-2']), s('P-2', ['b.ts'], ['P-1'])] }, policy);
    expect(v.reasons).toEqual(['cycle in depends_on: P-1 → P-2 → P-1']);
  });
  test('too fine: a sub-cell with no file · one sub-cell only', () => {
    expect(verifyPlan({ subcells: [s('P-1', ['a.ts']), s('P-2', [])] }, policy).reasons).toEqual(['P-2: too fine — names no file']);
    expect(verifyPlan({ subcells: [s('P-1', ['a.ts'])] }, policy).reasons).toEqual(['too few sub-cells: 1 < 2 (a split into one is no split)']);
  });
  test('shared file with no order rejected · with an order accepted', () => {
    expect(verifyPlan({ subcells: [s('P-1', ['a.ts', 'b.ts']), s('P-2', ['b.ts'])] }, policy).reasons).toEqual(['P-1 and P-2 both write b.ts with no order (add depends_on)']);
    expect(verifyPlan({ subcells: [s('P-1', ['a.ts', 'b.ts']), s('P-2', ['b.ts'], ['P-1'])] }, policy).ok).toBe(true);
  });
  test('more than two files · two done-when clauses · no sim line', () => {
    const v = verifyPlan({ subcells: [s('P-1', ['a.ts', 'b.ts', 'c.ts']), s('P-2', ['d.ts'], [], { doneWhen: 'x passes; y passes', sim: '' })] }, policy);
    expect(v.reasons).toEqual(['P-1: 3 files > 2', 'P-2: more than one done-when clause', 'P-2: no sim line («eln sim new <world>/<SCENE-ID> …»)']);
  });
});

describe('parsePlanText', () => {
  test('fenced JSON with snake_case keys', () => {
    const p = parsePlanText('here\n```json\n{"subcells":[{"id":"P-1","title":"t","files":["a.ts"],"done_when":"d","depends_on":[],"sim":"eln sim new w/P-1"}]}\n```');
    expect(p).toEqual({ subcells: [{ id: 'P-1', title: 't', files: ['a.ts'], doneWhen: 'd', dependsOn: [], sim: 'eln sim new w/P-1' }] });
  });
  test('no JSON → error', () => {
    expect(parsePlanText('I cannot split this')).toEqual({ error: 'plan: no JSON object in the answer' });
  });
});

describe('planLanes', () => {
  test('independent sub-cells → one wave, own lanes · overlapping radius → one serial lane · depends_on → a later wave', () => {
    const plan: DecomposePlan = { subcells: [s('P-1', ['a.ts']), s('P-2', ['b.ts']), s('P-3', ['c.ts'])] };
    expect(planLanes(plan, ['P-1', 'P-2', 'P-3'], () => [])).toEqual([
      { lane: 'w0:P-1', wave: 0, serial: false, subcells: ['P-1'] }, { lane: 'w0:P-2', wave: 0, serial: false, subcells: ['P-2'] }, { lane: 'w0:P-3', wave: 0, serial: false, subcells: ['P-3'] }]);
    const radius = (f: readonly string[]): string[] => (f.includes('a.ts') ? ['c.ts'] : []);
    expect(planLanes(plan, ['P-1', 'P-2', 'P-3'], radius)).toEqual([
      { lane: 'w0:P-1', wave: 0, serial: true, subcells: ['P-1', 'P-3'] }, { lane: 'w0:P-2', wave: 0, serial: false, subcells: ['P-2'] }]);
    const chain: DecomposePlan = { subcells: [s('P-1', ['a.ts']), s('P-2', ['b.ts'], ['P-1']), s('P-3', ['c.ts']), s('P-4', ['d.ts'], ['P-2', 'P-3'])] };
    expect(planLanes(chain, ['P-1', 'P-2', 'P-3', 'P-4'], () => []).map((l) => [l.wave, l.subcells])).toEqual([[0, ['P-1']], [0, ['P-3']], [1, ['P-2']], [2, ['P-4']]]);
  });
});

describe('runLane', () => {
  test('a sub-cell failing twice stops the lane · the rest not started · a rerun of the lane launches nothing more', async () => {
    const calls: string[] = [];
    const lane = { lane: 'w0:P-1', wave: 0, serial: true, subcells: ['P-1', 'P-2', 'P-3'] };
    const subs = new Map([s('P-1', ['a.ts']), s('P-2', ['b.ts']), s('P-3', ['c.ts'])].map((x) => [x.id, x]));
    const run = async (x: SubCell, a: number) => { calls.push(`${x.id}#${a}`); return x.id === 'P-2' ? { ok: false, pr: null, summary: 'tool cap' } : { ok: true, pr: 7, summary: 'ok' }; };
    const memo = { tries: new Map(), prs: new Map() };
    const r = await runLane(lane, subs, 2, run, { memo });
    expect(calls).toEqual(['P-1#1', 'P-2#1', 'P-2#2']);
    expect([r.ok, r.autopsy, r.skipped]).toEqual([false, 'P-2 failed 2/2 tries — #1: tool cap · #2: tool cap', ['P-3']]);
    await runLane(lane, subs, 2, run, { memo });
    expect(calls).toEqual(['P-1#1', 'P-2#1', 'P-2#2']);
  });
});

describe('subcellGoalText', () => {
  test('base = main ⊕ each dependency branch · the parent rules carried with the sub-cell id', () => {
    const parent = { id: 'g1', cellId: 'ENT-X', goal: 'ENT-X — big\n\nRules (read AGENTS.md):\n- Last line: `CHILD_RESULT ENT-X pr=<number>`' };
    const plan = { subcells: [s('ENT-X-1', ['a.ts']), s('ENT-X-2', ['b.ts'], ['ENT-X-1'])] };
    const t = subcellGoalText(parent, plan.subcells[1]!, plan);
    expect(t.split('\n')[0]).toBe('ENT-X-2 — ENT-X-2 (sub-cell 2/2 of ENT-X)');
    expect(t).toContain('git checkout -B fleet/ent-x-2 origin/main && git merge --no-edit origin/fleet/ent-x-1');
    expect(t).toContain('- Last line: `CHILD_RESULT ENT-X-2 pr=<number>`');
  });
});

describe('scout ⊕ path grounding', () => {
  test('files whose path shares the most cell words come first', () => {
    const files = ['src/nexus/members/org-ledger.ts', 'src/nexus/members/org-admin-store.ts', 'src/kit/ledger/x.ts', 'src/ui/button.ts'];
    expect(scoutCandidates('ENT-LEDGER-UNIFY — one orgs ledger table', files, policy)).toEqual(['src/nexus/members/org-ledger.ts', 'src/kit/ledger/x.ts', 'src/nexus/members/org-admin-store.ts']);
  });
  test('a file that does not exist in a directory that does not exist is rejected · a new file in a real directory passes', () => {
    const state = (p: string): 'file' | 'dir' | 'missing' => (p === 'src/a.ts' ? 'file' : p === 'src' ? 'dir' : 'missing');
    expect(verifyPlan({ subcells: [s('P-1', ['src/a.ts']), s('P-2', ['src/enterprise/orgs.ts'])] }, policy, state).reasons)
      .toEqual(['P-2: src/enterprise/orgs.ts does not exist and neither does src/enterprise/ — pick files from the candidate list']);
    expect(verifyPlan({ subcells: [s('P-1', ['src/a.ts']), s('P-2', ['src/b.ts'])] }, policy, state).ok).toBe(true);
  });
  test('FLEET-BATCH-NO-REFUSE: a new file the goal lists (or a sibling in its new directory) is never «does not exist»', () => {
    const state = (p: string): 'file' | 'dir' | 'missing' => (p === 'src/a.ts' ? 'file' : p === 'src' ? 'dir' : 'missing');
    const declared = ['src/sim/browser/x.ts', 'src/sim/browser/x.sim.test.ts'];
    expect(verifyPlan({ subcells: [s('P-1', ['src/sim/browser/x.ts']), s('P-2', ['src/sim/browser/y.ts'])] }, policy, state, declared).ok).toBe(true);
    expect(verifyPlan({ subcells: [s('P-1', ['src/sim/browser/x.ts']), s('P-2', ['src/enterprise/orgs.ts'])] }, policy, state, declared).reasons)
      .toEqual(['P-2: src/enterprise/orgs.ts does not exist and neither does src/enterprise/ — pick files from the candidate list']);
  });
  test('«and» inside one done-when is one clause', () => {
    expect(countDoneWhenClauses('settings and vault pages render English')).toBe(1);
  });
});

describe('FLEET-BATCH-NO-REFUSE size', () => {
  const text = 'Add a device to src/sim/browser/x.ts (+ .sim.test.ts): tabs, history, find, zoom, downloads, bookmarks. Done when: test passes.';
  test('a goal listing 2 files is as is (small) though its title lists 7 items and it failed 4 times', () => {
    const v = sizeGoal({ goal: { id: 'g', goal: text, files: ['src/sim/browser/x.ts', 'src/sim/browser/x.sim.test.ts'] }, parsed: parseCellText(text, policy), files: [], radiusFiles: 0, pastFailures: 4 }, policy);
    expect([v.size_class, v.as_is, v.listed_files, v.reasons]).toEqual(['small', true, 2, []]);
  });
  test('no listed files → the bounds decide (big on title items)', () => {
    const v = sizeGoal({ goal: { id: 'g', goal: text }, parsed: parseCellText(text, policy), files: [], radiusFiles: 0, pastFailures: 0 }, policy);
    expect([v.size_class, v.as_is]).toEqual(['big', false]);
  });
  test('4 listed files > as_is_max_listed_files 3 → the bounds decide', () => {
    const v = sizeGoal({ goal: { id: 'g', goal: text, files: ['a.ts', 'b.ts', 'c.ts', 'd.ts'] }, parsed: parseCellText(text, policy), files: [], radiusFiles: 0, pastFailures: 0 }, policy);
    expect([v.size_class, v.as_is, v.listed_files]).toEqual(['big', false, 4]);
  });
});

describe('subcellContract (#43790 review: omitted edge_ids is not «no edge applies»)', () => {
  const proof = { kind: 'test', ref: 'src/worker/fleet-decompose.test.ts', status: 'exists' } as const;
  const parent = {
    contract: 'goal-contract@1' as const,
    core: [{ id: 'C1', claim: 'first', security4: 'none' as const, proof }, { id: 'C2', claim: 'second', security4: 'none' as const, proof }],
    edges: [{ id: 'E1', case: 'shared boundary', expect: 'pinned' as const, proof }],
  };
  test('a parent with edges refuses a sub-cell that omits or empties edge_ids (a code cell carries ≥1 edge · #43818 review r3)', () => {
    expect(subcellContract(parent, s('P-1', ['a.ts'], [], { coreId: 'C1' }))).toBeUndefined();
    expect(subcellContract(parent, s('P-2', ['b.ts'], [], { coreId: 'C2', edgeIds: [] }))).toBeUndefined();
    expect(subcellContract(parent, s('P-1', ['a.ts'], [], { coreId: 'C1', edgeIds: ['E1'] }))?.edges.map(e => e.id)).toEqual(['E1']);
  });
  test('verifyPlan names both sub-cells and still requires every parent edge to be carried', () => {
    const v = verifyPlan({ subcells: [s('P-1', ['a.ts'], [], { coreId: 'C1' }), s('P-2', ['b.ts'], ['P-1'], { coreId: 'C2', edgeIds: [] })] }, policy, () => 'file', [], parent);
    expect(v.reasons).toEqual(['P-1: choose one parent core_id and at least one parent edge_id it carries', 'P-2: choose one parent core_id and at least one parent edge_id it carries', 'P-1 and P-2 have the same done-when: say what each piece builds', 'No sub-cell covers edge E1']);
    expect(verifyPlan({ subcells: [s('P-1', ['a.ts'], [], { coreId: 'C1', edgeIds: ['E1'] }), s('P-2', ['b.ts'], ['P-1'], { coreId: 'C2', edgeIds: ['E1'], doneWhen: 'the second works' })] }, policy, () => 'file', [], parent).reasons).toEqual([]);
  });
  test('two pieces with one scene, the scene of the parent, or the words of a brother or the parent are no plan', () => {
    const whole = { ...parent, core: parent.core.map(row => ({ ...row, proof: { kind: 'sim' as const, ref: 'fleet/WHOLE', status: 'new' as const } })) };
    const plan = (a: object, b: object) => verifyPlan({ subcells: [s('P-1', ['a.ts'], [], { coreId: 'C1', edgeIds: ['E1'], doneWhen: 'one works', ...a }),
      s('P-2', ['b.ts'], [], { coreId: 'C2', edgeIds: ['E1'], doneWhen: 'two works', ...b })] }, policy, () => 'file', [], whole).reasons;
    expect(plan({}, {})).toEqual([]);
    expect(plan({}, { sim: 'eln sim new fleet/P-1 --cell P-2' })).toEqual(['P-1 and P-2 name one scene (fleet/P-1): give each piece its own scene and file']);
    expect(plan({ sim: 'eln sim new fleet/WHOLE --cell P-1' }, {})).toEqual(['P-1: fleet/WHOLE proves the whole parent: name a scene for what this piece builds']);
    expect(plan({}, { doneWhen: 'one works' })).toEqual(['P-1 and P-2 have the same done-when: say what each piece builds']);
    expect(plan({}, { doneWhen: 'second' })).toEqual(['P-2: its done-when is a row of the parent, word for word: say what this piece builds']);
  });
  test('a parent without edges accepts an omitted edge_ids', () => {
    expect(subcellContract({ ...parent, edges: [], edges_none_reason: 'none' }, s('P-1', ['a.ts'], [], { coreId: 'C1' }))?.edges_none_reason).toBe('The parent contract has no edge rows');
  });
});

describe('subcellContractFor (#43818 review: a parent without a contract still splits)', () => {
  test('a legacy parent promotes each sub-cell from its done-when and the planned scene of its sim line — complete, all three blocks', () => {
    const sub = s('P-1', ['src/worker/a.ts'], [], { sim: 'eln sim new worker/P-ONE-SCENE --cell P-1' });
    const c = subcellContractFor({ goal: 'LEGACY big goal without a contract' }, sub);
    const scene = { kind: 'sim', ref: 'worker/P-ONE-SCENE', status: 'new' };
    expect(c).toMatchObject({ core: [{ id: 'C1', claim: 'bun test x.test.ts passes', proof: scene }], sim: { device: 'worker', status: 'exists' },
      edges: [{ id: 'E1', proof: scene }], universe: [{ id: 'U1', universe: 'test', proof: scene }] });
    expect(c?.edges_none_reason).toBeUndefined();
  });
  test('an unknown sim world or a broken parent contract gives no contract (register names why)', () => {
    expect(subcellContractFor({ goal: 'LEGACY' }, s('P-1', ['a.ts'], [], { sim: 'eln sim new nowhere/SCENE --cell P-1' }))).toBeUndefined();
    expect(subcellContractFor({ goal: 'G', contract: { contract: 'goal-contract@1', core: [] } }, s('P-1', ['a.ts']))).toBeUndefined();
  });
});

describe('fleet decomposition module boundaries', () => {
  for (const seed of [1, 2, 3]) {
    test(`hot split preserves graph routes (seed ${seed})`, async () => {
      const [scene] = hotSplitScenarios;
      const universeRoot = mkdtempSync(join(tmpdir(), 'fleet-decompose-hot-split-'));
      try {
        const recorder = createSimWorldRecorder({ dir: universeRoot, world: 'fleet', scenario: scene!.id, engine: 'legacy', seed });
        expect(await scene!.run({
          world: 'fleet', scenarioId: scene!.id, seed, engine: 'legacy', universeRoot,
          random: () => seed / 4,
          recorder,
          device: () => { throw new Error('No devices used by this scene'); },
          readProduct: productReader(join(import.meta.dir, '../..'), recorder, new Set()),
        })).toEqual({ ok: true });
      } finally {
        rmSync(universeRoot, { recursive: true, force: true });
      }
    });
  }
});

test('only verified conductor rows reach a host, a placed child stays pinned, and a rejected goal never launches', async () => {
  const root = mkdtempSync(join(tmpdir(), 'split-route-'));
  try {
    expect(await checkSplit(root)).toEqual({
      trace: ['ready:SPLIT-ONE', 'SPLIT-ONE:routed', 'SPLIT-ONE:verified', 'sim-host:SPLIT-ONE:verified:SPLIT',
        'ready:SPLIT-TWO', 'SPLIT-TWO:routed', 'SPLIT-TWO:card'],
      pinned: true, prs: [50101, 50101], refused: true, batches: 1,
    });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 10000);

test('supply refill cannot preempt a split waiting for its conductor route', () => {
  const empty = new Set<string>();
  const cell = { id: 'SPLIT-ONE', title: 'Child', priority: 'P1' as const, status: 'yellow' as const,
    source: 'parent:SPLIT (FLEET-GOAL-AUTO-DECOMPOSE)', body: 'Split files: ["src/child.ts"]\nChild task',
    updatedAt: '2026-12-17T10:00:00Z', updatedBy: 'OP' };
  const facts = { mainLog: '', conductorLive: empty, openPrCells: empty, recentlyInjected: empty };
  expect(skipReason(cell, empty, facts, loadRefillPolicy())).toBe('in-conductor');
  expect(skipReason({ ...cell, source: 'ordinary' }, empty, facts, loadRefillPolicy())).toBeNull();
});
