import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../ux-sim/simkit/run.js';

import { afterEach, describe, expect, test } from 'bun:test';
import { coreContract, loadGoalSizePolicy, parseGoalSizePolicy, planCoreEdgeSplit, reviewSplitRules, targetFiles } from './core-edge-split.js';
import type { GoalContract } from '../goal-contract/index.js';

const proof = { kind: 'sim' as const, ref: 'fleet/X', status: 'new' as const };
const contract = (cores: number, cases: string[]): GoalContract => ({
  contract: 'goal-contract@1', sim: { device: 'fleet', status: 'exists' },
  core: Array.from({ length: cores }, (_, i) => ({ id: `C${i + 1}`, claim: `claim ${i + 1}`, security4: 'none' as const, proof })),
  edges: cases.map((c, i) => ({ id: `E${i + 1}`, case: c, expect: 'fixed' as const, proof })),
  universe: [{ id: 'U1', universe: 'test', event: 'synthetic', proof }],
});

describe('FLEET-GOAL-SPLIT-CORE-EDGE', () => {
  const p = loadGoalSizePolicy();
  const g = { id: 'X', version: '0.4.13', kind: 'implement', title: 'X — one', done: 'X works' };

  test('a core goal written again after its split is not split again', () => {
    const c = contract(4, ['regression stays', 'the user sees one line', 'cache rewritten atomically']);
    const plan = planCoreEdgeSplit({ ...g, contract: c }, p);
    expect(plan.split).toBe(true);
    if (!plan.split) return;
    expect(plan.cells.map(x => x.id)).toEqual(['X-EDGE-E2']);
    expect(plan.drop.map(x => x.id)).toEqual(['E3']);
    const next = coreContract(c, plan, new Set(['X-EDGE-E2']));
    expect(next.edges.map(e => e.id)).toEqual(['E1']);
    expect(planCoreEdgeSplit({ ...g, contract: next }, p)).toEqual({ split: false });
  });

  test('a land-repair goal and a contractless goal are never split', () => {
    const c = contract(4, ['a', 'b', 'c', 'd', 'e']);
    expect(planCoreEdgeSplit({ ...g, kind: 'land-repair', contract: c }, p)).toEqual({ split: false });
    expect(planCoreEdgeSplit({ ...g }, p)).toEqual({ split: false });
  });

  test('target files = the pinned list, else the paths the title and done-when name', () => {
    expect(targetFiles({ files: ['src/a.ts'], title: 'src/b.ts src/c.ts', done: '' })).toEqual(['src/a.ts']);
    expect(targetFiles({ title: 'X — src/b.ts · src/c.ts', done: 'see src/b.ts' })).toEqual(['src/b.ts', 'src/c.ts']);
    expect(targetFiles({ title: 'X — config/a.yaml · https://example.com/x/y.html', done: '' })).toEqual(['config/a.yaml']);
  });

  test('user-path edges past the cap are dropped, so a rewrite never makes more cells (terra r1)', () => {
    const c = contract(4, ['regression stays', 'user a', 'user b', 'user c', 'user d', 'user e']);
    const plan = planCoreEdgeSplit({ ...g, contract: c }, p);
    if (!plan.split) throw new Error('want a split');
    expect(plan.cells.map(x => x.edge)).toEqual(['E2', 'E3', 'E4']);
    expect(plan.drop.map(x => x.id)).toEqual(['E5', 'E6']);
    const next = coreContract(c, plan, new Set(plan.cells.map(x => x.id)));
    expect(next.edges.map(e => e.id)).toEqual(['E1']);
    expect(planCoreEdgeSplit({ ...g, contract: next }, p)).toEqual({ split: false });
    // a refused cell stays in the core goal and is the only one asked for again — the total stays within the cap
    const partly = coreContract(c, plan, new Set([plan.cells[0]!.id]));
    const again = planCoreEdgeSplit({ ...g, contract: partly }, p);
    if (!again.split) throw new Error('want the refused edges asked again');
    expect(again.cells.map(x => x.edge)).toEqual(['E3', 'E4']);
  });

  test('a goal is big on its target files alone — docs/ and bin/ paths count', () => {
    const files = ['docs/a.md', 'docs/b.md', 'docs/c.md', 'bin/d.mjs', 'docs/e.md', 'docs/f.md', 'docs/g.md'];
    const plan = planCoreEdgeSplit({ ...g, title: `X — ${files.join(' ')}`, contract: contract(1, ['regression stays', 'the user sees one line']) }, p);
    expect(plan.split).toBe(true);
    if (plan.split) expect(plan.reasons).toEqual(['files 7 > 6']);
  });

  test('the policy refuses a wrong schema', () => {
    expect(() => parseGoalSizePolicy('schema: 2\ncore_edge_split: {}\n')).toThrow('schema must be 1');
  });
});

test('review split uses new-side hunk offsets and the cell contract when no C id was quoted', () => {
  const c = contract(1, ['extra coverage']);
  const body = '## CONTRACT\n```yaml\n' + JSON.stringify({ ...c, core: [{ ...c.core[0], claim: 'preserve Windows CP949 output' }] }) + '\n```';
  const decide = reviewSplitRules('diff --git a/x.ts b/x.ts\n@@ -11,2 +11,2 @@\n-old\n+new\n context\n@@ -16 +16 @@\n-before\n+after', () => 'x.ts', body);
  expect(decide('The scene never exercises Windows CP949 output')?.rule).toBe('missing-core-proof');
  expect(decide('The scene never exercises optional retries')).toBeUndefined();
  expect(decide('x.ts:12 wrong result')?.kind).toBe('edge');
  expect(decide('x.ts:11 wrong result')?.kind).toBe('core');
  expect(decide('x.ts:16 wrong result')?.kind).toBe('core');
  expect(decide('other.ts:16 wrong result')?.kind).toBe('edge');
});

const splitDirs: string[] = [];
afterEach(() => {
  for (const dir of splitDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test('SimKit land/GOAL-REVIEW-SPLIT-KEEPS-CORRECTNESS-CORE-PROOF is green on 3 seeds', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'review-split-'));
  splitDirs.push(parent);
  const result = await runSimKit({
    ref: 'land/GOAL-REVIEW-SPLIT-KEEPS-CORRECTNESS-CORE-PROOF',
    seeds: [1, 2, 3],
    isolate: 'inline',
    isolationDeps: { lockParent: parent, portFree: async () => true },
    parent,
    publish: () => null,
    sourceHead: null,
  });
  expect(result.receipt.why).toEqual([]);
  expect(result.receipt.verdict).toBe('green');
  expect(result.receipt.scenes).toEqual(['GOAL-REVIEW-SPLIT-KEEPS-CORRECTNESS-CORE-PROOF']);
  expect(result.receipt.totals).toMatchObject({ runs: 3, pass: 3, failures: 0 });
}, 120_000);
