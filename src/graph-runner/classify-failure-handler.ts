// HARNESS-TO-GRAPH-COMPLETE slice 2 — `handler:classify-failure` for graphs/units/autopsy.yaml (the autopsy node of the
// harness graph). It classifies with the existing classifiers and routes with the KIT table — no new vocabulary:
//   context.run   = a harness run result (SelfDevJobResult) → self-dev classifyFailure → triageActionFor → route
//   context.death = a death row ({ kind, cls, text, ref }) → autopsy classifyDeath → route
// Unknown or missing evidence goes to needs-human (never a guess). Classifiers are loaded lazily: both modules are heavy
// and the runner registry must not import them at start.
import type { InProcessHandler, InProcessHandlerContext, InProcessHandlerResult } from './in-process-registry.js';
import { loadFailureRoutePolicy, routeForDeathClass, routeForRunAction, type FailureRoutePolicy } from '../kit/failure-class/route.js';

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const DEATH_KINDS = new Set(['land-refused', 'pr-closed', 'run-died', 'hand-raise']);

export interface ClassifyFailureHandlerDeps {
  readonly policy?: () => { policy: FailureRoutePolicy | null; errors: string[] };
}

export function createClassifyFailureHandler(deps: ClassifyFailureHandlerDeps = {}): InProcessHandler {
  return async (context: InProcessHandlerContext): Promise<InProcessHandlerResult> => {
    const loaded = (deps.policy ?? loadFailureRoutePolicy)();
    const envelope = isObj(context.input) ? context.input : {};
    const nodeInput = isObj(context.nodeInput) ? context.nodeInput : {};
    const failureOutput = typeof nodeInput.failureOutput === 'string' ? nodeInput.failureOutput : undefined;
    const ctx = failureOutput !== undefined ? {} : isObj(envelope.context) ? envelope.context : {};
    // When configured, classify only the named node output, not the original run input.
    const output = failureOutput !== undefined ? context.outputs[failureOutput] : undefined;
    const observer = isObj(output) ? output : undefined;
    const observerClass = observer && typeof observer.class === 'string' ? observer.class : undefined;
    const death = observerClass === 'pod-died' || observerClass === 'pod-vanished' || observerClass === 'launch-failed'
      ? { kind: 'run-died', cls: observerClass, text: '' } : ctx.death;
    const evidence = (extra: Record<string, unknown>) => ({ handler: 'classify-failure', ...extra });
    if (!loaded.policy) {
      return { ok: true, outcome: 'needs-human', result: { route: 'needs-human', reason: 'failure-route-policy-invalid' },
        evidence: evidence({ policyErrors: loaded.errors }) };
    }
    const policy = loaded.policy;
    if (isObj(ctx.run)) {
      const { classifyFailure, triageActionFor } = await import('../self-dev/orchestrate.js');
      const run = ctx.run as unknown as Parameters<typeof classifyFailure>[0];
      const kind = classifyFailure(run);
      if (kind === null) {
        return { ok: true, outcome: 'no-action', result: { route: 'no-action', kind: null, reason: 'not-a-failure' },
          evidence: evidence({ source: 'run', policy: policy.path }) };
      }
      const action = triageActionFor(kind, { mainSyncRelaunchSpent: ctx.mainSyncRelaunchSpent === true });
      const route = routeForRunAction(policy, action);
      return { ok: true, outcome: route, result: { route, kind, action }, evidence: evidence({ source: 'run', policy: policy.path }) };
    }
    if (isObj(death) && typeof death.kind === 'string' && DEATH_KINDS.has(death.kind)) {
      const { classifyDeath } = await import('../loop-agent/bodies/autopsy.js');
      const d = death;
      const str = (v: unknown): string => (typeof v === 'string' ? v : '');
      const c = classifyDeath({ id: str(d.id) || context.runId, kind: d.kind as Parameters<typeof classifyDeath>[0]['kind'],
        ref: str(d.ref), at: str(d.at), cls: typeof d.cls === 'string' && d.cls ? d.cls : null, text: str(d.text), site: str(d.site) });
      const route = routeForDeathClass(policy, c.cls);
      return { ok: true, outcome: route, result: { route, cls: c.cls, basis: c.basis }, evidence: evidence({ source: 'death', policy: policy.path }) };
    }
    return { ok: true, outcome: 'needs-human', result: { route: 'needs-human', reason: 'no-failure-evidence' },
      evidence: evidence({ source: 'none' }) };
  };
}

export const classifyFailureHandler: InProcessHandler = createClassifyFailureHandler();
