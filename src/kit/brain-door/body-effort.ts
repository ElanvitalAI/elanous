// BODY-MODEL-EFFORT: how hard a model thinks when one of our own repair bodies calls it and nobody chose an effort.
// Observe: the request line of the provider names the effort and that it came from here · Decide: brain-door.yaml roles.implement.model_effort ·
// Recover: no body, no row or an unreadable policy = nothing is sent, as before.
import { catalogRouteModelId } from '../resource-facts/llm-catalog.js';
import { loadBrainDoorPolicy } from './policy.js';

/** Is this process a repair body: a fleet capsule, or the implementing child of a harness run? A chat, a coordinator or a customer's own session is not. */
export function isRepairBody(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.ELANOUS_RUN_CONTEXT?.trim() === 'self-build'
    || (env.ELANOUS_PARENT_WORKER_ID ?? '').startsWith('capsule:')
    || (env.ELANOUS_LOOP_NAME ?? '').startsWith('fleet-capsule:');
}

/** The policy's effort for `model` (the id on the wire) in a repair body, else undefined. Ask only when no caller and no setting named one. */
export function repairBodyEffort(model: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (!isRepairBody(env)) return undefined;
  try {
    for (const [route, effort] of Object.entries(loadBrainDoorPolicy().policy?.roles.implement?.modelEffort ?? {})) {
      if (catalogRouteModelId(route) === model) return effort;
    }
  } catch { /* an unreadable policy never stops a request */ }
  return undefined;
}
