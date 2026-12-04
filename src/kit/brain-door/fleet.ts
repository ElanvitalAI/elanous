// kit/brain-door/fleet — the fleet's hook into the brain door (대표 12-04 06:48 «함대가 LLM 문제까지 크게 고민 없이»).
// UNIFIED-FLEET-POOL (src/worker/fleet-pool.ts `FleetPoolPorts.brain?: BrainCheck`) asks, for a body it is about to place a stage
// on, «does this body's host have a brain that can think for this stage now?» — synchronously, every tick and every launch.
// The door answers from its in-memory view (re-read at most every facts.refresh_sec): null = yes · a reason = this body is out
// of this placement (the pool waits with the reason, asks again next tick).
import { liveBrainDoor, type BrainDoor } from './live.js';

/** The pool's envelope / body, as much as the door reads (structural — no import of the pool). */
export interface FleetEnvelopeLike { readonly stage?: string | null; readonly payer?: string | null; readonly taskId?: string }
export interface FleetBodyLike { readonly host: string; readonly kind?: string; readonly tier?: string }

/** Stage → door role: the stage name when brain-door.yaml roles names it, else `implement` (a stage with no role still thinks). */
export function fleetRoleOf(door: BrainDoor, stage: string | null | undefined): string {
  const { policy } = door.policy();
  return stage && policy?.roles[stage] ? stage : 'implement';
}

/** FleetPoolPorts.brain — `brain: (env, body) => fleetBrainCheck(env, body)`. */
export function fleetBrainCheck(env: FleetEnvelopeLike, body: FleetBodyLike, door: BrainDoor = liveBrainDoor()): string | null {
  try {
    const role = fleetRoleOf(door, env.stage);
    const choice = door.ask({ role, host: body.host });
    if (choice.ok) return null;
    return `no healthy brain on ${body.host}${body.kind ? `/${body.kind}` : ''}: ${choice.refused.replace(/^no brain can think on \S+ for \S+: /u, '').slice(0, 300)}`;
  } catch {
    // the door failing is not «no brain» — the pool keeps placing (the child's own failover still reports)
    return null;
  }
}
