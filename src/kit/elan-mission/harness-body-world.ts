import type { InProcessHandler } from '../../graph-runner/in-process-registry.js';
import type { BodyNodeAnswer, HarnessBodyInput } from './harness-body.js';

export const WORLD_NODE_HANDLER = 'body-node';
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Per-run world accounting and the real autopsy adapter. */
export function createBodyWorldHandlers(w: HarnessBodyInput, graphId: string, classifyKit: InProcessHandler) {
  const autopsies: string[] = [];
  let lastFailure: { node: string; death: BodyNodeAnswer['death'] | null } = { node: 'unknown', death: null };
  let summary = ''; let minutes = 0; let calls = 0;
  const visits = new Map<string, number>();
  const classify: InProcessHandler = async (ctx) => {
    const env = isObj(ctx.input) ? ctx.input : {};
    const context = isObj(env.context) ? env.context : {};
    const d = lastFailure.death;
    const death = d ? { kind: d.kind, id: w.runId, ref: `${graphId}:${lastFailure.node}`, at: new Date(0).toISOString(), cls: d.cls, text: `${lastFailure.node} failed` } : undefined;
    const r = await classifyKit({ ...ctx, input: { ...env, context: { ...context, ...(death ? { death } : {}) } } });
    autopsies.push(`${lastFailure.node} → ${r.outcome}`);
    return r;
  };
  const bodyNode: InProcessHandler = async (ctx) => {
    const v = (visits.get(ctx.nodeId) ?? 0) + 1; visits.set(ctx.nodeId, v);
    const a = await w.world!(ctx.nodeId, v, { ask: w.ask, context: w.context });
    minutes += a.minutes ?? 0; calls += a.calls ?? 0;
    if (a.summary) summary = a.summary;
    if (a.death) lastFailure = { node: ctx.nodeId, death: a.death };
    return { ok: true, outcome: a.outcome, result: { summary: a.summary ?? '', ...(a.death ? { failureClass: a.death.cls } : {}) } };
  };
  return { handlers: { 'classify-failure': classify, [WORLD_NODE_HANDLER]: bodyNode }, autopsies,
    get summary() { return summary; }, get minutes() { return minutes; }, get calls() { return calls; } };
}
