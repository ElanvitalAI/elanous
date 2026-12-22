// kit/stage-capacity/levers — HAND-UTILIZATION-KPI-DSP-RUNDOCTOR · REVIEW-THROUGHPUT-KPI (0.4.19 · 대표 12-18 13:0x «노는 손 9 인데 DSP·
// RUN-DOCTOR 둘 다 초록»): the own levers an organ pulls when its stage-capacity KPI is breached (self-breach door · kit/elan-organ/
// self-breach-act — same contract: authority owner ⊕ hourly cap ⊕ undo snapshot ⊕ settle verify ⊕ escalate when none left).
//   idle-hand-claim-for (DSP · authority assign)  — the idle-with-work seats of the table → the one claim-for door (eln work next for
//                                                   that hand · shared wake ledger) ⊕ one mail · undo = unclaim <cell>@<seat>
//   assigner-relaunch  (RUN-DOCTOR · relaunch)     — hands idle with work and the assigner did not pair them → re-fire the loop of the
//                                                   hands stage owner (liaison-map A · trigger registry requestFire) · undo = nothing
//   reviewer-swap      (REVIEW-LOOP)               — the existing rx-levers body (fromRxLever) — registered in self-breach-act.ts
//   review-queued-refire (REVIEW-LOOP · reviewer-swap) — 대표 12-18 13:5x «리뷰 요청 안 하는 것 자체가 오류» (#47568: queued 14h+, 0 runs —
//                                                   its key held at same_head_run_max): the oldest queued PRs of the table → one more run
//                                                   on that key (headRuns n → max − 1) ⊕ its last picked reviewer out for the cool window
//                                                   (never the last reviewer standing) · under the review-loop state lock · undo = the
//                                                   snapshot of headRuns ⊕ overload before the pull
// The seats come from the latest table (aux.idle_with_work_seats) — the same reading the KPI was breached on.
import type { SelfLever } from '../elan-organ/self-breach-act.js';
import type { StageTable } from './index.js';

export interface ClaimForPorts {
  table(now: Date): StageTable | null;
  claimFor(seat: string, now: Date): { ok: true; cell: string; line: string } | { ok: false; line: string };
  post(key: string, to: string, body: string): number | string | null;
  wake?(seat: string, cell: string, mailId: number): Promise<string> | string;
  /** per pull at most this many seats (policy · stage-capacity.yaml levers.idle_claim_max_per_pull) */
  readonly maxPerPull: number;
}

export function idleHandClaimForLever(ports: ClaimForPorts): SelfLever {
  return {
    snapshot: () => ({ seats: [...((ports.table(new Date())?.aux.idle_with_work_seats as readonly string[] | undefined) ?? [])] }),
    pull: ({ now, flow, actor }) => {
      const t = ports.table(now);
      const seats = [...((t?.aux.idle_with_work_seats as readonly string[] | undefined) ?? [])];
      if (!seats.length) return { ok: false, why: `${flow.kpi} ${flow.value} breached but the table names no idle-with-work seat (stale or unmeasured)` };
      const done: string[] = []; const refused: string[] = [];
      for (const seat of seats.slice(0, ports.maxPerPull)) {
        const c = ports.claimFor(seat, now);
        if (!c.ok) { refused.push(`${seat}: ${c.line.slice(0, 80)}`); continue; }
        const id = ports.post(`stage-capacity-claim:${c.cell}:${seat}`, seat,
          `[${actor} · 노는 손 재배정 · 단계 용량] ${c.cell} 를 네 이름으로 잡았다 — ${flow.kpi} ${flow.value}(목표 ${flow.dir === 'at_most' ? '≤' : '≥'} ${flow.target}). 지금 시작: eln release checklist evidence ${c.cell} --json · 못 하면 eln work block ${c.cell}`);
        if (typeof id === 'number' && ports.wake) void Promise.resolve(ports.wake(seat, c.cell, id)).catch(() => undefined);
        done.push(`${c.cell}@${seat}`);
      }
      return done.length
        ? { ok: true, why: `claim-for ${done.join(', ')}${refused.length ? ` · refused ${refused.join(' | ')}` : ''} · undo: unclaim <cell>@<seat>` }
        : { ok: false, why: `no idle seat could be claimed for: ${refused.join(' | ')}` };
    },
  };
}

