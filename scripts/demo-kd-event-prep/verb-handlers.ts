import type { InProcessHandler, InProcessHandlerRegistry } from '../../src/graph-runner/in-process-registry.js';
import { runKdCodeStep } from './code-steps.js';
import type { Bag } from './handlers.js';

export function kdVerbCodeHandlers(bag: Bag): InProcessHandlerRegistry {
  const code = (step: string): InProcessHandler => async () => {
    const { outcome, ...result } = await runKdCodeStep(step, {
      ...bag.input,
      slug: bag.input.publishSlug,
    });
    return { ok: outcome === 'ok', outcome, result };
  };
  return { publish: code('publish'), 'remember-lessons': code('remember-lessons') };
}

/** Bind the unit recipes to the same concrete operations used by the demo lane. */
export function bindKdVerbHandlers(operations: InProcessHandlerRegistry): InProcessHandlerRegistry {
  const units: Record<string, InProcessHandler> = {};
  for (const [id, handler] of Object.entries(operations)) {
    units[`kd-${id}`] = async ctx => {
      const response = await handler({ ...ctx, nodeId: id });
      const { result, evidence, outcome } = response;
      const exit = id === 'consistency'
        ? outcome === 'conflict' || response.ok ? 'review' : 'failed'
        : outcome === 'send-back' ? 'rework'
        : response.ok ? 'done'
        : ['cover-note', 'booth-3d-rework', 'publish'].includes(id) ? 'rework' : 'failed';
      return {
        ...response,
        ok: true,
        outcome: exit,
        result: result ?? null,
        evidence: { ...evidence, stepOutcome: outcome },
        ...(id === 'publish' ? { undo: null } : {}),
      };
    };
  }
  // These nodes route the recorded check verdict. The check runs once in prepare.
  units['kd-verify-review'] = ctx => {
    const check = ctx.outputs.prepare as { evidence?: { stepOutcome?: string } } | undefined;
    switch (check?.evidence?.stepOutcome) {
      case 'ok': return { ok: true, outcome: 'pass' };
      case 'conflict': return { ok: true, outcome: 'fail' };
      default: return { ok: false, outcome: 'failed', error: 'Missing package check verdict' };
    }
  };
  units['kd-verify-rework'] = () => ({ ok: true, outcome: 'failed' });
  return { ...operations, ...units };
}
