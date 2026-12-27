import { recordRecipeStep, type Recipe, type RecipeStep } from '../../decide/recipe.js';
import { noteGraphScreen } from '../../rtcu/graph-screen-row.js';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import type { GraphCapabilityProvider } from '../capabilities.js';
import { pickRoad, type RoadDecision } from './pick-road.js';
import { resolveBrowserWall } from './browser-human-stop.js';

// The desktop binds an approved recipe and its controllers. Graph input cannot supply actions.
export interface BrowserRecipeHost {
  recipe: Recipe;
  readonly mode?: 'dry-run' | 'background' | 'drive' | 'guide';
  /** Persist a change of controller before acting on the next surface. */
  boundary?(from: 'dom' | 'screen', to: 'dom' | 'screen'): void;
  click(dataEl: string): Promise<'clicked' | 'missing' | 'paused'>;
  screen(target: string, reason: string, signal?: AbortSignal): Promise<'done' | 'vault' | 'blocked'>;
  selfHeal?(target: string, runId: string, step: number, signal?: AbortSignal): Promise<'done' | 'vault' | 'blocked'>;
  /** A previously captured, non-secret picture reference, if one is available. */
  pictureRef?(): Promise<string | undefined>;
}

const activeRecipeRuns = new Set<string>();

export function createBrowserRecipeProvider(host: BrowserRecipeHost): GraphCapabilityProvider {
  const invoke = recipeProvider(host);
  return async context => {
    const { runId } = context;
    const mode = host.mode ?? 'drive';
    if (activeRecipeRuns.has(runId)) {
      const evidence = { runId, mode, lines: [], layerCounts: { api: 0, dom: 0, a11y: 0, screen: 0 }, stopReason: 'controller busy' };
      return { ok: true, outcome: 'rejected', result: { outcome: 'rejected', ...evidence }, evidence };
    }
    activeRecipeRuns.add(runId);
    try { return await invoke(context); } finally { activeRecipeRuns.delete(runId); }
  };
}

function recipeProvider(host: BrowserRecipeHost): GraphCapabilityProvider {
  const mode = host.mode ?? 'drive';
  return async context => {
    const { runId, signal } = context;
    const lines: string[] = [];
    const steps: RecipeStep[] = [];
    const events: Record<string, unknown>[] = [];
    const count = { api: 0, dom: 0, a11y: 0, screen: 0 };
    let healed = false;
    let browserObserved = false;
    let screenAttempted = false;
    let screenCompleted = false;
    let handoff: Record<string, unknown> | undefined;
    const finish = (outcome: 'done' | 'needs-human' | 'rejected' | 'failed', stopReason: string) => {
      // A completed DOM click proves a page was open; never claim this for a mixed-surface run.
      const road: RoadDecision | undefined = browserObserved && !screenAttempted
        ? pickRoad({ signedApiForStep: 'unknown' }, { apiCheck: 'unknown', browser: 'open', screen: 'unknown' })
        : screenCompleted && !browserObserved
          ? pickRoad({ signedApiForStep: 'unknown' }, { apiCheck: 'unknown', browser: 'unknown', screen: 'available' }) : undefined;
      const evidence = { runId, mode, lines, steps, events, stopReason, layerCounts: { ...count }, card: `dom ${count.dom} · screen ${count.screen}`,
        ...(road && { road }), ...(handoff && { handoff }) };
      if (road?.road) noteGraphScreen(context.stateRoot ?? effectiveInstanceRoot(), runId,
        { status: outcome, part: context.nodeId, road: road.road, roadReason: road.reason });
      return { ok: true, outcome, result: { outcome, ...evidence }, evidence };
    };
    try {
      const request = context.nodeInput ?? context.input;
      if (!request || typeof request !== 'object' || Array.isArray(request) || !('recipe' in request)
          || Object.keys(request).some(key => key !== 'recipe' && key !== 'type')
          || ('type' in request && request.type !== 'computer-use')
          || request.recipe !== host.recipe.name || !host.recipe.steps?.length)
        return finish('rejected', 'approved recipe required');
      const plan = host.recipe.steps.map(recordRecipeStep);
      for (const step of plan) {
        signal?.throwIfAborted();
        // A graph screen card cannot cross surfaces after any completed input.
        // Even an explicit next recipe step might repeat or depend on a partial change.
        if ('type' in request && request.type === 'computer-use' && steps.length > 0
            && ((step.layer === 'dom' && steps.at(-1)?.layer === 'screen')
              || (step.layer === 'screen' && steps.at(-1)?.layer !== 'screen')))
          return finish('needs-human', 'The card changed surfaces after a completed step; review the screen before continuing.');
        let actual = step;
        const previousLayer = steps.at(-1)?.layer;
        if (previousLayer && previousLayer !== step.layer) host.boundary?.(previousLayer, step.layer);
        if (step.layer === 'dom') {
          const click = await host.click(step.target['data-el']);
          if (click === 'clicked') browserObserved = true;
          if (click === 'paused') return finish('needs-human', 'browser paused');
          if (click === 'missing') {
            events.push({ runId, type: 'dom-missing', index: steps.length });
            // A previous step may already have changed the page. Never continue the
            // same card on a different surface after an ambiguous partial run.
            if ('type' in request && request.type === 'computer-use' && steps.length > 0)
              return finish('needs-human', 'Browser stopped after a completed step; review the screen before continuing.');
            actual = { layer: 'screen', target: step.target['data-el'] };
          }
        }
        if (actual.layer === 'screen') {
          screenAttempted = true;
          signal?.throwIfAborted();
          const result = step.layer === 'dom' && host.selfHeal && !healed
            ? (healed = true, await host.selfHeal(actual.target, runId, steps.length + 1, signal))
            : await host.screen(actual.target, step.layer === 'dom' ? 'dom-missing' : 'recipe', signal);
          noteGraphScreen(context.stateRoot ?? effectiveInstanceRoot(), runId, { status: result === 'done' ? 'done' : 'needs-human', part: context.nodeId });
          if (result === 'done') screenCompleted = true;
          if (result !== 'done') {
            const stop = await resolveBrowserWall({ kind: 'handoff', reason: result, canAutofill: false, alreadyHandedOff: false }, {});
            const ref = await host.pictureRef?.().catch(() => undefined);
            // Do not put URLs, query strings, or data in the run ledger.
            const picture = ref && /^[A-Za-z0-9_./-]+$/.test(ref) && !ref.includes('..') ? ref : undefined;
            handoff = { ...stop, ...(picture && { pictureRef: picture }) };
            return finish('needs-human', picture ? 'Review the screen picture before continuing.' : 'No screen picture is available; review before continuing.');
          }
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
