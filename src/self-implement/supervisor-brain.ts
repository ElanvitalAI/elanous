// SUPERVISOR-BRAIN-GONE. S: a child is watched by a supervisor brain. Q: what when that brain cannot be asked at all (12-22: 401 on every call
// for 13 runs, each read as «wait», so the bodies ran unwatched)? A: a refusal no later call can cure ends the run with its reason; a slow or
// broken answer is still «wait».
import { isAuthRejectionError, NoLlmProviderAvailableError } from '../llm.js';
import { classifyBrainError } from '../kit/brain-door/door.js';
import { loadBrainDoorPolicy } from '../kit/brain-door/policy.js';

export class SupervisorBrainGone extends Error {
  constructor(reason: string) { super(`supervisor brain-call-failed: ${reason}`); this.name = 'SupervisorBrainGone'; }
}

/** Relay refusals that say this body has no seat to come back to. `capsule-busy` was already waited for, and is not one of them. */
const RELAY_GONE: ReadonlySet<string> = new Set(['not-configured', 'unauthorized', 'disabled', 'payer-at-cap', 'quota']);

export function supervisorBrainGone(error: unknown): SupervisorBrainGone | null {
  const text = String((error as { message?: unknown })?.message ?? error), code = (error as { code?: unknown })?.code;
  const { policy } = loadBrainDoorPolicy(), held = policy && classifyBrainError(text, policy, new Date()).class;
  const gone = error instanceof NoLlmProviderAvailableError || isAuthRejectionError(error)
    || typeof code === 'string' && RELAY_GONE.has(code) || held === 'auth' || held === 'expired' || held === 'quota';
  return gone ? new SupervisorBrainGone(text.replace(/\s+/g, ' ').slice(0, 200)) : null;
}