export interface AssignerRelaunchPorts {
  table(now: Date): StageTable | null;
  loopIdOf(address: string): string | null;
  fire(graphId: string, reason: string, now: Date): { ok: boolean; line: string };
}

export function assignerRelaunchLever(ports: AssignerRelaunchPorts): SelfLever {
  return {
    pull: ({ now, flow, actor }) => {
      const owner = ports.table(now)?.stages.find(s => s.id === 'hands')?.owner;
      if (!owner) return { ok: false, why: 'no fresh stage table — the hands stage owner is unknown' };
      const id = ports.loopIdOf(owner);
      if (!id) return { ok: false, why: `${owner} (hands stage owner) is not a loop agent — nothing to relaunch` };
      const r = ports.fire(`${id}-agent`, `${actor} ${flow.kpi} ${flow.value} (target ${flow.dir === 'at_most' ? '≤' : '≥'} ${flow.target}) — hands idle with work · re-fire the assigner`, now);
      return r.ok ? { ok: true, why: `${owner} loop re-fired (${id}-agent · ${r.line})` } : { ok: false, why: `${id}-agent re-fire refused: ${r.line}` };
    },
  };
}

export interface QueuedRefireState { overload: Record<string, { streak: number; lastAt: string; swap?: true }>; headRuns?: Record<string, { n: number; at: string }>; picks: ReadonlyArray<{ at: string; pr: number; reviewer: string }> }
export interface QueuedRefirePorts {
  table(now: Date): StageTable | null;
  read(): QueuedRefireState | null;
  write(s: QueuedRefireState): boolean;
  policy(): { sameHeadRunMax: number; streakMax: number } | null;
  reviewers: readonly string[];
  /** Reviewers with work that answered within a day; absent = all of `reviewers`. */
  usable?(now: Date): readonly string[];
  /** Overload answers in the hour per reviewer · null = unreadable (then nobody is taken out). Absent = pure tests only. */
  overloads?(sinceMs: number): ReadonlyMap<string, number> | null;
  locked?<T>(fn: () => T): T;
  /** PRs per pull (stage-capacity.yaml levers.review_refire_max_per_pull) */
  readonly maxPerPull: number;
}

/** The table's oldest queued review subjects ("<pr>@<head12>:<age>m") → PR numbers, oldest first. */
export const queuedPrs = (t: StageTable | null): number[] =>
  [...new Set(((t?.aux.review_queued_oldest as readonly string[] | undefined) ?? []).map(x => Number(x.split('@')[0])).filter(n => Number.isInteger(n) && n > 0))];

