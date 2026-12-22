// Observes exact ordinary slot holders; Treg authorizes shedding; failed readback stays live and is carded by the registry.
import { debug } from '../debug/log.js';
import { checkTreatment } from '../kit/immune/treg.js';
import { readMemory, recordMemory, reinforce, rememberTreatment } from '../kit/immune/memory-ledger.js';
import { signatureKey, type Treatment } from '../kit/immune/types.js';
import { readImmunePolicy } from './trigger-tick-immune.js';

export const SUPERVISOR_STARVED_ANTIGEN = 'loops.supervisor-starved';
export function supervisorStarvedFirstAid(o: {
  stateRoot: string; now: Date; pid: number; pidStartedAt: string; graphId: string; runId: string;
  priorInTick: number; reason: string; stop(): string; alive(): boolean;
}): { stopped: boolean; detail: string } {
  let stopped = false;
  let detail: string;
  try {
    const { policy, antigen } = readImmunePolicy(undefined, SUPERVISOR_STARVED_ANTIGEN);
    if (antigen.first_aid.action !== 'kill-exact-pid' || antigen.first_aid.grade !== 'auto')
      throw new Error('first aid is not armed');
    if (!Number.isFinite(Date.parse(o.pidStartedAt))) throw new Error('missing process start time');
    const target = String(o.pid);
    const signature = { zone: 'loop' as const, antigen: SUPERVISOR_STARVED_ANTIGEN, cause: 'run-cap', target };
    const key = signatureKey(signature);
    const treatment: Treatment = { action: antigen.first_aid.action, target, undo: antigen.first_aid.undo, grade: 'auto' };
    const eventId = `${o.runId}:${o.pidStartedAt}`;
    // Scope by process incarnation, not PID alone; a recycled PID must not inherit another run's storm count.
    const prior = readMemory(o.stateRoot).filter(r => r.key === key && r.body.eventId === eventId);
    const verdict = checkTreatment(treatment, { policy, owner: antigen.owner,
      target: { id: target, classes: [] }, action: { id: treatment.action, destructive: true },
      destructiveProof: { exactTarget: target, ownership: `${o.graphId}/${o.runId} start ${o.pidStartedAt}`,
        preSnapshot: JSON.stringify(o), supervisorApproval: antigen.first_aid.approval },
      priorInWindow: prior.map(() => treatment), priorInTick: o.priorInTick });
    if (!verdict.allow) throw new Error(`Treg refused: ${verdict.reason}`);
    detail = o.stop();
    stopped = !o.alive();
    const outcome = { at: o.now.toISOString(), eventId, result: stopped ? 'success' as const : 'failure' as const };
    recordMemory(stopped ? rememberTreatment({ signature, treatment, reason: o.reason }, { ...outcome, result: 'success' })
      : reinforce(key, { ...outcome, result: 'failure' }, treatment), o.stateRoot);
    if (!stopped) detail = `stop did not release slot: ${detail}`;
  } catch (error) { detail = String(error); }
  debug.log('loops.immune', 'supervisor-starved-first-aid', { graphId: o.graphId, runId: o.runId, stopped, detail });
  return { stopped, detail };
}
