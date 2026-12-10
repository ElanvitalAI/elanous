// READBACK-BUSY-HAND-FALSE-INCIDENT — SimKit proof for READBACK-BUSY-HAND-FALSE-INCIDENT-1:
// Drives REAL `kit/incident` (`loadIncidentPolicy`, `readback`, `checkReadbacks`, `readIncidents`, `tick`) +
// `evaluateReadbackBusyHold`, `shouldCheckReadbackNow`, `foldReadbackRepeats`:
//   1) A hand holding WIP mid-turn with held mail waits past the initial deadline without retry/incident (`incident=false`)
//   2) Coordinator with unread <= N and held mail also defers cleanly with 0 incidents and 0 CROWN escalations
//   3) At the turn boundary, the recipient sees the mail and `checkReadbacks` closes as `met` with 0 incidents
//   4) Repeating the same `(action, target)` folds to 1 entry (`count = N`, `crownEscalations = 0`)
//   5) Edge E1 (outside hold condition: idle hand w/o WIP past turn boundary & unconfirmed) produces the exact baseline `main` incident
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { checkReadbacks, loadIncidentPolicy, readback, readIncidents, tick, type IncidentIo } from '../../../kit/incident/index.js';
import {
  evaluateReadbackBusyHold,
  foldReadbackRepeats,
  shouldCheckReadbackNow,
  type ReadbackBusyHoldInput,
} from '../../../nexus/api/readback-busy-hold.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

async function runSeed(root: string, seed: number): Promise<Record<string, unknown> | SimWorldScenarioOutcome> {
  mkdirSync(root, { recursive: true });
  const loaded = loadIncidentPolicy();
  if (!loaded.policy) return fail('incident policy missing', String(loaded.error));
  const io: IncidentIo = { stateRoot: root, policy: loaded.policy };

  const baseMs = Date.parse('2026-12-09T04:00:00Z') + seed * 60_000;
  const at = (min: number) => new Date(baseMs + min * 60_000);

  // Synthetic targets: busy WIP hand (HAND-91), coordinator <= N unread (DSP), and outside-condition idle hand (HAND-92)
  const handSeat = `HAND-${90 + seed}`;
  const coordSeat = 'DSP';
  const idleSeat = `HAND-${80 + seed}`;

  const stateByTarget: Record<string, ReadbackBusyHoldInput> = {
    [handSeat]: { action: 'mail-seen', target: handSeat, role: 'hand', wipCount: 1, midTurn: true, mailHeld: true },
    [coordSeat]: { action: 'mail-seen', target: coordSeat, role: 'coordinator', midTurn: true, mailHeld: true, unreadCount: 2, unreadLimit: 5 },
    [idleSeat]: { action: 'mail-seen', target: idleSeat, role: 'hand', wipCount: 0, midTurn: false, mailHeld: false },
  };
  const seen = new Set<string>();

  readback(io, { action: 'mail-seen', target: handSeat, by: 'SILENCE-WATCH', ref: `mail:${seed}01`, deadlineMin: 10 }, at(0));
  readback(io, { action: 'mail-seen', target: coordSeat, by: 'SILENCE-WATCH', ref: `mail:${seed}02`, deadlineMin: 10 }, at(0));

  // Walk past initial deadline (m=15) while both HAND and DSP are still holding mail mid-turn / <= N unread -> 0 incidents, 0 retries.
  const midCheck = checkReadbacks(io, at(15), (rb) => seen.has(rb.target), {
    where: (rb) => shouldCheckReadbackNow(stateByTarget[rb.target]!),
  });
  const midIncidents = readIncidents(io);
  if (midCheck.incidents.length !== 0 || midCheck.retry.length !== 0 || midIncidents.length !== 0) {
    return fail('held busy hand or coordinator <=N unread triggered premature retry or incident', JSON.stringify({ midCheck, midIncidents }));
  }

  // Verify explicit decision shape `defer-until-turn-boundary` with `incident=false` + repeat folding into 1 row and 0 CROWN escalations
  const repeats = foldReadbackRepeats([
    stateByTarget[handSeat]!,
    stateByTarget[handSeat]!,
    stateByTarget[handSeat]!,
  ]);
  if (repeats.length !== 1 || repeats[0]?.count !== 3 || repeats[0]?.decision !== 'defer-until-turn-boundary' ||
      repeats[0]?.incident !== false || repeats[0]?.crownEscalations !== 0) {
    return fail('repeat folding or hold decision mismatch', JSON.stringify(repeats));
  }

  // Turn boundary completes at m=16: mail delivered/seen -> both close cleanly as `met` with 0 incidents and 0 CROWN escalations
  stateByTarget[handSeat] = { ...stateByTarget[handSeat]!, midTurn: false, mailHeld: false };
  stateByTarget[coordSeat] = { ...stateByTarget[coordSeat]!, midTurn: false, mailHeld: false };
  seen.add(handSeat);
  seen.add(coordSeat);

  const endCheck = checkReadbacks(io, at(16), (rb) => seen.has(rb.target), {
    where: (rb) => shouldCheckReadbackNow(stateByTarget[rb.target]!),
  });
  const tickAfterClose = tick(io, at(1440));
  if (endCheck.met.length !== 2 || readIncidents(io).length !== 0 || tickAfterClose.climbed.length !== 0) {
    return fail('turn-boundary completion did not close cleanly with 0 incidents/CROWN escalations', JSON.stringify({ endCheck, incidents: readIncidents(io), tickAfterClose }));
  }

  // Edge E1: outside hold condition (idle hand without WIP / held mail) follows normal baseline incident path unchanged
  readback(io, { action: 'mail-seen', target: idleSeat, by: 'SILENCE-WATCH', ref: `mail:${seed}03`, deadlineMin: 10 }, at(20));
  const e1Decision = evaluateReadbackBusyHold(stateByTarget[idleSeat]!);
  const e1Retry = checkReadbacks(io, at(30), () => false, { where: (rb) => shouldCheckReadbackNow(stateByTarget[rb.target]!) });
  const e1Fail = checkReadbacks(io, at(40), () => false, { where: (rb) => shouldCheckReadbackNow(stateByTarget[rb.target]!) });
  if (e1Decision.decision !== 'evaluate-normally' || e1Retry.retry.length !== 1 || e1Fail.incidents.length !== 1) {
    return fail('edge E1 outside hold condition diverged from normal baseline incident path', JSON.stringify({ e1Decision, e1Retry, e1Fail }));
  }

  return {
    seed,
    heldMetCount: endCheck.met.length,
    heldIncidents: 0,
    foldedCount: repeats.length,
    foldedRepeats: repeats[0]!.count,
    crownEscalations24h: tickAfterClose.climbed.length,
    e1BaselineIncident: e1Fail.incidents.length,
  };
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const rows: Record<string, unknown>[] = [];
  for (let k = 0; k < 5; k++) {
    const seed = ctx.seed + k;
    const dir = join(ctx.universeRoot, `s${seed}`);
    rmSync(dir, { recursive: true, force: true });
    const out = await runSeed(dir, seed);
    if ('ok' in out && out.ok === false) return out as SimWorldScenarioOutcome;
    rows.push(out as Record<string, unknown>);
  }
  ctx.recorder.event('readback-busy-hand-false-incident', { rows });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'READBACK-BUSY-HAND-FALSE-INCIDENT',
    title: 'Held mail for a hand with WIP mid-turn or coordinator <=N unread waits for turn boundary with no incident',
    run,
  },
];
