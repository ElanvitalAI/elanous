// SURGERY-THEN-REPAIR (CEO 12-23): WATCH frees what is stuck by itself, and the same moment opens the repair that makes it unnecessary.
// A step frees flow only: it wakes the loop that owns the stage, or moves one registered operating value for a limited time. Money, secrets,
// permissions, deletions and what customers receive have no step here (heal.test.ts reads the policy).
import type { ChecklistAddInput } from '../../release-loop/checklist.js';

export type Cut = { at: number; cause: string; step: string; cell: string | null; ok: boolean; said: string };
export interface SurgeryPorts {
  /** wakes a loop now · a string = why it did not (stopped, HQ load) */
  wake(graph: string, reason: string, now: Date): true | string;
  /** one registered operating value until `until` · a string = why it did not · a later refusal comes through settleCuts */
  value(key: string, to: number, until: Date, why: string): true | string;
  /** the open repair cell of the cause: opened, or raised when it is `urgent` · returns its id */
  repair(cell: ChecklistAddInput, urgent: boolean): string;
}
export const isSurgery = (action: string | undefined): action is string => /^(wake|value):/.test(action ?? '');
export const repairPrefix = (cause: string) => `HEAL-FIX-${cause.toUpperCase().replace(/[^A-Z0-9]+/g, '-')}-`;

export function operate(io: SurgeryPorts, action: string, cause: string, evidence: string, now: number): { ok: boolean; said: string } {
  const why = `WATCH frees «${cause}»: ${evidence}`.slice(0, 280);
  try {
    if (action.startsWith('wake:')) {
      const graph = action.slice(5), did = io.wake(graph, why, new Date(now));
      return did === true ? { ok: true, said: `woke ${graph}` } : { ok: false, said: `${graph}: ${did}` };
    }
    const [, key, to, hours] = /^value:(.+):(\d+(?:\.\d+)?):(\d+)h$/.exec(action) ?? [];
    if (!key) return { ok: false, said: `unreadable step ${action}` };
    const did = io.value(key, Number(to), new Date(now + Number(hours) * 3_600_000), why);
    return did === true ? { ok: true, said: `${key} = ${to} for ${hours} h` } : { ok: false, said: `${key}: ${did}` };
  } catch (e) { return { ok: false, said: String(e).slice(0, 200) }; }
}

/** The lasting repair of a cause WATCH had to free by hand. */
export function repairCell(cause: string, owner: string, evidence: string, steps: readonly string[], now: number, dueH: number, urgent: boolean): ChecklistAddInput {
  const id = repairPrefix(cause) + new Date(now).toISOString().replace(/\D/g, '').slice(2, 12);
  const done = `Replay «${cause}» from the evidence below and show that the rest of the line goes on and nobody has to free it.`;
  const proof = { kind: 'sim', ref: `supervisors/${id}`, status: 'new' } as const;
  return { id, title: `Stop «${cause}» from holding the line`, priority: urgent ? 'P0' : 'P1', doneCriterion: done,
    ...(cause === 'auditor organ macrophage ineffective KPI' ? { disposition: 'block' as const } : {}),
    body: [`Owner ${owner} · due ${new Date(now + dueH * 3_600_000).toISOString()}`, `Seen: ${evidence}`.slice(0, 1500), ...steps.map(s => `WATCH did: ${s}`),
      'Hold back only the one pull request, host or job that fails; let it end by itself after a limit; keep the signal.'].join('\n'),
    contract: { contract: 'goal-contract@1', repairs_red: `eln watch: ${cause}`, sim: { device: 'supervisors', status: 'exists' }, core: [{ id: 'C1', claim: done, security4: 'none', proof }],
      edges: [{ id: 'E1', case: 'Without the repair the line stops', expect: 'pinned', proof }], universe: [{ id: 'U1', universe: 'test', event: `The readings of «${cause}»`, proof }] },
    origin: { by: 'generator', generator: 'director-catch', purpose: 'work' } } as never;
}
