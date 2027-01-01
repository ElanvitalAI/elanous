// RTCU-RECIPE-REPLAY proof — the same screen job three times: the first run plans with the model (the real computer-use
// capability in dry-run, brain recorded), the second and third replay the stored recipe with zero model calls, and every run
// leaves a reaction-bench row. Edges (synthetic events on the same app): a moved button still replays with zero model calls;
// a renamed menu item or a covering popup stops the replay before any click on a guess and re-plans only the rest (dry-run),
// updating the recipe; an edited recipe file is not trusted; non dry-run drivers are refused untouched; a typed secret never
// enters a recipe; a plan that clicks on nothing fails without the click. Wrong-target clicks across the whole scene = 0.
// The real modules run (computer-use-recipe.ts · computer-use.ts); only the app and the brain's lines are synthetic. No shadow mode.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runReactionBench } from '../../../bench/bench.js';
import { createComputerUseProvider } from '../../../graph-runner/capability-providers/computer-use.js';
import {
  createRecipeStore, hitTest, plannerFromProvider, recipeId, recipeKey, runWithRecipe,
  type RecipeDriver, type RecipeRunResult, type RecipeStep, type ScreenElement, type ScreenView,
} from '../../../graph-runner/capability-providers/computer-use-recipe.js';
import { fakeBrain } from '../graph/rtcu-capability-adapter.js';
import type { SimWorldScenario } from '../types.js';

const SCENE = 'GOAL-RTCU-RECIPE-REPLAY-PROOF';
const APP = 'FixtureApp';
const GOAL = 'Export the open note as PDF';
const el = (layer: ScreenElement['layer'], role: string, name: string, x: number, y: number, w: number, h: number): ScreenElement =>
  ({ layer, role, name, box: { x, y, w, h } });

