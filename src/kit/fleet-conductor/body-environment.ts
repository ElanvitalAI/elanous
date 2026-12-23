// BODY-ENVIRONMENT-ERROR (12-22: 24 subagent goals and 4 child harness goals ran against a fake brain or a refused boot and were read as
// goal failures). An environment error means the body never had what it needs to try the goal: no attempt is spent, the goal waits, it
// is outside every success rate, and a body whose last runs all ended this way gets no further batch until one goal proves it again.
import { noChange } from './harvest-outcomes.js';
import { brainPairRefusal } from '../../worker/fleet-capsule-brain.js';
import type { BatchRow } from './graph-nodes.js';
import type { BatchEnvelopeLite, FleetConductorPolicy } from './index.js';
import type { ExecutionPath } from './execution-yield.js';
import type { UniverseCapture } from '../../worker/remote-universe.js';

/** The first word of every refusal this check writes; `environment.patterns` reads it back. */
export const ENVIRONMENT_REFUSAL = 'environment: real work would run with a fake brain or in a test universe';

export const BRAIN_PAIR_REFUSAL = 'environment: the model and the provider name two different brains';

/** Before any body starts on a pad — mission, child harness and subagent run these same lines in the shell that starts them. */
export const BODY_ENVIRONMENT_GUARD = [
  'if [ "${ELANOUS_LLM_MODE:-}" = fake ] || [ "${ELANOUS_TEST_FAKE_LLM:-}" = 1 ] || [ "${ELANOUS_SIM_UNIVERSE:-}" = 1 ] || [ -n "${ELANOUS_REMOTE_UNIVERSE:-}" ]; then',
  `  echo "${ENVIRONMENT_REFUSAL}" >&2; exit 1`, 'fi'].join('\n');

/** The same rule on HQ, before the pad is touched: a production dispatch never leaves in a universe that pins the fake brain. */
export function dispatchRefusal(universe: UniverseCapture, env: Readonly<Record<string, string>>): string | null {
  if (env.ELANOUS_CAPSULE_PROD_DISPATCH !== '1') return null;
  if (universe.stamp.kind !== 'prod') return `${ENVIRONMENT_REFUSAL} (${universe.stamp.kind})`;
  const pair = brainPairRefusal(env);
  return pair ? `${BRAIN_PAIR_REFUSAL}: ${pair}` : null;
}

/** The first matching environment-error pattern from policy, or undefined. */
export const environmentMatch = (text: string, p: FleetConductorPolicy['environment']): string | undefined =>
  p.patterns.find(r => r.test(text))?.exec(text)?.[0];

/** DEAD-CHILD-NOT-IMPLEMENTED: the brain of this body went away and git counts nothing changed: the goal itself was never tried. */
export const BRAIN_GONE = /\bimplement-abort=brain-call-failed\b/;
export const brainGone = (e: BatchEnvelopeLite): boolean => e.state !== 'done' && BRAIN_GONE.test(e.summary) && noChange(e);

/** The body left its account at the account's line, or could not learn how much is used (oauth/codex-own-line.ts): said of an account, not of a kind of body. */
const LEFT_ACCOUNT = /so this body stopped before its (?:next answer|paid credits)/;

/** goal → why, for the goals of a finished batch that never had a working environment. */
export function environmentErrors(b: BatchRow, died: string | null, envelopes: readonly BatchEnvelopeLite[], p: FleetConductorPolicy['environment']): Map<string, string> {
  const dead = died === null ? undefined : environmentMatch(died, p);
  if (dead) return new Map(b.goals.map(id => [id, dead]));
  const own = envelopes.filter(e => b.goals.includes(e.id));
  // Several goals that all ended at once with nothing changed say something about the body, not about each goal.
  const burst = b.goals.length >= p.burstGoals && b.goals.every(id => own.some(e => e.id === id && noChange(e)
    && typeof e.measurement?.minutes === 'number' && e.measurement.minutes < p.burstMinutes));
  return new Map(own.flatMap(e => {
    const why = e.state === 'done' ? undefined : environmentMatch(e.summary, p) ?? (burst ? `all ${b.goals.length} goals ended within ${p.burstMinutes} min without a change` : undefined);
    return why ? [[e.id, why] as const] : [];
  }));
}

/** held = this body gets no batch now · probe = the hold is over, one goal may prove the body again · open = place as usual. */
export function bodyGate(batches: readonly BatchRow[], path: ExecutionPath, now: Date, p: FleetConductorPolicy['environment']): 'open' | 'probe' | 'held' {
  const own = batches.filter(b => b.executionPath === path && !b.gateway);
  const ended = own.filter(b => b.finishedAt && b.outcomes?.length).sort((a, b) => b.finishedAt!.localeCompare(a.finishedAt!));
  let streak = 0;
  for (const b of ended) {
    // A brain that went away says something about that brain, not about this kind of body.
    if (!b.outcomes!.every(o => o.class === 'environment' && !BRAIN_GONE.test(o.reason) && !LEFT_ACCOUNT.test(o.reason))) break;
    streak += b.outcomes!.length;
    if (streak >= p.burstGoals) break;
  }
  if (streak < p.burstGoals) return 'open';
  const last = ended[0]!.finishedAt!;
  if (now.getTime() - Date.parse(last) < p.holdMin * 60_000) return 'held';
  return own.some(b => b.state === 'placed' && b.at > last) ? 'held' : 'probe';
}
