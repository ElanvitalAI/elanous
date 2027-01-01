// kit/fleet-conductor/doctor-triage — the fleet's failures as RUN-DOCTOR's subjects (RUN-DOCTOR-HEALS-THE-FLEET, CEO 2026-12-23).
//
// S: 12-23 149 fleet goals failed; 28 came back and 71 lay as cards. C: RUN-DOCTOR read only red pull requests and mailed their unknown
// causes to seats that never answered (119 of 189 acts). Q: who gives a failed goal its next try? A: the conductor first (its own retries
// and splits); what it gave up is RUN-DOCTOR's: the cause the harvest named has one of the six ways (`way` in fleet-failure-causes.yaml).
// 세 얼굴: 관측 = fleetFailures (failed · came back · open, with cause and way) / 판단 근거 = the cause's row /
//          수복과 인계 = one write into the conductor's goal queue · the same cause twice on one goal = one repair goal for that cause.
import { recordedSources, recordFailure } from '../failure-inbox/index.js';
import { givesNoPr } from './no-pr-goals.js';

/** The conductor already records missing envelopes as lost per goal. Count those confirmed
 * endings in the shared inbox, once per batch and goal even across restarts or concurrent walks. */
export function recordLostOutcomes(batches: Readonly<Record<string, BatchRow>>, root: string, now: number): number {
  let lost = 0;
  // Every pass meets every lost body of the ledger again. Each once-only report reads the whole inbox under its lock: 392 of them took 17 s per pass (12-29).
  const seen = recordedSources(root, 'RUN-DOCTOR', 'watch-diff:lost');
  for (const [batchId, batch] of Object.entries(batches)) {
    if (batch.state === 'placed' || !Array.isArray(batch.outcomes)) continue;
    for (const row of batch.outcomes) {
      if (row.class !== 'lost' || !row.goal || !batch.goals.includes(row.goal)) continue;
      const source = `watch-diff:lost:${encodeURIComponent(batchId)}:${encodeURIComponent(row.goal)}`;
      if (seen.has(source)) { lost++; continue; }
      const reason = row.reason?.trim() ?? '';
      const ref = `watch-diff:lost-reason:${encodeURIComponent(reason)}`;
      recordFailure('Ended work has no report', { kind: 'loop', by: 'RUN-DOCTOR', ref, source,
        signature: 'watch-diff:lost', evidence: `${batchId}/${row.goal} on ${batch.host}: ${reason || '(no reason)'}` }, root, now, 'once');
      lost++;
    }
  }
  return lost;
}

import { causeOf, FINE, loadCausePolicy, UNNAMED, type Way } from './failure-causes.js';
import type { BatchRow, GoalRow } from './graph-nodes.js';

export interface FleetFailure {
  readonly goal: string; readonly version: string; readonly batch: string; readonly host: string; readonly at: number;
  readonly cause: string; readonly way: Way | null; readonly action: string; readonly reason: string;
  /** Only an unanswered autopsy question can receive an explicit unknown answer. */ readonly unknown?: true;
  /** The body answered and HQ cannot take the answer: no ended row, so nothing else here would ever name it. */ readonly notTaken?: true;
  /** how often this goal ended with this cause in the window, the conductor's own tries included */ readonly times: number;
  /** what RUN-DOCTOR did for this goal before */ readonly before: readonly { readonly cause: string; readonly way: string }[];
  /** The start-limit hold is actionable even when the outcome has no named cause. */ readonly startLimit?: true;
}
export interface FleetReading { readonly open: readonly FleetFailure[]; readonly settled: number; readonly recovered: number }

