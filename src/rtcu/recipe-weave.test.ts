// COEVO-WEAVE-RECIPE-GRAPH — recipe ↔ weave subgraph · repair rows from edge results. Expected values are literals.
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { parse as parseYaml } from 'yaml';
import { playWeave } from '../graph-v2/play/play.js';
import { parseScreenRecordings } from '../graph-v2/play/screen-recording.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRecipeStore, recipeId, recipeKey } from '../graph-runner/capability-providers/computer-use-recipe.js';
import { recipeRepairs, recipeToWeave, screenRunRecipeDraft, weaveToRecipe } from './recipe-weave.js';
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

test('signed irreversible step survives round trip and Play stops before it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'recipe-irreversible-'));
  try {
    const body = { key: recipeKey('Open display settings', 'FixtureSettings'), goal: 'Open display settings', target_app: 'FixtureSettings', revision: 1,
      steps: [
        { verb: 'click' as const, target: { layer: 'ax' as const, role: 'button', name: 'Display' }, expect: { title: 'Settings' } },
        { verb: 'click' as const, target: { layer: 'ax' as const, role: 'button', name: 'Resolution' }, expect: { title: 'Display' }, irreversible: true },
      ], done: { title: 'Resolution' } };
    const store = createRecipeStore(dir, KEY);
    expect(store.save({ id: recipeId(body), ...body })).toBe(true);
    const recipe = store.load(body.key)!;
    expect(recipe.steps[1]?.irreversible).toBe(true);
    const yaml = recipeToWeave(recipe);
    expect(parseYaml(yaml).nodes[1].irreversible).toBe(true);
    expect(weaveToRecipe(yaml, KEY)).toEqual(recipe);
    expect(recipeToWeave(weaveToRecipe(yaml, KEY))).toBe(yaml);
    const recordings = parseScreenRecordings(readFileSync(join(import.meta.dir, '../graph-v2/play/fixtures/weave-screen-action.screen.json'), 'utf8'));
    const out = await playWeave({ yaml, root: dir, screenRecordings: recordings });
    if (!out.ok) throw new Error(out.error + ' ' + JSON.stringify(out.lines));
    expect(out.play.status).toBe('paused');
    expect(out.play.pausedAt).toBe('step-2');
    expect(out.detail.calls.filter(c => c.nodeId === 'step-2')).toHaveLength(0);
    const resumed = await playWeave({ yaml, root: dir, screenRecordings: recordings, continuePlayId: out.play.playId });
    if (!resumed.ok) throw new Error(resumed.error);
    expect(resumed.play.status).toBe('done');
    expect(resumed.detail.calls.filter(c => c.nodeId === 'step-2')).toHaveLength(1);
    expect(() => weaveToRecipe(yaml.replace('irreversible: true', 'irreversible: false'), KEY)).toThrow();
    const firstBody = { ...body, revision: 2, steps: [{ ...body.steps[0]!, irreversible: true }, body.steps[1]!] };
    expect(store.save({ id: recipeId(firstBody), ...firstBody })).toBe(true);
    const firstRecipe = store.load(body.key)!;
    const first = await playWeave({ yaml: recipeToWeave(firstRecipe), root: dir, screenRecordings: recordings });
    if (!first.ok) throw new Error(first.error);
    expect(first.play.status).toBe('paused');
    expect(first.play.pausedAt).toBe('step-1');
    expect(first.detail.calls).toHaveLength(0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a weave exported before «Submit» was a word that asks still comes in, and asks from then on', () => {
  const dir = mkdtempSync(join(tmpdir(), 'recipe-older-export-'));
  try {
    const body = { key: recipeKey('Submit the form', 'Fixture'), goal: 'Submit the form', target_app: 'Fixture', revision: 1,
      steps: [{ verb: 'click' as const, target: { layer: 'ax' as const, role: 'button', name: 'Submit' }, expect: { title: 'Form' } }], done: { title: 'Done' } };
    const store = createRecipeStore(dir, KEY);
    expect(store.save({ id: recipeId(body), ...body })).toBe(true);
    const recipe = store.load(body.key)!;
    const yaml = recipeToWeave(recipe);
    const older = yaml.replace(/^ *irreversible: true\n/m, '');
    expect(older).not.toBe(yaml);
    expect(weaveToRecipe(older, KEY)).toEqual(recipe);
    expect(recipeToWeave(weaveToRecipe(older, KEY))).toBe(yaml);
    expect(() => weaveToRecipe(yaml.replace('irreversible: true', 'irreversible: false'), KEY)).toThrow();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('screen draft keeps a screen node for every step while excluding typed and masked values', () => {
  const { dir, recipe } = signed();
  try {
    const draft = screenRunRecipeDraft(recipe, new Set([1]));
    expect('yaml' in draft).toBe(true);
    if (!('yaml' in draft)) throw new Error(draft.error);
    expect(draft.yaml).not.toContain('Plan');
    const doc = parseYaml(draft.yaml) as { nodes: Array<{ type?: string; requires?: string; with?: { step?: { text?: string } } }> };
    expect(doc.nodes).toHaveLength(recipe.steps.length);
    expect(doc.nodes.every(node => node.type === 'computer-use' && node.requires === 'computer-use.run@1')).toBe(true);
    expect(doc.nodes.every(node => node.with?.step?.text === undefined)).toBe(true);
    expect(draft.yaml).not.toContain('hitl:');
    expect((screenRunRecipeDraft({ ...recipe, goal: 'Plan' }))).toEqual({ error: 'The draft could not be made without a private value.' });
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
