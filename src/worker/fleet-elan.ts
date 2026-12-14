// Elan as a fleet worker (LOOP-AGENT-V5-TASK-MODE · 대표 12-02 22:1x «기존 캡슐형 · TA · 손탭과 함께 중요 플레이어로») — kind `elan`.
// A supervisor (loop agent · OP · a graph) holds an Elan on the same six-operation face as a hand tab or a TA run:
//   spawn   = start an Elan of a template (params.template · params.doneWhen · params.items · params.area · params.parentCap)
//   observe = the fleet's event log (state · result) · send / steer = a note the Elan's next organ carries (a live organ that
//   takes steer gets it now) · collect = the Elan's result envelope (summary line) · stop = self-destruct (organs stopped and
//   cleaned · leases revoked · hibernate failed).
// The Elan's organs are its own (src/loop-agent/v5/elan-life.ts grows them through the same fleet with parent = this row) — the
// driver never picks an organ. The registry row is `elan:<instance id>`.
import type { ElanHandle, ElanResult } from '../loop-agent/v5/elan-life.js';
import type { FleetDriver, FleetSpawnInput } from './fleet.js';
import { buildWorkerBrief, resolveBriefPolicy } from './worker-brief.js';

/** Starts one Elan for a spawn request (production: the template from graphs/loop-agents/_templates · the host's world guide). */
export type ElanStarter = (input: FleetSpawnInput) => Promise<ElanHandle | { readonly refused: string }>;

export const elanSummary = (r: ElanResult): string =>
  `${r.id} ${r.verdict} · ${r.weight} · organs ${r.steps} · ${r.reason}${r.needsApproval.length ? ` · needs approval: ${r.needsApproval.join(' · ')}` : ''}`;

/** The Elan ledger's note door — reaches an Elan running in another process (or started from another surface). */
export interface ElanNoteDoor { requestNote(id: string, from: string, text: string): unknown | null }

export function createElanFleetDriver(start: ElanStarter, door: ElanNoteDoor | null = null): FleetDriver {
  const elans = new Map<string, { handle: ElanHandle; result: ElanResult | null; failure: string | null; done: Promise<void> }>();
  /** One way in for send and steer, whatever the surface: a live handle here, else the ledger inbox (the Elan's next tick). */
  const note = async (ref: string, from: string, text: string): Promise<string> => {
    const e = elans.get(ref);
    if (e) { await e.handle.note(text); return `noted for ${ref}`; }
    if (door && door.requestNote(ref, from, text)) return `queued for ${ref} (its next tick)`;
    throw new Error(`Elan ${ref} is not active`);
  };
  return {
    id: 'elan',

    async spawn(input, _policy, emit, fleetPolicy) {
      if (!input.goal) throw new Error('an Elan needs a goal');
      const h = await start({ ...input, goal: buildWorkerBrief(input, resolveBriefPolicy(fleetPolicy)) });
      if ('refused' in h) throw new Error(h.refused);
      const entry: { handle: ElanHandle; result: ElanResult | null; failure: string | null; done: Promise<void> } = { handle: h, result: null, failure: null, done: Promise.resolve() };
      entry.done = h.done.then((r) => { entry.result = r; emit({ kind: 'result', ok: r.verdict === 'done', summary: elanSummary(r) }); },
        (error: unknown) => { entry.failure = `${h.id} crashed: ${error instanceof Error ? error.message : String(error)}`; emit({ kind: 'result', ok: false, summary: entry.failure }); });
      elans.set(h.id, entry);
      return { ref: h.id, registryId: `elan:${h.id}`, adopt: false };
    },

    async send(ref, envelope) { return note(ref, envelope.from, envelope.body); },

    async steer(ref, input) { return note(ref, 'steer', input); },

    async collect(ref) {
      const e = elans.get(ref);
      if (!e) throw new Error(`Elan ${ref} is not in this process`);
      if (e.failure !== null) return { tail: e.failure, result: { ok: false, summary: e.failure } };
      if (!e.result) { const p = e.handle.progress(); return { tail: `${ref} ${p.stage} · ${p.weight} · organs ${p.steps} · ticks ${p.ticks}` }; }
      return { tail: elanSummary(e.result), result: { ok: e.result.verdict === 'done', summary: elanSummary(e.result) } };
    },

    async stop(ref, reason) {
      const e = elans.get(ref);
      if (!e) throw new Error(`Elan ${ref} is not in this process`);
      e.handle.stop(reason);
      await e.done;
      return `Elan ${ref} self-destructed: ${reason}`;
    },
  };
}

/** The selector port's Elan choice: a request that names an Elan template goes to an Elan (its organs are its own call) —
 *  everything else is the wrapped selector's answer. */
export function withElanChoice(select: import('./fleet.js').FleetSelect | null): import('./fleet.js').FleetSelect {
  return (request) => {
    const template = request.params?.template;
    if (typeof template === 'string' && template.trim()) return { target: 'elan', reason: `Elan template ${template.trim()} — the Elan grows its own organs` };
    if (select) return select(request);
    return { candidates: [], reason: 'no selector bound and no Elan template named' };
  };
}