/** `waitMs`: how long a card belongs to the conductor's own retries before it is RUN-DOCTOR's · `settleMs`: how old a failure is counted. */
export function fleetFailures(goals: Readonly<Record<string, GoalRow>>, batches: Readonly<Record<string, BatchRow>>, o: { readonly now: number; readonly windowMs: number; readonly settleMs: number; readonly waitMs: number;
  /** goals with a write the conductor has not taken yet */ readonly waiting?: ReadonlySet<string> }): FleetReading {
  const rows = Object.values(batches).flatMap(b => {
    const at = Date.parse(b.finishedAt ?? b.at);
    return at >= o.now - o.windowMs ? (b.outcomes ?? []).filter(o => !givesNoPr(o.goal)).map(row => ({ b, row, at })) : [];
  }).sort((a, b) => a.at - b.at);
  const first = new Map<string, number>(), back = new Set<string>(), last = new Map<string, typeof rows[number]>();
  for (const x of rows) {
    if (FINE.includes(x.row.class)) { if (first.has(x.row.goal)) back.add(x.row.goal); }
    else { if (!first.has(x.row.goal)) first.set(x.row.goal, x.at); last.set(x.row.goal, x); back.delete(x.row.goal); } // it failed again after it came back
  }
  // done = its work came in another way · a goal with no row was taken back or split: neither failed for good nor came back
  for (const id of first.keys()) if (goals[id]?.status === 'done') back.add(id);
  const settled = [...first].filter(([id, at]) => goals[id] && o.now - at >= o.settleMs).map(([id]) => id);
  const policy = loadCausePolicy();
  const ways = new Map(policy.causes.map(c => [c.cause, c.way ?? null] as const)).set(UNNAMED, 'again');
  // Old outcomes keep their original evidence. New policy can name one without rewriting history;
  // no matching rule still means unknown, never a diagnosis invented from an empty answer.
  const diagnosis = (row: NonNullable<BatchRow['outcomes']>[number]) =>
    !row.cause || row.cause === UNNAMED ? causeOf(row, policy) : { cause: row.cause, action: row.action ?? '' };
  const open = [...last].flatMap(([id, x]): FleetFailure[] => {
    const g = goals[id];
    if (g?.status !== 'carded' || g.route !== 'goal' || g.batch !== x.b.id || g.pr || o.waiting?.has(id) || o.now - Date.parse(g.progressAt ?? x.b.finishedAt ?? x.b.at) < o.waitMs) return [];
    const { cause, action } = diagnosis(x.row);
    return [{ goal: id, version: g.version, batch: x.b.id, host: x.b.host, at: x.at, cause, way: ways.get(cause) ?? null,
      action, reason: x.row.reason, times: rows.filter(r => r.row.goal === id && !FINE.includes(r.row.class) && diagnosis(r.row).cause === cause).length, before: g.doctored ?? [] }];
  });
  // An autopsy wait is a request to the doctor, not a card and not necessarily inside the batch window.
  for (const g of Object.values(goals)) {
    if (g.status !== 'autopsy' || g.wait?.code !== 'cause-unnamed' || o.waiting?.has(g.id)) continue;
    const b = g.batch ? batches[g.batch] : undefined;
    const row = b?.outcomes?.filter(r => r.goal === g.id && !FINE.includes(r.class)).at(-1);
    const { cause, action } = row ? diagnosis(row) : { cause: UNNAMED, action: '' };
    open.push({ goal: g.id, version: g.version, batch: g.batch ?? '', host: b?.host ?? g.host ?? '',
      at: Date.parse(g.wait.since), cause, way: cause === UNNAMED ? null : ways.get(cause) ?? null, ...(cause === UNNAMED ? { unknown: true as const } : {}),
      action, reason: row?.reason ?? g.summary ?? '', times: 1, before: g.doctored ?? [] });
  }
  // A goal that started too often waits for its cause (start-limit.ts). An unnamed outcome stays unknown:
  // preserve the observed count, but mark this hold so RUN-DOCTOR can escalate it without calling it a shared cause.
  for (const g of Object.values(goals)) {
    if (g.status !== 'verified' || g.wait?.code !== 'again-cause' || o.waiting?.has(g.id)) continue;
    const mine = rows.filter(r => r.row.goal === g.id && !FINE.includes(r.row.class)), x = mine.at(-1);
    if (!x) continue;
    const { cause, action } = diagnosis(x.row), times = mine.filter(r => diagnosis(r.row).cause === cause).length;
    open.push({ goal: g.id, version: g.version, batch: g.batch ?? '', host: x.b.host, at: x.at, cause, way: cause === UNNAMED ? null : ways.get(cause) ?? null, action, reason: x.row.reason,
      times, ...(cause === UNNAMED ? { startLimit: true as const } : {}), before: g.doctored ?? [] });
  }
  // A body that runs has no such mark, however long and quiet it is: only its own answer sets it.
  for (const b of Object.values(batches)) {
    const at = b.state === 'placed' && b.splitPending ? Date.parse(b.splitPendingAt ?? '') : NaN;
    if (!(o.now - at >= o.waitMs)) continue;
    for (const g of b.goals.map(id => goals[id])) if (g?.status === 'placed' && g.batch === b.id) open.push({ goal: g.id, version: g.version, batch: b.id, host: b.host, at,
      cause: 'answer-not-taken', way: null, notTaken: true, action: 'HQ takes the answer or ends the goal with its reason', reason: g.summary ?? '', times: 1, before: g.doctored ?? [] });
  }
  return { open, settled: settled.length, recovered: settled.filter(id => back.has(id)).length };
}
