// FLEET-GATE-IN-A-MINUTE: a pull request of the fleet meets its gate, hears the answer and is made ready between two conductor rounds.
// S: only the full round started gates and read their answers. On 12-23 ten rounds did so in five hours, so a gate that took seconds held a pull
//    request for one round to start and one more to be read. Q: who does it in the meantime?
// A: the ship loop, which runs all the time and holds no turn. It looks every `gate_every_sec`. When a gate has answered, waits for a place, or has
//    passed, it takes the ledger turn for at most about `gate_hold_sec` and runs the conductor's own nodes; one pull request is made ready a look.
// 세 얼굴: 관측 = `gate-look` events ⊕ the nodes' own / 판단 근거 = gateDue (pure) / 수복과 인계 = what is left waits for the next look or the full round.
import { atTurn, conductorLockHolder, event, nodeNotify, nodePass, nodePregate, readLedger, type ConductorDeps } from './graph-nodes.js';
import type { PregateRow } from './pregate-ledger.js';
import { withTurn } from './turn.js';

/** What a look has to do. `seen` = when each passed head was last tried: one that must wait (a hold, a receipt) is not asked again at once. */
export function gateDue(rows: readonly PregateRow[], answered: (pr: number) => boolean, seen: ReadonlyMap<string, number>, now: number, againSec: number): { gates: number; pass: PregateRow | null } {
  const gates = rows.filter(r => r.state === 'queued' || (r.state === 'running' && answered(r.pr))).length;
  const pass = rows.filter(r => r.state === 'pass' || r.state === 'merged').find(r => now - (seen.get(`${r.pr}@${r.head}`) ?? -Infinity) >= againSec * 1000) ?? null;
  return { gates, pass };
}

export function gateLooker(fresh: () => ConductorDeps, seen = new Map<string, number>()): () => Promise<string> {
  return async () => {
    const f = fresh(), d: ConductorDeps = { ...f, runId: `gate-${f.runId}` }, { gateHoldSec, retryWaitSec } = d.policy.ship;
    const due = () => gateDue(Object.values(readLedger(d).pregates), pr => d.ports.pregatePoll(pr) !== null, seen, Date.now(), retryWaitSec);
    const first = due();
    if (!first.gates && !first.pass) return 'none';
    const from = Date.now();
    const r = await withTurn(d, gateHoldSec * 1000, async () => {
      const td = atTurn(d), holder = conductorLockHolder(td), at = Date.now();
      if (holder && !holder.turns) return null;
      const gate = first.gates ? nodePregate({ ...td, pregateBudgetMs: gateHoldSec * 1000 }) : null;
      const { pass } = due();
      if (pass) seen.set(`${pass.pr}@${pass.head}`, Date.now());
      const done = pass && Date.now() - at < gateHoldSec * 1000 ? await nodePass({ ...td, passOnly: pass.pr }) : null;
      return { finished: gate?.finished, started: gate?.started, ready: done?.ready, skipped: done?.skipped, heldMs: Date.now() - at };
    });
    if (!r.ok || !r.value) return 'busy';
    if ((r.value.ready as number[] | undefined)?.length) nodeNotify(d);
    if ([r.value.finished, r.value.started, r.value.ready, r.value.skipped].some(x => x && Object.keys(x).length)) event(d, { kind: 'gate-look', ...r.value, waitedMs: Date.now() - from - r.value.heldMs });
    return 'ok';
  };
}
