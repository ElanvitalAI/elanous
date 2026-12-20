// COEVO-WEAVE-RECIPE-GRAPH — recipe ↔ weave subgraph · repair rows from edge results. Expected values are literals.
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRecipeStore, recipeId, recipeKey } from '../graph-runner/capability-providers/computer-use-recipe.js';
import { recipeRepairs, recipeToWeave, weaveToRecipe } from './recipe-weave.js';
import type { EdgeReport } from '../nexus/api/weave-play-wire.js';

const KEY = 'unit-test-signing-key-0123456789abcdef';
function signed() {
  const dir = mkdtempSync(join(tmpdir(), 'recipe-weave-'));
  const body = { key: recipeKey('Save the note', 'Notes'), goal: 'Save the note', target_app: 'Notes', revision: 2,
    steps: [{ verb: 'type' as const, target: { layer: 'dom' as const, role: 'textbox', name: 'Title' }, text: 'Plan', expect: { title: 'Note' } },
      { verb: 'click' as const, target: { layer: 'ax' as const, role: 'button', name: 'Save' }, expect: { title: 'Note' } }], done: { title: 'Saved' } };
  const store = createRecipeStore(dir, KEY);
  store.save({ id: recipeId(body), ...body });
  return { dir, recipe: store.load(body.key)! };
}

test('round trip: export → import → export is byte-identical · a typed step keeps its text', () => {
  const { dir, recipe } = signed();
  try {
    const yaml = recipeToWeave(recipe);
    const back = weaveToRecipe(yaml, KEY);
    expect(back).toEqual(recipe);
    expect(recipeToWeave(back)).toBe(yaml);
    expect(yaml).toContain('requires: computer-use.run@1');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('import refuses an edited subgraph, another key and a graph that is no recipe', () => {
  const { dir, recipe } = signed();
  try {
    const yaml = recipeToWeave(recipe);
    expect(() => weaveToRecipe(yaml.replace('text: Plan', 'text: Plan B'), KEY)).toThrow('not this recipe');
    expect(() => weaveToRecipe(yaml, 'another-key-0123456789abcdef0123')).toThrow('not this recipe');
    expect(() => weaveToRecipe(yaml.replace('done: step-2', 'done: done'), KEY)).toThrow('flow or node inputs were edited');
    expect(() => weaveToRecipe(yaml.replace('target_app: Notes', 'target_app: Terminal'), KEY)).toThrow('not this recipe');
    expect(() => weaveToRecipe('apiVersion: elanous.dev/graph/v2\nnodes: []\n', KEY)).toThrow('no nodes');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('repairs: one row per unfinished or invariant-breaking edge · a step target names its step', () => {
  const { dir, recipe } = signed();
  try {
    const inv = { settled: true, visitsWithinCap: true, effectsOnce: true };
    const report: EdgeReport = { count: 3, seed: 1, passed: 3, rate: 1, rows: [
      { id: 'node-fail:step-2#1', seed: 1, axis: 'node-fail', target: 'step-2', status: 'failed', invariants: inv, pass: true, playId: 'p1' },
      { id: 'clock-skew:clock#2', seed: 2, axis: 'clock-skew', target: 'clock', status: 'done', invariants: inv, pass: true, playId: 'p2' },
      { id: 'empty-trigger:trigger#3', seed: 3, axis: 'empty-trigger', target: 'trigger', status: 'done', invariants: { ...inv, settled: false }, pass: false, playId: 'p3' },
    ] };
    const rows = recipeRepairs(recipe, report, 'run-1');
    expect(rows.map((r) => [r.scenario, r.step, r.playId, r.runId])).toEqual([['node-fail:step-2#1', 2, 'p1', 'run-1'], ['empty-trigger:trigger#3', null, 'p3', 'run-1']]);
    expect(rows[0]!.suggestion).toContain('step 2 (click button «Save»)');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
