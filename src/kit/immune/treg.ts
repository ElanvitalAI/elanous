import type { AntigenSignature, Treatment, TregVerdict as SharedVerdict } from './types.js';

// These are the only T0 actions containing "kill" that are not process-kill actions.
const T0_SAFE_NON_KILL_ACTIONS = new Set(['reload-skill', 'skills-sync']);

const KILL_FAMILY_TOKEN = /^(p?kill(all)?\d*|sigkill|sigterm|terminate|reap)$/;

export interface TregPolicy {
  tolerance: readonly string[];
  non_kill_actions: readonly string[];
  storm: {
    same_target_same_action_max: number;
    treatments_per_tick_max: number;
  };
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

function isTregPolicy(value: unknown): value is TregPolicy {
  if (!value || typeof value !== 'object' || !('tolerance' in value) || !('storm' in value) || !('non_kill_actions' in value)) return false;
  const { tolerance, storm, non_kill_actions } = value;
  return Array.isArray(tolerance) && tolerance.every(kind => typeof kind === 'string')
    && Array.isArray(non_kill_actions) && non_kill_actions.every(action => typeof action === 'string' && T0_SAFE_NON_KILL_ACTIONS.has(action))
    && !!storm && typeof storm === 'object'
    && 'same_target_same_action_max' in storm && isPositiveInteger(storm.same_target_same_action_max)
    && 'treatments_per_tick_max' in storm && isPositiveInteger(storm.treatments_per_tick_max);
}

type TreatmentIdentity = Pick<Treatment, 'target' | 'action'>;

export interface TregContext {
  policy?: unknown;
  owner: string;
  // Observation doors resolve these facts for this treatment's target.
  target: { id: string; classes: readonly string[] };
  // Resolve the action's effect from the recipe, outside the treatment proposal.
  action: { id: string; destructive: boolean };
  destructiveProof?: {
    exactTarget: string;
    ownership?: string;
    preSnapshot?: string;
    supervisorApproval?: string;
  };
  // Caller scopes history to the active observation window and supplies the tick total separately.
  priorInWindow: readonly TreatmentIdentity[];
  priorInTick: number;
  // A causal observation from the immediate aftermath of the preceding treatment.
  immediateOutcome?: {
    treatment: TreatmentIdentity;
    treatedAntigen: AntigenSignature;
    observedAntigen: AntigenSignature;
  };
}

type StormReason = 'repeat-limit' | 'tick-limit' | 'antigen-recreated';

export interface TregOwnerSignal extends TreatmentIdentity {
  kind: 'immune-storm';
  owner: string;
  reason: StormReason;
}

export type TregVerdict = SharedVerdict & (
  | { stop: true; allow: false; signal: TregOwnerSignal }
  | { stop: false; signal?: never }
);

export function checkTreatment(treatment: Treatment, context: TregContext): TregVerdict {
  const { action, target, undo } = treatment;
  const { policy, destructiveProof, immediateOutcome } = context;
  const sameTreatment = (prior: TreatmentIdentity) => prior.target === target && prior.action === action;
  const refuse = (reason: string): TregVerdict => ({ allow: false, stop: false, reason });
  const stop = (reason: StormReason): TregVerdict => ({
    allow: false, stop: true, reason,
    signal: { kind: 'immune-storm', owner: context.owner, target, action, reason },
  });

  if (!isTregPolicy(policy)) return refuse('invalid-policy');
  if (!target.trim() || context.target.id !== target) return refuse('target-facts-mismatch');
  const tolerated = context.target.classes.find(kind => policy.tolerance.includes(kind));
  if (tolerated) return refuse(`tolerated-target:${tolerated}`);
  if (!undo.trim()) return refuse('missing-undo');
  if (context.action.id !== action) return refuse('unknown-action');
  const killFamily = action.split(/[-_]/).some(token => KILL_FAMILY_TOKEN.test(token))
    || (action.includes('kill') && !policy.non_kill_actions.includes(action));
  if (killFamily && (action !== 'kill-exact-pid' || !/^[1-9][0-9]*$/.test(target) || !Number.isSafeInteger(Number(target)))) {
    return refuse('kill-requires-exact-pid');
  }
  if (!/^[a-z][a-z0-9-]*$/.test(action)) return refuse('unknown-action');
  if (context.action.destructive || killFamily) {
    if (destructiveProof?.exactTarget !== target) return refuse('missing-exact-target');
    if (!destructiveProof.ownership?.trim()) return refuse('missing-ownership-proof');
    if (!destructiveProof.preSnapshot?.trim()) return refuse('missing-pre-snapshot');
    if (!destructiveProof.supervisorApproval?.trim()) return refuse('missing-supervisor-approval');
  }

  // OP-ELAN-INSPECTOR join point: pass runaway observations in and route stop signals through COS.
  const matching = context.priorInWindow.filter(sameTreatment).length;
  if (matching + 1 > policy.storm.same_target_same_action_max) return stop('repeat-limit');
  if (context.priorInTick + 1 > policy.storm.treatments_per_tick_max) return stop('tick-limit');
  if (immediateOutcome && sameTreatment(immediateOutcome.treatment)) {
    const { treatedAntigen, observedAntigen } = immediateOutcome;
    if (treatedAntigen.target === target && observedAntigen.target === target
      && treatedAntigen.zone === observedAntigen.zone
      && treatedAntigen.antigen === observedAntigen.antigen
      && treatedAntigen.cause === observedAntigen.cause) return stop('antigen-recreated');
  }
  return { allow: true, stop: false, reason: 'allowed' };
}
