import { decide, draft, type Facts } from '../kit/bottleneck-doctor/index.js';
import type { Config } from '../kit/bottleneck-doctor/live.js';

/** Deterministic diagnosis only: no brain invocation, delivery, or state mutation. */
export function diagnoseBottleneck(facts: Facts, config: Config) {
  const selection = decide(facts, config.policy, config.risk, config.targets, config.owners);
  return { selection, prescription: draft(selection.candidates[0], facts.at, config.policy) };
}