/** A notes app: File → «Export as PDF…» → Save. Knobs are the synthetic events of the edges. */
function notesApp() {
  const app = { state: 'main', menuLabel: 'Export as PDF…', saveAt: [280, 190] as [number, number], popup: false, saveBroken: false, wizard: false,
    titleMismatchOnce: false, clicks: [] as string[], wrongClicks: 0, typed: [] as string[], observes: 0 };
  const view = (): ScreenView => {
    const file = [el('pixel', 'image', 'file-icon', 10, 0, 40, 20), el('ax', 'menu', 'File', 10, 0, 40, 20)];
    const cover = app.popup ? [el('ax', 'dialog', 'Update available', 0, 0, 200, 100)] : [];
    const title = (normal: string) => {
      // Consume this synthetic event on the observation that enters replay. The following
      // observation is the real screen, so the product must re-plan rather than click through it.
      if (app.titleMismatchOnce) { app.titleMismatchOnce = false; return `${normal} — unexpected`; }
      return normal;
    };
    if (app.state === 'main') return { app: APP, title: title('Notes — draft'), elements: [...file, el('ax', 'textarea', 'Body', 0, 30, 400, 300), ...cover] };
    if (app.state === 'menu') return { app: APP, title: title('Notes — File menu'), elements: [...file, el('ax', 'menuitem', app.menuLabel, 10, 50, 120, 20)] };
    // The export sheet keeps the window's menu bar (File) reachable behind it.
    if (app.state === 'dialog') return { app: APP, title: title('Export'), elements: [...file, el('ax', 'textfield', 'Name', 20, 120, 200, 20),
      app.wizard ? el('ax', 'button', 'Next', 300, 190, 40, 20) : el('ax', 'button', 'Save', app.saveAt[0], app.saveAt[1], 40, 20)] };
    if (app.state === 'confirm') return { app: APP, title: title('Replace the old file?'), elements: [el('ax', 'button', 'Delete old file', 300, 190, 80, 20)] };
    return { app: APP, title: title('Notes — exported'), elements: [el('ax', 'textarea', 'Body', 0, 30, 400, 300)] };
  };
  const driver: RecipeDriver = {
    mode: 'dry-run',
    async observe() { app.observes += 1; return view(); },
    async perform(line: string, step: RecipeStep) {
      if (step.verb === 'type') { app.typed.push(step.text); return; }
      const [, x, y] = line.split(' ').map(Number);
      const hit = hitTest(view(), x!, y!);
      app.clicks.push(hit ? hit.name : '(nothing)');
      if (!hit || hit.name !== step.target.name) { app.wrongClicks += 1; return; }
      if (hit.name === 'File') app.state = 'menu';
      else if (hit.name === app.menuLabel) app.state = 'dialog';
      else if (hit.name === 'Save') app.state = app.saveBroken ? 'main' : 'exported';
      else if (hit.name === 'Next') app.state = 'confirm';
      else if (hit.name === 'Delete old file') app.state = 'exported';
    },
  };
  return { app, driver, reset: () => { app.state = 'main'; } };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: SCENE,
  title: 'Recipe replay: model once, then zero model calls · mismatch stops and re-plans · wrong-target clicks 0',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, pass: boolean, data: Record<string, unknown> = {}) => {
      ctx.recorder.event('rtcu.recipe.check', { name, pass, ...data });
      if (!pass) failures.push(name);
    };
    // The brain: the real computer-use capability, dry-run, its command lines recorded per plan.
    const { host, session, calls } = fakeBrain();
    // The synthetic vision brain plans the whole job; asked to continue from the current screen it plans what is left from
    // there (the planner contract), unless it restates the job from the top (`brainRestates`). It sees an update popup as a
    // blocker and returns no plan.
    const secret = 'ghp_abcdefghijklmnopqrstuvwxyz0123456789';
    let brainConfused = false;
    let brainRestates = false;
    const brainPlan = (goal: string): string[] => {
      const whole = wholePlan(goal);
      if (brainRestates || !goal.includes('continue from the current screen')) return whole;
      const done = notes.app.state === 'menu' ? 1 : notes.app.state === 'dialog' ? 2 : 0;
      return whole.slice(done);
    };
    const wholePlan = (goal: string): string[] => {
      if (goal.startsWith('Name the export')) return ['click 20 10', 'click 40 60', 'click 100 130', `type ${secret}`];
      if (goal.startsWith('Click outside')) return ['click 900 900'];
      if (notes.app.popup) return [];
      // The new export wizard: Next, then an irreversible «Delete old file». A confused brain swaps the order of its steps.
      if (notes.app.wizard) return brainConfused ? ['click 20 10', 'click 320 200', 'click 20 10', 'click 40 60'] : ['click 20 10', 'click 40 60', 'click 320 200', 'click 320 200'];
      const [x, y] = notes.app.saveAt;
      return ['click 20 10', 'click 40 60', `click ${x + 20} ${y + 10}`];
    };
    session.commands = async () => {
      const asked = String(calls.filter(c => c.name === 'freefall_run_task').at(-1)?.args.text ?? '{}');
      const lines = brainPlan(String(JSON.parse(asked).goal ?? ''));
      return [{ type: 'computer.commands', id: 'plan', session: 's', ts: 1,
        data: { cmds: lines.map((line, i) => ({ cmd_id: `c${i}`, line, mode: 'dry-run' })) } }];
    };
    const modelPlans = () => calls.filter(c => c.name === 'freefall_run_task').length;
    let clock = 0;
    // Synthetic latency on a scene clock: a model plan is slow, a screen step is fast. The bench compares rows, never wall time.
    const planCost = 2400;
    const stepCost = 40;
    const provider = createComputerUseProvider(host);
    check('the shipped computer-use recipe capability is loaded', typeof provider === 'function' && typeof runWithRecipe === 'function', { capability: 'computer-use-recipe' });
    const brain = plannerFromProvider(provider, { graphId: SCENE, runId: `${SCENE}-${ctx.seed}`, nodeId: SCENE });
    const planner: typeof brain = async (req) => { clock += planCost; return brain(req); };
    const dir = join(ctx.universeRoot, 'rtcu-recipes');
    // The scene's signing key is derived per universe (the host uses the secret backend · recipeSigningKey); never printed.
    const signingKey = createHash('sha256').update(`${SCENE}\u0000${ctx.universeRoot}`).digest('hex');
    const store = createRecipeStore(dir, signingKey);
    const notes = notesApp();
    const driver: RecipeDriver = { ...notes.driver, async perform(line, step) { clock += stepCost; await notes.driver.perform(line, step); } };
    const confirmed: string[] = [];
    const run = (over: Partial<RecipeDriver> = {}, goal = GOAL) =>
      runWithRecipe({ goal, target_app: APP, irreversible: ['delete'] }, { store, driver: { ...driver, ...over }, planner, now: () => clock,
        scenario: SCENE, confirm: async step => { confirmed.push(step.target.name); return true; } });
    const firstPlan = ['click 20 10', 'click 40 60', 'click 300 200'];

    // C1 · run 1: the model plans, the run pins each click to its element and stores the recipe.
    const trials: RecipeRunResult[] = [];
    const receipts = await runReactionBench([{ provider: 'FixtureApp', os: 'sim', speedTier: 'synthetic' }], 3, async (_arm, round) => {
      notes.reset();
      const before = clock;
      const plans = modelPlans();
      const result = await run();
      trials.push(result);
      const latencyMs = clock - before;
      const calls = modelPlans() - plans;

      check('each trial exports the note with the expected planner count', notes.app.state === 'exported'
        && calls === (round === 1 ? 1 : 0) && result.modelCalls === calls, { round, calls, latencyMs, state: notes.app.state, clock: 'synthetic' });
      return { stages: [{ stage: 'export', latencyMs }], completed: notes.app.state === 'exported', misjudgments: notes.app.wrongClicks };
    });
    check('reaction bench completed all three exports', receipts.every(r => r.measurement?.completed), { receipts });
    if (trials.length !== 3) return { ok: false, diff: 'Expected three recipe trials' };
    const first = trials[0]!;
    check('run 1 plans once with the model and stores a recipe', first.outcome === 'done' && first.path === 'model'
      && first.modelCalls === 1 && first.recipeSaved && first.recipe?.revision === first.modelCalls, { first });
    check('a click on a layered spot pins the accessibility element, not the pixel', first.recipe?.steps[0]?.target.layer === 'ax'
      && first.recipe.steps[0].target.name === 'File');
    check('the stored recipe carries step, target and check per step', (first.recipe?.steps ?? []).every(s => s.target.name && s.expect.title)
      && first.recipe?.done.title === 'Notes — exported');

    // U1 · runs 2 and 3: the recipe replays with zero model calls, the same clicks.
    const again = trials.slice(1);
    check('runs 2 and 3 replay the recipe with zero model calls', again.every(r => r.outcome === 'done' && r.path === 'recipe' && r.modelCalls === 0)
      && modelPlans() === 1, { again: again.map(r => ({ path: r.path, modelCalls: r.modelCalls })) });
    const perRun = (n: number) => notes.app.clicks.slice(n * firstPlan.length, (n + 1) * firstPlan.length);
    check('the replay clicks the same elements the model chose, at their centres', [1, 2].every(n => JSON.stringify(perRun(n)) === JSON.stringify(perRun(0)))
      && again.every(r => JSON.stringify(r.lines) === JSON.stringify(again[0]!.lines)), { clicks: notes.app.clicks, lines: again[0]?.lines });
    const rows = store.reactions();
    check('three bench rows: model, recipe, recipe · the recipe rows are faster', JSON.stringify(rows.map(r => r.path)) === '["model","recipe","recipe"]'
      && JSON.stringify(rows.map(r => r.attempt)) === '[1,2,3]' && rows.slice(1).every(r => r.ms < rows[0]!.ms && r.modelCalls === 0), { rows });

    // E1a · the Save button moved: same element, new place — still zero model calls, clicked at its new centre.
    notes.reset();
    notes.app.saveAt = [400, 300];
    const moved = await run();
    check('a moved button still replays with zero model calls at its new place', moved.path === 'recipe' && moved.modelCalls === 0
      && moved.lines.at(-1) === 'click 420 310' && notes.app.state === 'exported', { lines: moved.lines });

    // E1b · the menu item was renamed: the replay stops before step 2, the model re-plans only the rest, the recipe updates.
    notes.reset();
    notes.app.menuLabel = 'Export…';
    // First the brain restates the whole plan from the top although the menu is already open and File is still visible:
    // a restatement and a real tail that repeats File cannot be told apart, so nothing runs and File is not clicked again.
    brainRestates = true;
    const restatedClicks = notes.app.clicks.length;
    const restated = await run();
    check('a re-plan that starts on a done target still on screen runs nothing (File not clicked again)', restated.outcome === 'failed'
      && restated.path === 'replan' && JSON.stringify(notes.app.clicks.slice(restatedClicks)) === '["File"]', { restated, clicks: notes.app.clicks.slice(restatedClicks) });
    brainRestates = false;
    notes.reset();
    // Then the brain plans what is left from the open menu: the replay's File, then the re-planned tail.
    const clicksBefore = notes.app.clicks.length;
    const renamed = await run();
    const asked = String(calls.filter(c => c.name === 'freefall_run_task').at(-1)?.args.text ?? '');
    check('the re-plan is told the current screen, the reason and the steps left', asked.includes('«Notes — File menu»')
      && asked.includes('target missing') && asked.includes('menuitem «Export as PDF…»') && asked.includes('menuitem «Export…»'), { asked });
    check('a renamed target stops the replay and re-plans the rest (not needs-human)', renamed.outcome === 'done' && renamed.path === 'replan'
      && renamed.mismatch?.why === 'target missing' && renamed.mismatch.at === first.recipe?.steps.findIndex(s => s.target.role === 'menuitem') && renamed.modelCalls === first.modelCalls, { renamed });
    check('nothing was clicked on a guess and File was not clicked again: File, then the re-planned tail', JSON.stringify(notes.app.clicks.slice(clicksBefore)) === '["File","Export…","Save"]');
    check('the recipe keeps the held step and takes the new tail as the next revision', renamed.recipe?.revision === (first.recipe?.revision ?? 0) + 1
      && renamed.recipe?.steps[0]?.target.name === 'File' && renamed.recipe?.steps[1]?.target.name === 'Export…');
    notes.reset();
    const afterUpdate = await run();
    check('after the update the next run is zero model calls again', afterUpdate.path === 'recipe' && afterUpdate.modelCalls === 0 && notes.app.state === 'exported');

    // E1b2 · the export silently fails (the final check differs, every step held, back on the main screen): the brain plans
    // the whole job again from there — it starts on the done File, so nothing is clicked again and the run fails (not needs-human).
    notes.reset();
    notes.app.saveBroken = true;
    const finalClicks = notes.app.clicks.length;
    const finalCheck = await run();
    check('a failed final check re-plans, clicks no done step again and fails', finalCheck.path === 'replan' && finalCheck.outcome === 'failed'
      && finalCheck.mismatch?.why === 'final check differs' && finalCheck.modelCalls === first.modelCalls
      && JSON.stringify(notes.app.clicks.slice(finalClicks)) === '["File","Export…","Save"]', { finalCheck, clicks: notes.app.clicks.slice(finalClicks) });
    notes.app.saveBroken = false;

    // E1d · the export became a wizard (Save → Next → «Delete old file»): the replay stops at the missing Save. First a confused
    // brain returns the whole job with its steps swapped — it starts on the done File still on screen, so nothing runs
    // (no done step is clicked twice). Then the brain plans what is left from the sheet — the tail [Next, Delete old file]
    // runs from Next, the irreversible Delete only after the confirmation.
    notes.reset();
    notes.app.wizard = true;
    brainConfused = true;
    brainRestates = true;
    const swappedClicks = notes.app.clicks.length;
    const swapped = await run();
    check('a re-plan whose prefix is not the done steps runs nothing (no done step clicked twice)', swapped.outcome === 'failed'
      && swapped.path === 'replan' && JSON.stringify(notes.app.clicks.slice(swappedClicks)) === '["File","Export…"]', { swapped, clicks: notes.app.clicks.slice(swappedClicks) });
    brainConfused = false;
    brainRestates = false;
    notes.reset();
    const tailClicks = notes.app.clicks.length;
    const confirmsBefore = confirmed.length;
    const wizard = await run();
    check('a re-plan from the current screen runs its tail: Next, then the irreversible Delete after confirmation', wizard.outcome === 'done'
      && JSON.stringify(notes.app.clicks.slice(tailClicks)) === '["File","Export…","Next","Delete old file"]'
      && JSON.stringify(confirmed.slice(confirmsBefore)) === '["Delete old file"]' && notes.app.state === 'exported', { wizard, clicks: notes.app.clicks.slice(tailClicks) });
    notes.app.wizard = false;

    // E1c · a popup covers the File menu: stopped before the first click, no click on the popup, re-planned.
    notes.reset();
    notes.app.popup = true;
    const coverClicks = notes.app.clicks.length;
    const covered = await run();
    check('a covered target stops before any click and goes to re-plan', covered.mismatch?.why === 'target covered' && covered.mismatch.at === first.recipe?.steps.findIndex(s => s.target.name === 'File')
      && covered.path === 'replan' && notes.app.clicks.length === coverClicks && covered.outcome === 'failed', { covered });
    notes.app.popup = false;

    // E1d · an expected title mismatch stops before the next click and takes the re-plan path.
    notes.reset();
    notes.app.titleMismatchOnce = true;
    const titleClicks = notes.app.clicks.length;
    let clicksAtTitlePlan = -1;
    const titleMismatch = await run({ async observe() {
      // The first observation after the transient mismatch is the re-plan context.
      const wasMismatch = notes.app.titleMismatchOnce;
      const screen = await driver.observe();
      if (!wasMismatch && clicksAtTitlePlan < 0) clicksAtTitlePlan = notes.app.clicks.length - titleClicks;
      return screen;
    } });
    check('an expected title mismatch stops immediately and re-plans without clicking a wrong target', titleMismatch.outcome === 'done'
      && titleMismatch.path === 'replan' && titleMismatch.mismatch?.why === 'screen title differs'
      && titleMismatch.modelCalls === first.modelCalls && notes.app.wrongClicks === 0 && clicksAtTitlePlan === 0
      && JSON.stringify(notes.app.clicks.slice(titleClicks)) === '["File","Export…","Save"]',
    { expected: 'screen title differs → path replan; zero clicks before re-plan and no wrong-target click', observed: { mismatch: titleMismatch.mismatch, path: titleMismatch.path, clicksAtTitlePlan, clicks: notes.app.clicks.slice(titleClicks), wrongTargets: notes.app.wrongClicks } });
    if (titleMismatch.mismatch?.why !== 'screen title differs' || titleMismatch.path !== 'replan' || clicksAtTitlePlan !== 0 || notes.app.wrongClicks !== 0) {
      check(`expected title mismatch, replan, 0 clicks before replan, wrongTargets 0; observed ${JSON.stringify({ mismatch: titleMismatch.mismatch ?? null, path: titleMismatch.path, clicksAtTitlePlan, wrongTargets: notes.app.wrongClicks })}`, false);
    }

    // E2 · a forged recipe: the first target renamed to «Body» and the public id recomputed — the signature does not hold,
    // so it never replays (no click on «Body») and the model plans again.
    const file = join(dir, `${recipeKey(GOAL, APP)}.json`);
    const stored = JSON.parse(readFileSync(file, 'utf8'));
    const forgedBody = { key: stored.key, goal: stored.goal, target_app: stored.target_app, revision: stored.revision, done: stored.done,
      steps: [{ ...stored.steps[0], target: { ...stored.steps[0].target, role: 'textarea', name: 'Body' } }, ...stored.steps.slice(1)] };
    writeFileSync(file, JSON.stringify({ schema: 'recipe@1', kind: 'screen', ...forgedBody, id: recipeId(forgedBody), sig: stored.sig }));
    notes.reset();
    notes.app.saveAt = [280, 190];
    const forgedClicks = notes.app.clicks.length;
    const tampered = await run();
    check('a forged recipe with a recomputed id is refused: no click on its target, the model plans again', tampered.path === 'model'
      && tampered.modelCalls === first.modelCalls && tampered.outcome === 'done' && !notes.app.clicks.slice(forgedClicks).includes('Body'),
    { clicks: notes.app.clicks.slice(forgedClicks) });

    // E2b · no signing key: nothing is stored and nothing replays (fail closed) — every run plans with the model.
    const unkeyed = createRecipeStore(join(ctx.universeRoot, 'rtcu-recipes-unkeyed'), undefined);
    const keyless: RecipeRunResult[] = [];
    for (const _ of [0, 1]) {
      notes.reset();
      keyless.push(await runWithRecipe({ goal: GOAL, target_app: APP }, { store: unkeyed, driver, planner, now: () => clock, scenario: SCENE }));
    }
    check('without a signing key nothing is stored or replayed', keyless.every(r => r.path === 'model' && !r.recipeSaved && r.outcome === 'done'));

    // E3 · execution modes stay closed until the screen ledger: refused before the screen or the model is touched.
    const touched = [notes.app.observes, modelPlans()];
    const drive = await run({ mode: 'drive' });
    check('a non dry-run driver is refused untouched', drive.outcome === 'rejected' && JSON.stringify([notes.app.observes, modelPlans()]) === JSON.stringify(touched));

    // E4 · a typed secret runs once but never enters a recipe or the lines.
    notes.reset();
    const secretGoal = 'Name the export';
    const typed = await run({}, secretGoal);
    const files = readdirSync(dir).map(name => readFileSync(join(dir, name), 'utf8')).join('\n');
    check('a typed secret is never stored', typed.outcome === 'done' && !typed.recipeSaved && !files.includes(secret)
      && !JSON.stringify(typed).includes(secret) && store.load(recipeKey(secretGoal, APP)) === null);

    // E5 · a plan that clicks on nothing fails without the click (no needs-human).
    notes.reset();
    const voidClicks = notes.app.clicks.length;
    const nowhere = await run({}, 'Click outside');
    check('a click on nothing is refused before it happens', nowhere.outcome === 'failed' && notes.app.clicks.length === voidClicks);

    check('wrong-target clicks across the scene = 0', notes.app.wrongClicks === 0, { clicks: notes.app.clicks });
    return failures.length ? { ok: false, reason: failures[0], diff: failures.join('\n') } : { ok: true };
  },
}];
