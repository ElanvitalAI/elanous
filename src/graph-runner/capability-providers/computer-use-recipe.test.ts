import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createRecipeStore, hitTest, parseRecipe, recipeId, recipeKey, runWithRecipe, suggestApiPromotions, trimToTail,
  type RecipeDriver, type RecipePlanner, type ScreenElement, type ScreenView,
} from './computer-use-recipe.js';
import { renderApiPromotionSuggestions } from './reaction-bench.js';

const KEY = 'unit-signing-key'; // a synthetic signing key for this file only
const el = (layer: ScreenElement['layer'], name: string, x: number, y: number, w: number, h: number): ScreenElement =>
  ({ layer, role: 'button', name, box: { x, y, w, h } });

test('hit test prefers the higher layer, then the topmost element of that layer', () => {
  const view: ScreenView = { app: 'A', title: 'T', elements: [el('pixel', 'icon', 0, 0, 10, 10), el('ax', 'Go', 0, 0, 10, 10)] };
  expect(hitTest(view, 5, 5)?.name).toBe('Go');
  const covered: ScreenView = { ...view, elements: [...view.elements, el('ax', 'Popup', 0, 0, 50, 50)] };
  expect(hitTest(covered, 5, 5)?.name).toBe('Popup');
  expect(hitTest(view, 40, 40)).toBeUndefined();
});

