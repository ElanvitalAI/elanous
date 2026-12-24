import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { noteRename } from '../../rtcu/recipe-renames.js';
import { createRecipeStore, recipeKey, runWithRecipe, type ScreenElement } from './computer-use-recipe.js';

test('replay uses a rename without rewriting the signed recipe and stops safely', async () => {
  const project = mkdtempSync(join(tmpdir(), 'rename-replay-'));
  try {
    const store = createRecipeStore(join(project, 'recipes'), 'test-signing-key');
    const request = { goal: 'Submit form', target_app: 'Form' };
    const old: ScreenElement = { layer: 'dom', role: 'button', name: 'Send request', box: { x: 0, y: 0, w: 10, h: 10 } };
    const next: ScreenElement = { ...old, name: 'Submit request', box: { x: 100, y: 30, w: 20, h: 20 } };
    let elements = [old], done = false, plans = 0;
    const clicks: string[] = [], asked: string[] = [];
    const deps = { project, confirm: async (step: { target: { name: string } }) => { asked.push(step.target.name); return true; }, store, scenario: 'fixture', now: () => 0, driver: {
      mode: 'dry-run', observe: async () => ({ app: 'Form', title: done ? 'Done' : 'Start', elements: done ? [] : elements }),
      perform: async (line: string) => { clicks.push(line); done = true; },
    }, planner: async () => { plans++; return { ok: true as const, lines: ['click 5 5'] }; } };
    expect((await runWithRecipe(request, deps)).recipeSaved).toBe(true);
    const file = join(project, 'recipes', `${recipeKey(request.goal, request.target_app)}.json`);
    const signed = readFileSync(file, 'utf8');
    const rename = { dataEl: 'submit', oldName: 'Send request', newName: 'Submit request', boardId: 'form', at: '2026-01-01' };
    noteRename(project, rename);
    done = false; elements = [next]; clicks.length = 0;
    expect(await runWithRecipe(request, deps)).toMatchObject({ outcome: 'done', path: 'recipe', modelCalls: 0 });
    expect(clicks).toEqual(['click 110 40']);
    expect(asked).toEqual(['Send request', 'Submit request']); // once when it was recorded, once now, by the name on the screen
    expect(readFileSync(file, 'utf8')).toBe(signed);
    expect(store.reactions().at(-1)?.renames).toEqual([{ step: 1, rename }]);
    for (const bad of [[], [next, { ...next }]]) {
      done = false; elements = bad; clicks.length = 0;
      expect(await runWithRecipe(request, deps)).toMatchObject({ outcome: 'needs-human', modelCalls: 0 });
      expect(clicks).toEqual([]);
    }
    expect(plans).toBe(1);
  } finally { rmSync(project, { recursive: true, force: true }); }
});
