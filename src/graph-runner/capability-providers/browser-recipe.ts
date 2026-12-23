import { recordRecipeStep, type Recipe, type RecipeStep } from '../../decide/recipe.js';
import { noteGraphScreen } from '../../rtcu/graph-screen-row.js';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import type { GraphCapabilityProvider } from '../capabilities.js';

// The desktop binds an approved recipe and its controllers. Graph input cannot supply actions.
export interface BrowserRecipeHost {
  recipe: Recipe;
  click(dataEl: string): Promise<'clicked' | 'missing' | 'paused'>;
  screen(target: string, reason: string, signal?: AbortSignal): Promise<'done' | 'vault' | 'blocked'>;
  selfHeal?(target: string, runId: string, step: number, signal?: AbortSignal): Promise<'done' | 'vault' | 'blocked'>;
}

const activeRecipeRuns = new Set<string>();

export function createBrowserRecipeProvider(host: BrowserRecipeHost): GraphCapabilityProvider {
  const invoke = recipeProvider(host);
  return async context => {
    const { runId } = context;
    if (activeRecipeRuns.has(runId)) {
      const evidence = { runId, lines: [], layerCounts: { api: 0, dom: 0, a11y: 0, screen: 0 }, stopReason: 'controller busy' };
      return { ok: true, outcome: 'rejected', result: { outcome: 'rejected', ...evidence }, evidence };
    }
    activeRecipeRuns.add(runId);
    try { return await invoke(context); } finally { activeRecipeRuns.delete(runId); }
  };
}

function recipeProvider(host: BrowserRecipeHost): GraphCapabilityProvider {
  return async context => {
    const { runId, signal } = context;
    const lines: string[] = [];
    const steps: RecipeStep[] = [];
    const events: Record<string, unknown>[] = [];
    const count = { api: 0, dom: 0, a11y: 0, screen: 0 };
    let healed = false;
    const finish = (outcome: 'done' | 'needs-human' | 'rejected' | 'failed', stopReason: string) => {
      const evidence = { runId, lines, steps, events, stopReason, layerCounts: { ...count }, card: `dom ${count.dom} · screen ${count.screen}` };
      return { ok: true, outcome, result: { outcome, ...evidence }, evidence };
    };
    try {
      const request = context.nodeInput ?? context.input;
      if (!request || typeof request !== 'object' || Array.isArray(request) || !('recipe' in request)
          || Object.keys(request).length !== 1 || request.recipe !== host.recipe.name || !host.recipe.steps?.length)
        return finish('rejected', 'approved recipe required');
      const plan = host.recipe.steps.map(recordRecipeStep);
      for (const step of plan) {
        signal?.throwIfAborted();
        let actual = step;
        if (step.layer === 'dom') {
          const click = await host.click(step.target['data-el']);
          if (click === 'paused') return finish('needs-human', 'browser paused');
          if (click === 'missing') {
            events.push({ runId, type: 'dom-missing', index: steps.length });
            actual = { layer: 'screen', target: step.target['data-el'] };
          }
        }
        if (actual.layer === 'screen') {
          signal?.throwIfAborted();
          const result = step.layer === 'dom' && host.selfHeal && !healed
            ? (healed = true, await host.selfHeal(actual.target, runId, steps.length + 1, signal))
            : await host.screen(actual.target, step.layer === 'dom' ? 'dom-missing' : 'recipe', signal);
          noteGraphScreen(context.stateRoot ?? effectiveInstanceRoot(), runId, { status: result === 'done' ? 'done' : 'needs-human', part: context.nodeId });
          if (result !== 'done') return finish('needs-human', result);
        }
        const from = steps.at(-1)?.layer;
        if (from && from !== actual.layer) events.push({ runId, type: 'boundary', from, to: actual.layer });
        steps.push(actual);
        count[actual.layer]++;
        lines.push(actual.layer);
      }
      return finish('done', 'recipe completed');
    } catch {
      return finish('failed', signal?.aborted ? 'cancelled' : 'recipe stopped');
    }
  };
}