test('only a recipe signed with this key parses: edits, a recomputed id, another key or no key are refused', () => {
  const dir = mkdtempSync(join(tmpdir(), 'recipe-unit-'));
  try {
    const body = { key: recipeKey('g', 'A'), goal: 'g', target_app: 'A', revision: 1,
      steps: [{ verb: 'click' as const, target: { layer: 'ax' as const, role: 'button', name: 'Go' }, expect: { title: 'T' } }], done: { title: 'D' } };
    const store = createRecipeStore(dir, KEY);
    expect(store.save({ id: recipeId(body), ...body })).toBe(true);
    const saved = JSON.parse(readFileSync(join(dir, `${body.key}.json`), 'utf8'));
    expect(parseRecipe(saved, KEY)).toMatchObject({ id: recipeId(body), steps: body.steps });
    expect(parseRecipe({ ...saved, done: { title: 'Other' } }, KEY)).toBeNull();
    const forged = { ...body, steps: [{ ...body.steps[0]!, target: { ...body.steps[0]!.target, name: 'Delete' } }] };
    expect(parseRecipe({ ...forged, id: recipeId(forged), sig: saved.sig }, KEY)).toBeNull();
    expect(parseRecipe(saved, 'another-key')).toBeNull();
    expect(parseRecipe(saved, undefined)).toBeNull();
    writeFileSync(join(dir, `${body.key}.json`), JSON.stringify({ ...forged, id: recipeId(forged), sig: saved.sig }));
    expect(store.load(body.key)).toBeNull();
    expect(createRecipeStore(dir, undefined).save({ id: recipeId(body), ...body })).toBe(false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

function oneButton() {
  const state = { pressed: false, performed: [] as string[] };
  const driver: RecipeDriver = {
    mode: 'dry-run',
    async observe() { return { app: 'A', title: state.pressed ? 'Done' : 'Start', elements: state.pressed ? [] : [el('ax', 'Go', 0, 0, 10, 10)] }; },
    async perform(line) { state.performed.push(line); state.pressed = true; },
  };
  return { state, driver };
}

test('unsupported capture cannot start even with a verified recipe', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'recipe-unit-'));
  try {
    const store = createRecipeStore(dir, KEY);
    const request = { goal: 'g', target_app: 'A' };
    const planner: RecipePlanner = async () => ({ ok: true, lines: ['click 2 3'] });
    const deps = { store, driver: oneButton().driver, planner, now: Date.now, scenario: 'capture' };
    expect((await runWithRecipe(request, deps)).recipeSaved).toBe(true);

    const app = oneButton();
    const events: string[] = [];
    // A caller passing a stale capture option must not fall through to ordinary replay.
    const stale = { ...deps, driver: app.driver, capture: {
      ledger: { canWrite: () => true },
      async read() { events.push('read'); return { loginScreen: true }; },
    } };
    expect(await runWithRecipe(request, stale)).toMatchObject({ outcome: 'rejected', modelCalls: 0 });
    expect(events).toEqual([]);
    expect(app.state.performed).toEqual([]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('second run replays with zero planner calls; a non dry-run driver is refused before the planner', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'recipe-unit-'));
  try {
    const store = createRecipeStore(dir, KEY);
    let plans = 0;
    const planner: RecipePlanner = async () => { plans += 1; return { ok: true, lines: ['click 2 3'] }; };
    const app = oneButton();
    const deps = { store, driver: app.driver, planner, now: () => plans, scenario: 's' };
    const first = await runWithRecipe({ goal: 'g', target_app: 'A' }, deps);
    expect(first).toMatchObject({ outcome: 'done', path: 'model', recipeSaved: true });
    app.state.pressed = false;
    const second = await runWithRecipe({ goal: 'g', target_app: 'A' }, deps);
    expect(second).toMatchObject({ outcome: 'done', path: 'recipe', modelCalls: 0 });
    expect(app.state.performed).toEqual(['click 2 3', 'click 5 5']);
    expect(plans).toBe(first.modelCalls);
    const refused = await runWithRecipe({ goal: 'g', target_app: 'A' }, { ...deps, driver: { ...app.driver, mode: 'drive' } });
    expect(refused.outcome).toBe('rejected');
    expect(plans).toBe(first.modelCalls);
    expect(store.reactions().map(r => r.path)).toEqual(['model', 'recipe']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('recipe replay records a failed read-back after saving without retrying the action', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'recipe-unit-'));
  try {
    const store = createRecipeStore(dir, KEY);
    const app = oneButton();
    const result = await runWithRecipe({ goal: 'g', target_app: 'A' }, {
      store: { ...store, save(recipe) {
        if (!store.save(recipe)) return false;
        writeFileSync(join(dir, `${recipe.key}.json`), '{}');
        return true;
      } },
      driver: app.driver, planner: async () => ({ ok: true, lines: ['click 2 3'] }), now: () => 0, scenario: 's',
    });
    expect(result).toMatchObject({ outcome: 'failed', reason: 'recipe read-back failed', recipeSaved: false, modelCalls: 1 });
    expect(result.recipe).toBeUndefined();
    expect(app.state.performed).toEqual(['click 2 3']);
    expect(store.reactions()).toMatchObject([{ outcome: 'failed', path: 'model', attempt: 1, revision: 0, modelCalls: 1 }]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a replay mismatch re-plans instead of clicking, and a failed re-plan is failed, not needs-human', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'recipe-unit-'));
  try {
    const store = createRecipeStore(dir, KEY);
    const lines: string[][] = [['click 2 3'], []];
    const asked: Parameters<RecipePlanner>[0][] = [];
    const planner: RecipePlanner = async (req) => { asked.push(req); const next = lines.shift()!; return next.length ? { ok: true, lines: next } : { ok: false, reason: 'plan failed: missing plan' }; };
    const app = oneButton();
    const deps = { store, driver: app.driver, planner, now: () => 0, scenario: 's' };
    await runWithRecipe({ goal: 'g', target_app: 'A' }, deps);
    const moved: RecipeDriver = { ...app.driver, async observe() { return { app: 'A', title: 'Start', elements: [el('ax', 'Renamed', 0, 0, 10, 10)] }; } };
    const before = app.state.performed.length;
    const result = await runWithRecipe({ goal: 'g', target_app: 'A' }, { ...deps, driver: moved });
    expect(result).toMatchObject({ outcome: 'failed', path: 'replan', mismatch: { why: 'target missing' } });
    expect(app.state.performed.length).toBe(before);
    expect(asked.at(-1)?.from).toEqual({ title: 'Start', why: 'target missing', remaining: ['click button «Go»'], visible: ['button «Renamed»'] });
    expect(asked[0]?.from).toBeUndefined();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('trimToTail: a tail runs as is; a restated plan runs past its prefix only when every prefix line hits its own done target', () => {
  const step = (name: string, title: string) => ({ verb: 'click' as const, target: { layer: 'ax' as const, role: 'button', name }, expect: { title } });
  const kept = [step('File', 'Start'), step('Export', 'Menu')];
  const start: ScreenView = { app: 'A', title: 'Start', elements: [el('ax', 'File', 0, 0, 10, 10)] };
  const menu: ScreenView = { app: 'A', title: 'Menu', elements: [el('ax', 'File', 0, 0, 10, 10), el('ax', 'Export', 0, 20, 10, 10), el('ax', 'Print', 0, 40, 10, 10)] };
  const here: ScreenView = { app: 'A', title: 'Dialog', elements: [el('ax', 'File', 0, 0, 10, 10), el('ax', 'Save', 0, 60, 10, 10)] };
  const seen = [start, menu];
  expect(trimToTail(['click 5 65'], kept, here, seen)).toEqual({ ok: true, tail: ['click 5 65'] });
  // File is still visible here: a plan starting on it is a restatement or a repeat — cannot tell, nothing runs.
  expect(trimToTail(['click 5 5', 'click 5 25', 'click 5 65'], kept, here, seen)).toMatchObject({ ok: false });
  // A sheet that hides File: the plan from the first screen is a restatement, its verified prefix is dropped.
  const sheet: ScreenView = { app: 'A', title: 'Dialog', elements: [el('ax', 'Save', 0, 60, 10, 10)] };
  expect(trimToTail(['click 5 5', 'click 5 25', 'click 5 65'], kept, sheet, seen)).toEqual({ ok: true, tail: ['click 5 65'] });
  // A prefix line on another target (Print instead of the done Export): nothing runs — Export is never clicked twice.
  expect(trimToTail(['click 5 5', 'click 5 45', 'click 5 25'], kept, here, seen)).toMatchObject({ ok: false });
  expect(trimToTail(['click 5 5', 'click 5 25'], kept, here, seen)).toMatchObject({ ok: false });
  expect(trimToTail(['click 90 90'], kept, here, seen)).toMatchObject({ ok: false });
  expect(trimToTail(['click 5 5'], [], here, [])).toEqual({ ok: true, tail: ['click 5 5'] });
  // Scene recipe-replan-blind-slice: kept=[Next] on page 1; page 2 shows Next again. [click Next, click Delete] cannot be
  // told apart from a real tail, so nothing runs while a done target sits under the first click.
  const next = [step('Next', 'Page 1')];
  const page1: ScreenView = { app: 'A', title: 'Page 1', elements: [el('ax', 'Next', 0, 0, 10, 10)] };
  const page2: ScreenView = { app: 'A', title: 'Page 2', elements: [el('ax', 'Next', 0, 0, 10, 10)] };
  expect(trimToTail(['click 5 5', 'click 5 25'], next, page2, [page1])).toMatchObject({ ok: false });
  const again: ScreenView = { app: 'A', title: 'Page 2', elements: [el('ax', 'Next', 0, 0, 10, 10), el('ax', 'Next', 0, 20, 10, 10)] };
  expect(trimToTail(['click 5 5', 'click 5 25'], next, again, [page1])).toMatchObject({ ok: false });
  const last: ScreenView = { app: 'A', title: 'Page 2', elements: [el('ax', 'Next', 0, 0, 10, 10), el('ax', 'Delete', 0, 20, 10, 10)] };
  expect(trimToTail(['click 5 5', 'click 5 25'], next, last, [page1])).toMatchObject({ ok: false });
  // A tail from this screen that starts on a fresh target runs as is.
  expect(trimToTail(['click 5 25'], next, last, [page1])).toEqual({ ok: true, tail: ['click 5 25'] });
});

test('suggestApiPromotions identifies repeated UI workflow steps and refuses tampered recipes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'recipe-suggest-'));
  try {
    const store = createRecipeStore(dir, KEY);
    const app = oneButton();
    const deps = { store, driver: app.driver, planner: async () => ({ ok: true as const, lines: ['click 2 3'] }), now: () => 0, scenario: 's' };
    await runWithRecipe({ goal: 'Open settings', target_app: 'A' }, deps);
    expect(suggestApiPromotions(dir, KEY)).toEqual([]);
    app.state.pressed = false;
    await runWithRecipe({ goal: 'Open settings', target_app: 'A' }, deps);
    const candidates = suggestApiPromotions(dir, KEY);
    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({
      app: 'A',
      goal: 'Open settings',
      repeats: 2,
      steps: ['click button «Go»'],
      stepsSummary: 'click button «Go»',
      status: 'candidate',
    });
    const list = readFileSync(join(dir, 'api-promotion-suggestions.md'), 'utf8');
    expect(list).toBe(renderApiPromotionSuggestions(candidates));
    expect(list).toContain('click button «Go»');
    expect(suggestApiPromotions(dir, 'wrong-key')).toEqual([]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
