import { browserDemo, type DemoDeps } from '../../cli/browser-demo.js';
import { noteGraphScreen } from '../../rtcu/graph-screen-row.js';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { runWithRecipe, type Recipe, type RecipeRunDeps } from './computer-use-recipe.js';
import type { GraphCapabilityProvider } from '../capabilities.js';
import { checkShortcut, createMacRecipeReplay, createShortcutCheck, proposeMacRecipeApi, type MacRecipeReplayConfig } from './computer-use-recipe-mac.js';
import { pickRoad, type RoadDecision } from './pick-road.js';
import { createNativeComputerUseHost } from './computer-use-host-native.js';
import { attachComputerUseSupervisor } from './computer-use-supervisor.js';
import { screenLedgerPolicy } from '../../rtcu/screen-ledger-policy.js';

/** An approved composition references existing signed recipes; it never supplies unsigned actions. */
export interface UnifiedRecipeHost {
  sequence: {
    schema: 'recipe@1'; name: string;
    steps: readonly ({ kind: 'web'; name: string } | { kind: 'screen'; key: string })[];
  };
  browser?: { instance?: string; deps?: DemoDeps };
  screen: RecipeRunDeps;
  /** Product-supplied Mac Shortcuts wiring (mapping, observation, approval, host). */
  mac?: MacRecipeReplayConfig;
}

/** Replay signed screen steps only through the same native supervisor and screen ledger as API input. */
async function replayMacScreen(recipe: Recipe, deps: RecipeRunDeps, signal: AbortSignal, graphId: string) {
  const mac = deps.mac!;
  if (!mac.allowedApps.includes(recipe.target_app)
      || screenLedgerPolicy.blockedApps.some(name => name.toLowerCase() === recipe.target_app.trim().toLowerCase()))
    throw new Error('Screen target is not approved');
  const supervisor = attachComputerUseSupervisor({ runId: mac.runId, graphId, nodeId: recipe.id,
    targetApp: recipe.target_app, goal: recipe.goal, irreversible: [] }, mac.host.supervisor);
  const run = AbortSignal.any([signal, mac.signal, supervisor.deadline]);
  let pending: { cmdId: string; line: string; step: Recipe['steps'][number] } | undefined;
  const native = createNativeComputerUseHost({ ...mac.host, backend: {
    platform: 'darwin', async apply(command, inputSignal) {
      if (!pending || command.cmdId !== pending.cmdId || command.targetApp !== recipe.target_app || inputSignal.aborted)
        return { applied: false, started: false };
      const before = await deps.driver.observe();
      if (inputSignal.aborted || before.app !== recipe.target_app || before.title !== pending.step.expect.title)
        return { applied: false, started: false };
      await deps.driver.perform(command.line, pending.step);
      return { applied: true, started: true };
    },
  } });
  let outcome: 'failed' | 'done' = 'failed';
  let session: Awaited<ReturnType<typeof native.bind>> | undefined;
  try {
    if (supervisor.preflight() || run.aborted) throw new Error('Screen supervisor refused');
    session = await native.bind({ goal: recipe.goal, target_app: recipe.target_app, data: { mode: 'drive' } }, run, 'drive');
    let number = 0;
    const result = await runWithRecipe(recipe, { ...deps, mac: undefined, supervised: { runId: mac.runId },
      driver: { mode: deps.driver.mode, observe: () => deps.driver.observe(), async perform(line, step) {
        const command = { cmd_id: `${mac.runId}-screen-${++number}`, line };
        if (supervisor.command(command, { mode: 'drive', signal: run }) || run.aborted) throw new Error('Screen supervisor refused');
        pending = { cmdId: command.cmd_id, line, step };
        try {
          const reply = await session!.execute(command, run) as { status?: string };
          if (reply.status !== 'applied') throw new Error('Screen input was not confirmed');
        } finally { pending = undefined; }
      } },
    });
    if (result.outcome === 'done') outcome = 'done';
    return result;
  } finally {
    try { await session?.close(); } finally { supervisor.close(outcome); }
  }
}

