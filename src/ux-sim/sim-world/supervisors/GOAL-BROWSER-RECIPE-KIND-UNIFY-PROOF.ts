import { strict as assert } from 'node:assert';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { readRecipe } from '../../../browser-shared/recipe.js';
import { BrowserPlaybooks } from '../../../browser-world/playbook-coevolve.js';
import { parseWorldPolicy } from '../../../browser-world/policy.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { createRecipeStore, runWithRecipe, type RecipeDriver } from '../../../graph-runner/capability-providers/computer-use-recipe.js';
import { DESKTOP_BROWSER_RUNTIMES, setDesktopBrowserDeps } from '../../../tool-runtime/desktop-browser-runtimes.js';
import { simWorldScenarios as playbooks } from '../browser-world/playbook-coevolve.js';
import { simWorldScenarios as demos } from './GOAL-BROWSER-DEMO-TO-RECIPE-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-BROWSER-RECIPE-KIND-UNIFY-PROOF',
  title: 'Read and replay web, screen and credential recipes through recipe@1; reject legacy formats',
  engines: ['graph'],
  async run(ctx) {
    // Existing worlds drive real browser replay actors and the desktop CLI bridge.
    assert.equal((await playbooks[0]!.run(ctx)).ok, true);
    assert.equal((await demos[0]!.run(ctx)).ok, true);
    const policy = parseWorldPolicy();
    const dir = join(ctx.universeRoot, policy.playbooks!.dir);
    const file = join(dir, readdirSync(dir).find(name => name.endsWith('.yaml'))!);
    const entry = parse(readFileSync(file, 'utf8'));
    const recipe = readRecipe(entry.revisions[0].playbook, 'web');
    const { schema, kind, ...legacy } = recipe;
    const oldEntry = structuredClone(entry);
    oldEntry.revisions[0].playbook = legacy;
    const books = new BrowserPlaybooks(ctx.universeRoot, policy);
    let uses = 0;
    const request = { actorId: 'recipe-proof', site: String(entry.site) };
    assert.ok(books.read(request, () => uses++));
    writeFileSync(file, stringify(oldEntry));
    assert.throws(() => books.read(request, () => uses++));
    assert.equal(uses, 1); // Legacy data must never reach the replay consumer.
    writeFileSync(file, stringify(entry));

    const fixture = parse(readFileSync(join(import.meta.dir, 'fake-issuance.yaml'), 'utf8'));
    const url = fixture.steps[0].url;
    const origin = new URL(url).origin;
    const screenDir = join(ctx.universeRoot, 'screen-recipes');
    const store = createRecipeStore(screenDir, crypto.randomUUID());
    let pressed = false, clicks = 0, plans = 0;
    const driver: RecipeDriver = {
      mode: 'dry-run',
      async observe() {
        return { app: origin, title: pressed ? 'Done' : 'Start', elements: pressed ? [] : [
          { layer: 'ax', role: 'button', name: 'Continue', box: { x: 0, y: 0, w: 10, h: 10 } },
        ] };
      },
      async perform() { pressed = true; clicks++; },
    };
    const screenRequest = { goal: 'Continue', target_app: origin };
    const deps = { store, driver, scenario: ctx.scenarioId, now: () => 0,
      planner: async () => { plans++; return { ok: true as const, lines: ['click 2 3'] }; } };
    const first = await runWithRecipe(screenRequest, deps);
    assert.equal(first.outcome, 'done');
    const screenFile = join(screenDir, first.recipe!.key + '.json');
    const screen = readRecipe(JSON.parse(readFileSync(screenFile, 'utf8')), 'screen');
    pressed = false;
    assert.equal((await runWithRecipe(screenRequest, deps)).path, 'recipe');
    assert.equal(plans, 1);
    assert.equal(clicks, 2);
    const { schema: screenSchema, kind: screenKind, ...oldScreen } = screen;
    writeFileSync(screenFile, JSON.stringify(oldScreen));
    assert.equal(store.load(first.recipe!.key), null);
    writeFileSync(screenFile, JSON.stringify({ ...screen, kind: 'web' }));
    assert.equal(store.load(first.recipe!.key), null);
    writeFileSync(screenFile, JSON.stringify(screen));

    const previous = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
    const credentialDir = join(ctx.universeRoot, 'recipes', 'credentials');
    mkdirSync(credentialDir, { recursive: true });
    const credentialFile = join(credentialDir, 'issue.yaml');
    writeFileSync(credentialFile, stringify(fixture));
    const actions: string[] = [];
    try {
      setElanousConfigDir(ctx.universeRoot);
      setDesktopBrowserDeps({
        home: () => ctx.universeRoot, readDir: () => ['browser-bridge.json'],
        readText: () => JSON.stringify({ port: 4321, token: 'scene-only' }),
        fetchImpl: async (path, init) => {
          const op = new URL(path).pathname.split('/').pop()!;
          const args = JSON.parse(String(init.body));
          actions.push(op);
          const facts = op === 'state' ? { captureSupported: true, handoff: { mode: args.credentialRecipe ? 'idle' : 'returned' } }
            : op === 'open' ? { url } : op === 'handoff' ? { handoff: { mode: 'handed-off' } }
            : op === 'takeover' ? { url, handoff: { mode: 'agent' } }
            : { operation: op, secretRef: args.secretRef, site: origin };
          return Response.json({ ok: true, ...facts });
        },
      });
      readRecipe(fixture, 'credential');
      const runtime = DESKTOP_BROWSER_RUNTIMES.find(r => r.id === 'desktop_browser_credential_recipe')!;
      assert.equal((await runtime.run({ name: 'issue' }, { surface: 'mcp' }) as { ok: boolean }).ok, true);
      assert.deepEqual(actions, ['state', 'open', 'fill', 'handoff', 'state', 'takeover', 'capture']);
      actions.length = 0;
      for (const badKind of ['web·credential', 'web', 'screen']) {
        writeFileSync(credentialFile, stringify({ ...fixture, kind: badKind }));
        assert.equal((await runtime.run({ name: 'issue' }, { surface: 'mcp' }) as { code: string }).code, 'invalid-recipe');
      }
      assert.deepEqual(actions, []);
    } finally {
      setDesktopBrowserDeps(null);
      previous ? setElanousConfigDir(previous, source) : resetElanousConfigDir();
    }
    ctx.recorder.event('recipe.kinds.replayed', { kinds: ['web', 'screen', 'credential'], legacyReplays: 0 });
    // Process lifecycle edges are n/a: this change introduces no processes or descriptors.
    return { ok: true };
  },
}];
