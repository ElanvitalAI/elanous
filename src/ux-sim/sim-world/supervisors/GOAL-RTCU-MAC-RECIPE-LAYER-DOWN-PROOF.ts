import { join } from 'node:path';
import { createRecipeStore, runWithRecipe, type RecipeRunDeps, type ScreenView } from '../../../graph-runner/capability-providers/computer-use-recipe.js';
import { supervisedBrain } from '../elan/rtcu-elan-supervisor.js';
import { screenLedger } from '../desktop/rtcu-native-execute-through-gate.js';
import { rehearseRecipe } from '../../../rtcu/recipe-rehearsal.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'GOAL-RTCU-MAC-RECIPE-LAYER-DOWN-PROOF';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'One approved Mac screen step runs through Shortcuts and verifies its effect',
  async run(ctx) {
    const store = createRecipeStore(join(ctx.universeRoot, 'recipes'), 'scene-key');
    const ledger = screenLedger(join(ctx.universeRoot, 'screen.jsonl'));
    const { host, session } = supervisedBrain(ctx.universeRoot);
    const app = session.targetApp;
    let title = 'Home', approved = false, calls = 0, screenCalls = 0, ignored = false, throws = false;
    const abort = new AbortController();
    const observe = async (): Promise<ScreenView> => ({ app, title, elements: [
      { layer: 'ax', role: 'button', name: 'Settings', box: { x: 0, y: 0, w: 10, h: 10 } },
    ] });
    const mac: NonNullable<RecipeRunDeps['mac']> = {
      runId: `${id}-${ctx.seed}`, allowedApps: [app], signal: abort.signal,
      approve: async card => approved && card.shortcut === 'Open fixture settings',
      host: { ...host, brain: host.bind, ledger: ledger.writer },
      runtime: { shortcut: { name: 'Open fixture settings', app, button: 'Settings', before: 'Home', after: 'Settings page' },
        observe, async execute(name, signal) {
          if (name !== 'Open fixture settings' || signal.aborted) throw Error('Invalid shortcut call');
          calls++;
          if (throws) throw Error('Shortcut stopped after starting');
          if (!ignored) title = 'Settings page';
        },
      },
    };
    const run = (mode = 'drive') => runWithRecipe({ goal: 'Open settings', target_app: app }, {
      store, mac, scenario: id, now: () => 0,
      planner: async () => ({ ok: true, lines: ['click 5 5'] }),
      driver: { mode, observe, async perform() { screenCalls++; title = 'Settings page'; } },
    });
    const fail = (why: string, value: unknown) => simWorldFailure(JSON.stringify(value), why);
    const first = await run('dry-run');
    if (first.promotion?.method !== 'shortcuts.run' || !first.recipeSaved) return fail('Mac promotion missing', first);
    const original = JSON.stringify(first.recipe);
    const mapping = mac.runtime.shortcut;
    const unmapped = await runWithRecipe({ goal: 'Open settings', target_app: app }, {
      store, mac: { ...mac, runtime: { ...mac.runtime, shortcut: { ...mapping, before: 'Other' } } },
      scenario: id, now: () => 0, planner: async () => ({ ok: false, reason: 'No model' }),
      driver: { mode: 'drive', observe, async perform() { screenCalls++; } },
    });
    if (unmapped.outcome !== 'rejected' || calls) return fail('Unmapped recipe promoted', unmapped);
    title = 'Home';
    const denied = await run();
    if (denied.outcome !== 'needs-human' || calls || ledger.rows.length) return fail('Approval bypass', denied);
    // Review 49714 core: a refused attempt still records the API method it selected.
    const attempted = () => store.reactions().at(-1)?.method === 'shortcuts.run';
    if (!attempted()) return fail('Refused Shortcuts attempt not recorded', store.reactions().at(-1));
    approved = true;
    const replay = await run();
    if (replay.outcome !== 'done' || replay.modelCalls || calls !== 1 || screenCalls !== 1
      || ledger.rows.map(r => r.phase).join() !== 'begin,applied' || store.reactions().at(-1)?.method !== 'shortcuts.run')
      return fail('Shortcuts replay not verified', { replay, calls, rows: ledger.rows });
    title = 'Unexpected window';
    const stale = await run();
    if (stale.outcome !== 'failed' || calls !== 1 || !attempted()) return fail('Stale precondition executed', stale);
    title = 'Home';
    ignored = true;
    const ignoredRun = await run();
    if (ignoredRun.outcome !== 'failed' || ledger.rows.at(-1)?.phase !== 'unknown' || !attempted()) return fail('Ignored shortcut claimed success', ignoredRun);
    throws = true;
    const failed = await run();
    if (failed.outcome !== 'failed' || ledger.rows.at(-1)?.phase !== 'unknown' || !attempted()) return fail('Partial failure retried', failed);
    // Review 49714 core: the native rehearsal entry (scripts/ux/rtcu-scene-5-rehearsal.ts) takes Mac deps too.
    throws = false; ignored = false;
    const rehearsal = await rehearseRecipe({ request: { goal: 'Open settings', target_app: app },
      deps: { store, mac, scenario: id, now: () => 0, planner: async () => ({ ok: false, reason: 'No model' }),
        driver: { mode: 'drive', observe, async perform() { screenCalls++; } } },
      root: join(ctx.universeRoot, 'rehearsal'), head: 'a'.repeat(40), universe: 'test',
      async prepare() { title = 'Home'; } });
    if (rehearsal.status !== 'pass' || rehearsal.attempts.some(a => a.reaction?.method !== 'shortcuts.run' || a.reaction?.runId !== a.runId))
      return fail('Mac rehearsal did not pass through Shortcuts', rehearsal);
    if (screenCalls !== 1) return fail('Rehearsal fell back to screen steps', { screenCalls });
    title = 'Home';
    const beforeAbort = calls;
    abort.abort();
    const cancelled = await run();
    if (cancelled.outcome === 'done' || calls !== beforeAbort || screenCalls !== 1 || !attempted()
      || JSON.stringify(store.load(first.recipe!.key)) !== original) return fail('Cancellation or recipe retention failed', cancelled);
    ctx.recorder.event('recipe.mac-api', { synthetic: true, method: first.promotion.method, calls,
      phases: ledger.rows.map(r => r.phase), repair: store.reactions().at(-1)?.repair,
      hardwareReceipt: false });
    return { ok: true };
  },
}];
