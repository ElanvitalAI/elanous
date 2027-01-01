// The hand scenes read the shipped policy, and its tiers have two columns: with a codex subscription and without one. Which column is
// live comes from the machine (its codex logins, its last guardian sample), so the same scene chose other models on a server without a
// login. This states the column inside the scene's own folder: the subscription is there, as at HQ.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { phaseStatePath, resetPhaseMemo } from '../../kit/resource-facts/llm-roles.js';

/** Call after ELANOUS_STATE_DIR points at the scene's folder and before the policy view is written. */
export function stateCodexSubscription(stateRoot: string): void {
  const path = phaseStatePath(stateRoot);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify({ phase: 'subscription', since: new Date().toISOString(), why: 'the scene states a codex subscription' }));
  resetPhaseMemo();
}
export { resetPhaseMemo as forgetCodexPhase };