export function reviewQueuedRefireLever(ports: QueuedRefirePorts): SelfLever {
  const pull = (now: Date, flow: { kpi: string; value: number | null; target: number }): { ok: boolean; why: string } => {
    const prs = queuedPrs(ports.table(now)).slice(0, ports.maxPerPull);
    if (!prs.length) return { ok: false, why: `${flow.kpi} ${flow.value} breached but the table names no queued review PR` };
    const pol = ports.policy(); if (!pol) return { ok: false, why: 'review-loop policies unreadable (same_head_run_max · overload_streak_max)' };
    const s = ports.read(); if (!s) return { ok: false, why: 'review-loop state unreadable' };
    const done: string[] = []; const nowIso = now.toISOString();
    const out = (r: string) => (s.overload[r]?.streak ?? 0) >= pol.streakMax;
    // An old queue is no proof against the reviewer picked last: it goes out only when its provider answered with an overload.
    const usable = ports.usable?.(now) ?? ports.reviewers, overloads = ports.overloads?.(now.getTime() - 3_600_000);
    const blamed = (r: string) => !ports.overloads || (overloads?.get(r) ?? 0) > 0;
    for (const pr of prs) {
      const keys = Object.keys(s.headRuns ?? {}).filter(k => k.startsWith(`${pr}@`));
      const reopened = keys.filter(k => s.headRuns![k]!.n >= pol.sameHeadRunMax);
      for (const k of reopened) s.headRuns![k] = { n: pol.sameHeadRunMax - 1, at: nowIso };
      const last = s.picks.filter(p => p.pr === pr).at(-1)?.reviewer;
      const left = usable.filter(r => r !== last && !out(r));
      let swapped = '';
      if (last && left.length && !out(last) && blamed(last)) { s.overload[last] = { streak: pol.streakMax, lastAt: nowIso, swap: true }; swapped = ` · ${last} out → ${left.join('/')}`; }
      if (reopened.length || swapped) done.push(`#${pr}${reopened.length ? ` reopened ${reopened.length} key(s)` : ''}${swapped}`);
    }
    if (!done.length) return { ok: false, why: `queued PRs ${prs.map(p => `#${p}`).join(' ')}: no held key and no reviewer to swap — the queue is not the review loop's (request / dispatch)` };
    if (!ports.write(s)) return { ok: false, why: 'review-loop state write failed' };
    return { ok: true, why: `re-fire with another reviewer: ${done.join(' · ')} · subject ${prs.map(p => `#${p}`).join(' ')}` };
  };
  return {
    snapshot: () => { const s = ports.read(); return s ? { headRuns: s.headRuns ?? {}, overload: s.overload } : null; },
    pull: ({ now, flow }) => {
      if (!ports.locked) return pull(now, flow);
      try { return ports.locked(() => pull(now, flow)); }
      catch (e) { return { ok: false, why: `review-loop state lock: ${(e instanceof Error ? e.message : String(e)).slice(0, 120)} — no re-fire (next pull retries)` }; }
    },
  };
}

// ── live ports ───────────────────────────────────────────────────────────────────────────────────────────────────────────────
const tableOf = (stateRoot: string) => (now: Date) => (require('./live.js') as typeof import('./live.js')).readLatestTable(stateRoot, now.getTime(), 30); // not-policy: = stageFlowRead freshness

export function liveIdleHandClaimFor(stateRoot: string): SelfLever {
  const { liveDeps } = require('../../loop-agent/bodies/hand-steward.js') as typeof import('../../loop-agent/bodies/hand-steward.js');
  const { loadStageCapacityLevers } = require('./live.js') as typeof import('./live.js');
  const deps = liveDeps(stateRoot);
  return idleHandClaimForLever({
    table: tableOf(stateRoot), maxPerPull: loadStageCapacityLevers().idleClaimMaxPerPull,
    claimFor: (seat, now) => deps.claimFor ? deps.claimFor(seat, now) : { ok: false, line: 'no claim-for door in this world' },
    post: (key, to, body) => deps.post(key, to, body),
    ...(deps.wakeClaimed ? { wake: deps.wakeClaimed } : {}),
  });
}

export function liveAssignerRelaunch(stateRoot: string): SelfLever {
  const { liveRelaunchPorts } = require('../elan-organ/rx-levers-bodies.js') as typeof import('../elan-organ/rx-levers-bodies.js');
  const p = liveRelaunchPorts(stateRoot);
  return assignerRelaunchLever({ table: tableOf(stateRoot), loopIdOf: p.loopIdOf, fire: p.fire });
}

export function liveReviewQueuedRefire(stateRoot: string, facts?: Parameters<typeof import('../elan-organ/rx-levers-bodies.js').liveReviewSwapPorts>[1], table = tableOf(stateRoot)): SelfLever {
  const b = require('../elan-organ/rx-levers-bodies.js') as typeof import('../elan-organ/rx-levers-bodies.js');
  const { loadStageCapacityLevers } = require('./live.js') as typeof import('./live.js');
  const swap = b.liveReviewSwapPorts(stateRoot, facts);
  return reviewQueuedRefireLever({
    table, maxPerPull: loadStageCapacityLevers().reviewRefireMaxPerPull, reviewers: swap.reviewers, ...(swap.usable ? { usable: swap.usable } : {}), ...(swap.overloads ? { overloads: swap.overloads } : {}),
    read: () => swap.read(), write: (s) => swap.write(s as Parameters<typeof swap.write>[0]), ...(swap.locked ? { locked: swap.locked } : {}),
    policy: () => {
      try {
        const { parse } = require('yaml') as typeof import('yaml');
        const { readFileSync } = require('node:fs') as typeof import('node:fs');
        const { join } = require('node:path') as typeof import('node:path');
        const p = (parse(readFileSync(join(import.meta.dir, '../../../graphs/loop-agents/review-loop/agent.yaml'), 'utf8')) as { policies?: Record<string, unknown> }).policies ?? {};
        return typeof p.same_head_run_max === 'number' && typeof p.overload_streak_max === 'number' ? { sameHeadRunMax: p.same_head_run_max, streakMax: p.overload_streak_max } : null;
      } catch { return null; }
    },
  });
}
