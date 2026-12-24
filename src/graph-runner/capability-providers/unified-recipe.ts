import { browserDemo, type DemoDeps } from '../../cli/browser-demo.js';
import { noteGraphScreen } from '../../rtcu/graph-screen-row.js';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { runWithRecipe, type RecipeRunDeps } from './computer-use-recipe.js';
import type { GraphCapabilityProvider } from '../capabilities.js';
import { checkShortcut, createShortcutCheck, proposeMacRecipeApi } from './computer-use-recipe-mac.js';
import { pickRoad, type RoadDecision } from './pick-road.js';

/** An approved composition references existing signed recipes; it never supplies unsigned actions. */
export interface UnifiedRecipeHost {
  sequence: {
    schema: 'recipe@1'; name: string;
    steps: readonly ({ kind: 'web'; name: string } | { kind: 'screen'; key: string })[];
  };
  browser?: { instance?: string; deps?: DemoDeps };
  screen: RecipeRunDeps;
}

export function createUnifiedRecipeProvider(host: UnifiedRecipeHost): GraphCapabilityProvider {
  let busy = false;
  return async context => {
    const completed: string[] = [];
    let road: RoadDecision | undefined;
    const finish = (outcome: 'done' | 'failed' | 'rejected' | 'needs-human', reason: string) => {
      const evidence = { runId: context.runId, lines: [...completed], completed, stopAt: completed.length, reason, ...(road && { road }) };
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
          // The existing API lane is enabled only by an already configured drive
          // controller. Observe the exact signed mapping without issuing input.
          if ('type' in request && request.type === 'computer-use' && sequence.steps.length === 1
              && host.screen.driver.mode === 'drive' && host.screen.mac) {
            const mac = host.screen.mac;
            const card = proposeMacRecipeApi(recipe, mac.runId, mac.runtime);
            let answered = false;
            if (card && card.shortcut) {
              try {
                const before = await mac.runtime.observe();
                const check = mac.runtime.check ?? (mac.runtime.listBoundary
                  ? createShortcutCheck(mac.runtime.listBoundary) : checkShortcut);
                const signal = context.signal ? AbortSignal.any([context.signal, mac.signal]) : mac.signal;
                answered = before.app === card.app && before.title === card.before
                  && before.elements.filter(e => e.layer === 'ax' && e.role === 'button' && e.name === card.button).length === 1
                  && await check(card.shortcut, signal) === true && !signal.aborted;
              } catch { /* An unknown check never proves availability. */ }
            }
            road = pickRoad({ signedApiForStep: !!card }, { apiCheck: answered ? 'answered' : 'unknown', browser: 'unknown', screen: 'unknown' });
            if (road.road !== 'api') return finish('needs-human', 'No confirmed road is available. No screen picture is available.');
          }
          const result = await runWithRecipe(recipe, {
            ...host.screen,
            ...(host.screen.windows && { windows: { ...host.screen.windows,
              signal: context.signal ? AbortSignal.any([context.signal, host.screen.windows.signal]) : host.screen.windows.signal,
            } }),
            ...(host.screen.mac && { mac: { ...host.screen.mac,
              signal: context.signal ? AbortSignal.any([context.signal, host.screen.mac.signal]) : host.screen.mac.signal,
            } }),
            // A composition replays only. A mismatch must not silently create a new tail.
            planner: async () => ({ ok: false, reason: 'Review the screen recipe before retrying' }),
            store: { ...host.screen.store, load: key => key === recipe.key ? recipe : null, save: () => false },
          });
          noteGraphScreen(context.stateRoot ?? effectiveInstanceRoot(), context.runId, { status: result.outcome, part: context.nodeId,
            ...(road?.road && { road: road.road, roadReason: road.reason }) });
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