export function createUnifiedRecipeProvider(host: UnifiedRecipeHost): GraphCapabilityProvider {
  let busy = false;
  return async context => {
    const completed: string[] = [];
    let road: RoadDecision | undefined;
    let mode: string | undefined;
    const decisions: NonNullable<import('./computer-use-recipe.js').RecipeRunResult['layerDecisions']>[number][] = [];
    const warnings: string[] = [];
    const finish = (outcome: 'done' | 'failed' | 'rejected' | 'needs-human', reason: string) => {
      const evidence = { runId: context.runId, lines: [...completed], completed, stopAt: completed.length, reason, ...(road && { road }), recipeResult: { ...(mode && { mode }), layerDecisions: decisions, screenWarning: warnings.join(' ') || undefined } };
      return { ok: true, outcome, result: { outcome, ...evidence }, evidence };
    };
    if (busy) return finish('rejected', 'Recipe controller busy');
    busy = true;
    try {
      const request = context.nodeInput ?? context.input;
      const sequence = structuredClone(host.sequence);
      if (!request || typeof request !== 'object' || Array.isArray(request)
        || Object.keys(request).some(key => key !== 'recipe' && key !== 'type')
        || ('type' in request && request.type !== 'computer-use') || !('recipe' in request) || request.recipe !== sequence.name
        || sequence.schema !== 'recipe@1' || !Array.isArray(sequence.steps) || !sequence.steps.length
        || !sequence.steps.every(s => s.kind === 'web' ? /^[A-Za-z][\w-]*$/.test(s.name)
          : s.kind === 'screen' && /^recipe-[0-9a-f]+$/.test(s.key)))
        return finish('rejected', 'Approved recipe@1 required');
      for (const step of sequence.steps) {
        context.signal?.throwIfAborted();
        if (step.kind === 'web') {
          await browserDemo('repeat', step.name, { instance: host.browser?.instance }, host.browser?.deps);
          context.signal?.throwIfAborted();
        } else {
          const recipe = host.screen.store.load(step.key);
          if (!recipe) return finish('rejected', 'Signed screen recipe unavailable');
          const macDeps = host.screen.mac ?? (host.mac ? createMacRecipeReplay({
            ...host.mac,
            runId: host.mac.runId || context.runId,
            signal: context.signal ? AbortSignal.any([context.signal, host.mac.signal]) : host.mac.signal,
          }) : undefined);
          // The existing API lane is enabled only by an already configured drive
          // controller. Observe the exact signed mapping without issuing input.
          if ('type' in request && request.type === 'computer-use' && sequence.steps.length === 1
              && host.screen.driver.mode === 'drive' && macDeps) {
            const mac = macDeps;
            const card = proposeMacRecipeApi(recipe, mac.runId, mac.runtime);
            let answered = false;
            let screenMatches = false;
            if (card && card.shortcut) {
              try {
                const before = await mac.runtime.observe();
                const check = mac.runtime.check ?? (mac.runtime.listBoundary
                  ? createShortcutCheck(mac.runtime.listBoundary) : checkShortcut);
                const signal = context.signal ? AbortSignal.any([context.signal, mac.signal]) : mac.signal;
                screenMatches = before.app === card.app && before.title === card.before
                  && before.elements.filter(e => e.layer === 'ax' && e.role === 'button' && e.name === card.button).length === 1;
                answered = screenMatches && await check(card.shortcut, signal) === true && !signal.aborted;
              } catch { /* An unknown check never proves availability. */ }
            }
            road = pickRoad({ signedApiForStep: !!card }, { apiCheck: answered ? 'answered' : 'unknown', browser: 'unknown',
              screen: !context.signal?.aborted && !mac.signal.aborted && (!card || screenMatches) ? 'available' : 'unknown' });
            if (!road.road) {
              noteGraphScreen(context.stateRoot ?? effectiveInstanceRoot(), context.runId, {
                status: 'needs-human', part: context.nodeId, roadReason: road.passedOver[0]?.reason,
              });
              return finish('needs-human', 'No confirmed road is available. No screen picture is available.');
            }
          }
          const deps: RecipeRunDeps = {
            ...host.screen,
            ...(host.screen.windows && { windows: { ...host.screen.windows,
              signal: context.signal ? AbortSignal.any([context.signal, host.screen.windows.signal]) : host.screen.windows.signal,
            } }),
            ...(macDeps && { mac: { ...macDeps,
              signal: context.signal ? AbortSignal.any([context.signal, macDeps.signal]) : macDeps.signal,
            } }),
            // A composition replays only. A mismatch must not silently create a new tail.
            planner: async () => ({ ok: false, reason: 'Review the screen recipe before retrying' }),
            store: { ...host.screen.store, load: key => key === recipe.key ? recipe : null, save: () => false },
          };
          const result = road?.road === 'screen'
            ? await replayMacScreen(recipe, deps, context.signal ?? deps.mac!.signal, context.graphId)
            : await runWithRecipe(recipe, deps);
          mode = result.mode ?? deps.driver.mode;
          // Carry display decisions only, not the signed recipe or captured surface.
          decisions.push(...(result.layerDecisions ?? []).map(({ step, phase, selected, reason }) => ({ step, phase, selected, reason, candidates: [] })));
          if (result.screenWarning) warnings.push(result.screenWarning);
          if (result.comparisonWarning) warnings.push(result.comparisonWarning);
          noteGraphScreen(context.stateRoot ?? effectiveInstanceRoot(), context.runId, { status: result.outcome, part: context.nodeId,
            ...(road?.road && { road: road.road, roadReason: road.road === 'screen' ? road.passedOver[0]?.reason : road.reason }) });
          // Once the gated API has been attempted, its failure may be partial.
          if (result.outcome !== 'done') return finish(road?.road === 'api' && result.outcome === 'failed' ? 'needs-human' : result.outcome, result.reason);
        }
        completed.push(step.kind);
      }
      return finish('done', 'Recipe completed');
    } catch {
      return finish('failed', context.signal?.aborted ? 'Recipe cancelled' : 'Recipe stopped; review the active surface before retrying');
    } finally { busy = false; }
  };
}
