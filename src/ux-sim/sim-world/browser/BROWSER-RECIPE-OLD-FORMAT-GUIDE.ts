// BROWSER-RECIPE-OLD-FORMAT-GUIDE — a recipe file from before recipe@1 is not run and not written over; every entrance
// (web demo, credential recipe, screen recipe) gives the same guide to record it again.
import { copyFileSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { stringify } from 'yaml';
import { OLD_RECIPE_GUIDE } from '../../../browser-shared/recipe.js';
import { browserDemo } from '../../../cli/browser-demo.js';
import { createRecipeStore, recipeKey, runWithRecipe, type RecipeRunDeps } from '../../../graph-runner/capability-providers/computer-use-recipe.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { DESKTOP_BROWSER_RUNTIMES, setDesktopBrowserDeps } from '../../../tool-runtime/desktop-browser-runtimes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BROWSER-RECIPE-OLD-FORMAT-GUIDE',
  title: 'An old-format recipe is kept as it is and every entrance says to record it again',
  async run(ctx) {
    const root = join(ctx.universeRoot, `old-${ctx.seed}`), origin = 'https://portal.example', goal = 'Send the row';
    const put = (path: string, text: string) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); return path; };
    const step = { verb: 'click', target: { layer: 'dom', role: 'button', name: 'save' }, expect: { title: 'Portal' } };
    const key = recipeKey(goal, origin);
    const files = [
      put(join(root, 'recipes', 'web', 'rows.json'), JSON.stringify([{ body: { name: 'rows', source: 'person', origin, revision: 1, steps: [] }, sig: 'old' }])),
      put(join(root, 'recipes', 'web', 'single.json'), JSON.stringify({ name: 'single', steps: [] })),
      put(join(root, 'recipes', 'credentials', 'issue.yaml'), stringify({ steps: [{ verb: 'open', url: `${origin}/login` }] })),
      put(join(root, 'screen', `${key}.json`), JSON.stringify({ id: 'rcp-old', key, goal, target_app: origin, revision: 3, steps: [step], done: { title: 'Portal' }, sig: 'old' })),
    ];
    const before = files.map(file => readFileSync(file, 'utf8'));
    let calls = 0;
    const said: [string, unknown][] = [];
    const fails = async (name: string, run: () => Promise<unknown>) => { said.push([name, await run().then(() => 'it ran', (error: Error) => error.message)]); };

    const override = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
    try {
      setElanousConfigDir(root);
      setDesktopBrowserDeps({ home: () => root, readDir: () => ['browser-bridge.json'], readText: () => JSON.stringify({ port: 4321, token: 'scene-only' }),
        fetchImpl: async () => { calls++; return Response.json({ ok: true, captureSupported: true, handoff: { mode: 'idle' }, url: `${origin}/login` }); } });
      for (const name of ['rows', 'single']) for (const action of ['repeat', 'record', 'correct', 'diff', 'share', 'import'])
        await fails(`web ${action} ${name}`, () => browserDemo(action, name, {}, { root, get signingKey() { calls++; return 'scene-key'; } }));
      const credential = await DESKTOP_BROWSER_RUNTIMES.find(r => r.id === 'desktop_browser_credential_recipe')!.run({ name: 'issue' }, { surface: 'mcp' }) as { ok: boolean; message?: string; output?: string };
      said.push(['credential', credential.ok === false && credential.output?.includes(OLD_RECIPE_GUIDE) ? credential.message : credential]);
    } finally {
      setDesktopBrowserDeps(null);
      override ? setElanousConfigDir(override, source) : resetElanousConfigDir();
    }

    const store = createRecipeStore(join(root, 'screen'), 'scene-signing-key');
    const view = { app: origin, title: 'Portal', elements: [{ layer: 'dom' as const, role: 'button', name: 'save', box: { x: 0, y: 0, w: 10, h: 10 } }] };
    const deps: RecipeRunDeps = { store, scenario: ctx.scenarioId, now: () => 0,
      driver: { mode: 'dry-run', observe: async () => view, perform: async () => { calls++; } },
      planner: async () => { calls++; return { ok: true as const, lines: ['click 2 3'] }; } };
    const screen = await runWithRecipe({ goal, target_app: origin }, deps);
    said.push(['screen', screen.outcome === 'needs-human' ? screen.reason : screen.outcome]);
    const { sig: _sig, ...unsigned } = JSON.parse(before[3]!);
    const written = store.save(unsigned);

    // Another program puts an old recipe in place while a new one is being saved: the old one stays.
    const other = recipeKey(`${goal} later`, origin), otherFile = join(root, 'screen', `${other}.json`), old = before[3]!.replaceAll(key, other);
    const late = store.save({ ...unsigned, key: other, get done() { put(otherFile, old); return { title: 'Portal' }; } });
    if (late || readFileSync(otherFile, 'utf8') !== old || readdirSync(join(root, 'screen')).some(name => !/\.(?:json|moves|attempt-\d+)$/.test(name))) return simWorldFailure('an old recipe that arrives during a save must stay', JSON.stringify({ late, files: readdirSync(join(root, 'screen')) }));

    // The new file cannot be placed: the recipe that was there goes back, or stays beside its name. An old one beside it is still seen.
    for (const fails of [1, 2]) for (const [kind, was] of [['new', JSON.stringify({ schema: 'recipe@1', kind: 'screen', note: 'mine' })], ['old', before[3]!]] as const) {
      const dir = join(root, `unplaced-${kind}-${fails}`), target = join(dir, `${key}.json`);
      let left = kind === 'old' ? fails - 1 : fails, seenOld = false;
      const store = createRecipeStore(dir, 'scene-signing-key', (from, to) => { if (left-- > 0) return false; copyFileSync(from, to); return true; });
      if (kind === 'new') put(target, was);
      const saved = store.save({ ...unsigned, get done() { if (kind === 'old') put(target, was); return { title: 'Portal' }; } });
      store.load(key, () => { seenOld = true; });
      const there = readdirSync(dir).filter(name => !name.endsWith('.moves'));
      if (saved || there.length !== 1 || readFileSync(join(dir, there[0]!), 'utf8') !== was || seenOld !== (kind === 'old')) return simWorldFailure('a recipe that was there must not be lost when a save fails', JSON.stringify({ kind, fails, saved, there, seenOld }));
    }
    // While one process looks, an old file arrives and another process moves it aside: it is under neither place that was read.
    // «stopped»: that save dies there. «waited»: it had stood still for a long time before the look began. «back»: the file is back before the look ends.
    for (const how of ['stopped', 'waited', 'back'] as const) {
      const dir = join(root, `moved-${how}`), target = join(dir, `${key}.json`), taken = `${target}.scene.was`;
      let left = 1, planned = 0;
      if (how !== 'stopped') { put(`${target}.scene.new`, '{}'); put(join(dir, `${key}.moves`), 'scene'); utimesSync(`${target}.scene.new`, 1, 1); }
      const mover = createRecipeStore(dir, 'scene-signing-key', () => { throw new Error('stopped in the middle of a save'); });
      const reader = createRecipeStore(dir, 'scene-signing-key', undefined, step => {
        if (step === 'before' && left-- > 0) {
          if (how === 'stopped') try { mover.save({ ...unsigned, get done() { put(target, before[3]!); return { title: 'Portal' }; } }); } catch { /* stopped there */ }
          else { put(target, before[3]!); renameSync(target, taken); }
        } else if (step === 'after' && left === 0 && how === 'back') { left--; copyFileSync(taken, target); put(join(dir, `${key}.moves`), 'scene.end'); rmSync(taken); }
      });
      const moved = await runWithRecipe({ goal, target_app: origin }, { ...deps, store: reader, planner: async () => { planned++; return { ok: true as const, lines: ['click 2 3'] }; }, driver: { ...deps.driver, perform: async () => { planned++; } } });
      if (moved.outcome !== 'needs-human' || planned) return simWorldFailure('an old recipe moved aside during a look must still be seen', JSON.stringify({ how, outcome: moved.outcome, planned, files: readdirSync(dir) }));
    }
    // A file left beside a new recipe by a save that died locks nobody out.
    const leftDir = join(root, 'left-behind'), leftStore = createRecipeStore(leftDir, 'scene-signing-key');
    const savedOnce = (await runWithRecipe({ goal, target_app: origin }, { ...deps, store: leftStore, planner: async () => ({ ok: true as const, lines: ['click 2 3'] }), driver: { ...deps.driver, perform: async () => {} } })).recipeSaved;
    put(join(leftDir, `${key}.json.scene.new`), '{}');
    let asked = false;
    if (!savedOnce || !leftStore.load(key, () => { asked = true; }) || asked) return simWorldFailure('a leftover of a dead save must not hide a good recipe', JSON.stringify({ savedOnce, asked }));
    // The old file lands between two looks: one read decides, so nothing is planned.
    let looks = 0;
    const once = await runWithRecipe({ goal, target_app: origin }, { ...deps, store: { ...store, load: (k, onOld) => { looks++; return store.load(k, onOld); } } });
    if (looks !== 1 || once.outcome !== 'needs-human') return simWorldFailure('format and value must come from one read', JSON.stringify({ looks, outcome: once.outcome }));

    const wrong = said.filter(([, text]) => text !== OLD_RECIPE_GUIDE);
    const kept = files.every((file, i) => readFileSync(file, 'utf8') === before[i]);
    ctx.recorder.event('recipe.old-format', { asked: said.length, wrong: wrong.map(([name]) => name), calls, kept });
    if (wrong.length || calls || !kept || written) return simWorldFailure(`old recipes: wrong guide at ${wrong.map(([name]) => name).join(', ') || 'none'}, ${calls} calls, files kept ${kept}, written ${written}`, JSON.stringify(wrong));
    // A person who moves the old file away can record again.
    const fresh = await runWithRecipe({ goal: `${goal} again`, target_app: origin }, deps);
    return fresh.outcome === 'done' && fresh.recipeSaved ? { ok: true } : simWorldFailure('a new recipe must still be recorded', JSON.stringify(fresh));
  },
}];
