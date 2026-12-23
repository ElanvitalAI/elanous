import { browserDemo, type DemoDeps } from '../../cli/browser-demo.js';
import { noteGraphScreen } from '../../rtcu/graph-screen-row.js';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { runWithRecipe, type RecipeRunDeps } from './computer-use-recipe.js';
import type { GraphCapabilityProvider } from '../capabilities.js';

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
    const finish = (outcome: 'done' | 'failed' | 'rejected' | 'needs-human', reason: string) => {
      const evidence = { runId: context.runId, lines: [...completed], completed, stopAt: completed.length, reason };
      return { ok: true, outcome, result: { outcome, ...evidence }, evidence };
    };
    if (busy) return finish('rejected', 'Recipe controller busy');
    busy = true;
    try {
      const request = context.nodeInput ?? context.input;
      const sequence = structuredClone(host.sequence);
      if (!request || typeof request !== 'object' || Array.isArray(request)
        || Object.keys(request).length !== 1 || !('recipe' in request) || request.recipe !== sequence.name
        || sequence.schema !== 'recipe@1' || !Array.isArray(sequence.steps) || !sequence.steps.length
        || !sequence.steps.every(s => s.kind === 'web' ? /^[A-Za-z][\w-]*$/.test(s.name)
          : s.kind === 'screen' && /^recipe-[0-9a-f]+$/.test(s.key)))
        return finish('rejected', 'Approved recipe@1 required');
      for (const step of sequence.steps) {
        context.signal?.throwIfAborted();
        if (step.kind === 'web') {
          await browserDemo('repeat', step.name, { instance: host.browser?.instance }, host.browser?.deps);
        } else {
          const recipe = host.screen.store.load(step.key);
          if (!recipe) return finish('rejected', 'Signed screen recipe unavailable');
          const result = await runWithRecipe(recipe, {
            ...host.screen,
            ...(host.screen.windows && { windows: { ...host.screen.windows,
              signal: context.signal ? AbortSignal.any([context.signal, host.screen.windows.signal]) : host.screen.windows.signal,
            } }),
            // A composition replays only. A mismatch must not silently create a new tail.
            planner: async () => ({ ok: false, reason: 'Review the screen recipe before retrying' }),
            store: { ...host.screen.store, load: key => key === recipe.key ? recipe : null, save: () => false },
          });
          noteGraphScreen(context.stateRoot ?? effectiveInstanceRoot(), context.runId, { status: result.outcome, part: context.nodeId });
          if (result.outcome !== 'done') return finish(result.outcome, result.reason);
        }
        completed.push(step.kind);
      }
      return finish('done', 'Recipe completed');
    } catch {
      return finish('failed', context.signal?.aborted ? 'Recipe cancelled' : 'Recipe stopped; review the active surface before retrying');
    } finally { busy = false; }
  };
}
