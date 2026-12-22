import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { createRecipeStore, runWithRecipe, type RecipeRunDeps } from '../../../graph-runner/capability-providers/computer-use-recipe.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { supervisedBrain } from '../elan/rtcu-elan-supervisor.js';
import { screenLedger } from './rtcu-native-execute-through-gate.js';
import { permissions, winHelper } from './GOAL-RTCU-WIN-PRODUCT-CALLER-WIRE-PROOF.js';

const id = 'COEVO-WIN-RECIPE-LAYER-DOWN';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'Approve a signed Windows API replay and verify its effect through UIA',
  async run(ctx) {
    const root = ctx.universeRoot;
    const runId = [id, ctx.engine, ctx.seed].join('-');
    const store = createRecipeStore(join(root, 'recipes'), 'scene-key');
    const ledger = screenLedger(join(root, 'screen.jsonl'));
    const { host, session } = supervisedBrain(root);
    const app = session.targetApp;
    const request = { goal: 'Open settings', target_app: app };
    const signer = 'A'.repeat(40);
    let title = 'Home', pin = signer, ignored = false, loads = 0, clock = 0, approved = '';
    const windows: NonNullable<RecipeRunDeps['windows']> = {
      runId, allowedApps: [app], signal: new AbortController().signal,
      async approve(card) { return card.recipeId === approved; },
      host: { ...host, brain: host.bind, ledger: ledger.writer, windows: {
        spawnWin: () => winHelper({ secure: false, elevated: false }), winPermissions: permissions,
        executionParts: () => ({ ledger: { canWrite: () => true }, supervisor: host.supervisor, inputEngine: session }),
      } },
      runtime: { signer, modulePath: 'C:\\Runtime\\UIAutomationClient.dll', probe: {
        env: { ProgramFiles: 'C:\\Programs' },
        run(_file, args, env) {
          const script = args.at(-1)!;
          if (script.includes('$PSVersionTable')) return { code: 0, stdout: '7.5.0' };
          if (!script.includes('Add-Type')) return { code: 0, stdout: pin };
          loads++;
          if (!script.includes('InvokePattern]::Pattern).Invoke()') || !script.includes('$window.Current.Name |')
            || JSON.parse(env!.ELN_UIA_TARGET!).button !== 'Settings') throw Error('Unexpected API');
          clock += 4;
          if (!ignored) title = 'Settings page';
          return { code: 0, stdout: JSON.stringify(title) };
        },
      } },
    };
    const run = (mode = 'drive', bench = store) => runWithRecipe(request, { store: bench, scenario: id, windows, now: () => clock,
      planner: async () => ({ ok: true, lines: ['click 5 5'] }),
      driver: { mode, async observe() { return { app, title, elements: [
        { layer: 'ax', role: 'button', name: 'Settings', box: { x: 0, y: 0, w: 10, h: 10 } }] }; },
        async perform() { clock += 35; title = 'Settings page'; } },
    });
    const first = await run('dry-run');
    const card = first.promotion;
    if (!card || card.title !== 'Promote to API' || card.runId !== runId || first.recipe?.steps[0]?.verb !== 'click')
      return simWorldFailure(JSON.stringify(first), 'Missing promotion on the signed screen recipe');
    ctx.recorder.event('recipe.card', card);
    const edges = createRecipeStore(join(root, 'edges'), 'scene-key');
    edges.save(first.recipe);
    edges.appendReaction(store.reactions()[0]!);
    const denied = await run('drive', edges);
    if (denied.outcome !== 'needs-human' || ledger.rows.length || loads) return simWorldFailure('Early execution', 'Approval required');
    approved = card.recipeId;
    title = 'Home';
    const second = await run();
    const rows = store.reactions();
    ctx.recorder.event('recipe.bench', { runId, rows });
    if (second.outcome !== 'done' || second.modelCalls || rows[1]?.method !== card.method || second.promotion || Number(loads) !== 1
      || !isDeepStrictEqual(rows.map(r => [r.runId, r.attempt, r.ms, r.outcome]), [[runId, 1, 35, 'done'], [runId, 2, 4, 'done']])
      || ledger.rows[1]?.phase !== 'applied' || ledger.rows[1].cmdId !== runId + '-2')
      return simWorldFailure(JSON.stringify({ second, rows, ledger: ledger.rows }), 'Approved replay did not reach UIA');
    title = 'Home';
    pin = 'B'.repeat(40);
    const mismatch = await run('drive', edges);
    const beforeIgnored = Number(loads);
    pin = signer;
    ignored = true;
    const uipi = await run('drive', edges);
    ctx.recorder.event('recipe.screen', { runId, rows: ledger.rows });
    if (mismatch.outcome !== 'failed' || beforeIgnored !== 1
      || Number(loads) !== 2 || uipi.outcome !== 'failed' || edges.reactions().at(-1)?.outcome !== 'failed'
      || !isDeepStrictEqual(ledger.rows.map(r => r.phase), ['begin', 'applied', 'begin', 'failed', 'begin', 'unknown']))
      return simWorldFailure(JSON.stringify(ledger.rows), 'Approval, fingerprint or ignored input did not fail closed');
    ctx.recorder.event('recipe.receipts', { first, denied, second, mismatch, uipi, rejectedRows: edges.reactions() });
    return { ok: true };
  },
}];
