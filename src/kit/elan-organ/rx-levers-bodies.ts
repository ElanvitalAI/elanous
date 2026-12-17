// kit/elan-organ/rx-levers-bodies — TC-RX-LEVERS (slice 2 of «TC 처방 → 하위 조율자 행동 → verify» · 내부 문서 `TC-SUPER-ELAN`
// §4.9 · 대표 12-17 «TC 는 서브 조율자를 거느리므로 설계가 잘되어야 · 시뮬레이션 월드에서 엣지 시나리오까지»).
// S: slice 1 (#47330) wired one lever (JUDGE-BUTLER judge-evidence-rerequest); TRAIN-MANAGER · REVIEW-LOOP · RUN-DOCTOR rows were handed
//    up «lever not wired» — every TC row to them ended at COS.
// C: each of the three already owns a door for its cause — the repair lane's event entrance (repair-wake.json · TRAIN-MANAGER is the
//    lane's A), the review loop's overload exclusion (review-loop.json `overload` · its own «overload ×N → the other half» rule), the
//    trigger registry's re-fire (requestFire · the one door every waker uses). Nobody pulled them on a TC row.
// A: one lever per sub = ONE pull of that existing door for one row, chosen on the sub's own facts (never a second judge):
//    land-repair-lane (TRAIN-MANAGER · land-queue-jam · subcoord-idle) — the churn-refused heads of the last hour on their CURRENT head
//      that the lane has not taken since its wake (no repair row after it) and that are not off the land line (unrepairable ·
//      needs-rebuild · vanished · rework · r1 m0: the PR's newest verdict a hold — draft · queue drop · [hold] · review/security — or a
//      security-finding refusal) → (re)written into repair-wake.json (the wake already there is pruned of the same heads), oldest first (a changed file = the landing-repair trigger
//      fires · the run puts them first). Nothing to wake → fails with the hour's top refusal classes (the jam is not the lane's).
//    reviewer-swap (REVIEW-LOOP · review-held · subcoord-idle) — the reviewer with the most no-result runs in the hour (headRuns ⊕ picks)
//      is put out for overload_cool_min (its own overload rule · streak = overload_streak_max) so the next pick takes the other half.
//      Never the last reviewer standing · no reviewer failure in the hour → fails (the held waits are cap / new-diff holds).
//    relaunch (RUN-DOCTOR · subcoord-stalled) — the silent sub's loop trigger (`<id>-agent`) is re-fired through the registry. A row
//      that names no loop (hands-stalled · the stage count names no seat) fails with that reason.
// 세 얼굴: 관측 = <state>/elan/rx-levers/<ACTOR>.jsonl (each pull · its why) ⊕ the door's own state (repair-wake.json · review-loop.json ·
//   the registry fire row) / 판단 근거 = the sub's own facts (land ledger ⊕ repair rows · review-loop state ⊕ its policies · the row's
//   kpi `subcoord_silent:<SUB>`) / 수복과 인계 = the pull → closeRx done → the TC sweep verifies on the row's KPI · a failed pull →
//   the hook hands the row up (COS → OP) with the reason.
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Lever } from './rx-sub-hook.js';

const MIN_MS = 60_000; // not-policy: unit conversion
const HOUR_MS = 60 * MIN_MS; // not-policy: «the last hour» = the TC row's own hour (tc-stage-jam per_stage_hour_max window)
const LIST_MAX = 10; // not-policy: one pull names at most this many heads (the rest ride the next pull)

// ── land-repair-lane (TRAIN-MANAGER) ────────────────────────────────────────────────────────────────────────────────────────────

export interface LandRow { readonly at: string; readonly pr: number; readonly head: string; readonly event: string; readonly action?: string; readonly cls?: string; readonly synthetic?: boolean; readonly persist?: boolean }
export interface RepairFact { readonly at: string; readonly pr: number; readonly head: string }
export interface WakeEntry { readonly pr: number; readonly head: string; readonly at: string; readonly freshness?: true }
export interface LandRepairPorts {
  ledger(): readonly LandRow[];
  repairRows(): readonly RepairFact[];
  /** `${pr}@${head}` → why off the land line (the lane will not take it) */
  excluded(): ReadonlyMap<string, string>;
  wake(): readonly WakeEntry[];
  writeWake(entries: readonly WakeEntry[]): void;
  churnClasses: readonly string[];
}

/** Pure: the heads to (re)wake and the hour's refusal classes. */
export function landRepairPlan(p: Pick<LandRepairPorts, 'churnClasses'> & { ledger: readonly LandRow[]; repairs: readonly RepairFact[]; excluded: ReadonlyMap<string, string>; wake: readonly WakeEntry[] }, nowMs: number):
  { heads: Array<{ pr: number; head: string; since: string; again: boolean }>; classes: Array<[string, number]>; skipped: { excluded: number; taken: number; held: number }; prune: string[] } {
  const rows = p.ledger.filter(r => !r.synthetic && !r.persist);
  const current = new Map<number, string>(); const landed = new Set<number>();
  // r1 m0: the PR's newest verdict row (decision · refused) — a hold (GitHub draft · queue drop · [hold] · review / security hold) or a
  // security-finding refusal puts that head off the land line for the lane too: never (re)woken · and pruned from the wake already there
  const verdict = new Map<number, LandRow>();
  for (const r of rows) {
    current.set(r.pr, r.head); if (r.event === 'landed') landed.add(r.pr);
    if (r.event === 'decision' || r.event === 'refused') verdict.set(r.pr, r);
  }
  const heldOff = (pr: number, head: string): boolean => {
    const v = verdict.get(pr);
    return !!v && v.head === head && (v.action === 'hold' || v.cls === 'held' || v.cls === 'security-finding');
  };
  const hour = rows.filter(r => r.event === 'refused' && nowMs - Date.parse(r.at) < HOUR_MS && Date.parse(r.at) <= nowMs);
  const classes = new Map<string, number>();
  for (const r of hour) classes.set(r.cls ?? 'unclassified', (classes.get(r.cls ?? 'unclassified') ?? 0) + 1);
  const first = new Map<string, { pr: number; head: string; since: string }>();
  for (const r of hour) {
    if (!r.cls || !p.churnClasses.includes(r.cls) || landed.has(r.pr) || current.get(r.pr) !== r.head) continue;
    const k = `${r.pr}@${r.head}`;
    if (!first.has(k) || Date.parse(r.at) < Date.parse(first.get(k)!.since)) first.set(k, { pr: r.pr, head: r.head, since: r.at });
  }
  const wakeAt = new Map<string, string>(p.wake.map(w => [`${w.pr}@${w.head}`, w.at]));
  let excluded = 0; let taken = 0; let held = 0;
  const heads: Array<{ pr: number; head: string; since: string; again: boolean }> = [];
  for (const [k, h] of first) {
    if (p.excluded.has(k)) { excluded += 1; continue; }
    if (heldOff(h.pr, h.head)) { held += 1; continue; }
    const woke = wakeAt.get(k);
    // the lane already took this head after its wake (a repair row of any result on it) — its outcome is the lane's, not a re-wake
    if (p.repairs.some(r => r.pr === h.pr && r.head === h.head && Date.parse(r.at) >= Date.parse(woke ?? h.since))) { taken += 1; continue; }
    heads.push({ ...h, again: woke !== undefined });
  }
  heads.sort((a, b) => Date.parse(a.since) - Date.parse(b.since) || a.pr - b.pr);
  // the wake already there: a landed PR · an old head · an excluded or held head leaves it (the lane must not take what the land line dropped)
  const prune = p.wake.filter(w => landed.has(w.pr) || (current.has(w.pr) && current.get(w.pr) !== w.head) || p.excluded.has(`${w.pr}@${w.head}`) || heldOff(w.pr, w.head)).map(w => `${w.pr}@${w.head}`);
  return { heads, classes: [...classes].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])), skipped: { excluded, taken, held }, prune };
}

export function landRepairLaneLever(ports: LandRepairPorts): Lever {
  return (_rx, now) => {
    const plan = landRepairPlan({ churnClasses: ports.churnClasses, ledger: ports.ledger(), repairs: ports.repairRows(), excluded: ports.excluded(), wake: ports.wake() }, now.getTime());
    const top = plan.classes.slice(0, 3).map(([c, n]) => `${c} ${n}`).join(' · ') || 'none';
    const pruned = new Set(plan.prune);
    const kept = ports.wake().filter(w => !pruned.has(`${w.pr}@${w.head}`));
    const prunedNote = pruned.size ? ` · pruned from the wake ${[...pruned].map(k => `#${k.split('@')[0]}`).join(', ')}` : '';
    if (!plan.heads.length) {
      if (pruned.size) ports.writeWake(kept);
      return { ok: false, why: `nothing for the repair lane — churn heads in the hour: excluded ${plan.skipped.excluded} · held ${plan.skipped.held} · already taken ${plan.skipped.taken} · refusals in the hour: ${top} (the jam is not the lane's)${prunedNote}` };
    }
    const pick = plan.heads.slice(0, LIST_MAX);
    const at = now.toISOString();
    const keep = kept.filter(w => !pick.some(h => h.pr === w.pr));
    ports.writeWake([...keep, ...pick.map(h => ({ pr: h.pr, head: h.head, at }))]);
    return { ok: true, why: `repair lane woken for ${pick.length} head(s) (${pick.map(h => `#${h.pr}${h.again ? ' again' : ''}`).join(', ')}${plan.heads.length > pick.length ? ' …' : ''}) · refusals in the hour: ${top}${prunedNote}` };
  };
}

export function liveLandRepairPorts(stateRoot: string): LandRepairPorts {
  const rl = require('../smart-merge/repair-lane.js') as typeof import('../smart-merge/repair-lane.js');
  const lg = require('../../land-graph/land-graph.js') as typeof import('../../land-graph/land-graph.js');
  const { CHURN_REFUSALS } = require('../../land-graph/lane-order.js') as typeof import('../../land-graph/lane-order.js');
  return {
    churnClasses: CHURN_REFUSALS,
    ledger: () => lg.readLedger(stateRoot),
    repairRows: () => rl.readRepairRows(stateRoot).filter(r => !r.synthetic),
    excluded: () => new Map([...rl.readExcludedRepairHeads(stateRoot)].map(([k, e]) => [k, e.why] as const)),
    wake: () => rl.readRepairWake(stateRoot)?.prs ?? [],
    writeWake: (entries) => {
      // the lane's own file and format (repair-lane.ts noteRepairWake) — atomic · the landing-repair trigger fires on the change
      const path = rl.repairWakePath(stateRoot);
      const { mkdirSync } = require('node:fs') as typeof import('node:fs');
      mkdirSync(join(path, '..'), { recursive: true });
      const tmp = `${path}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify({ at: entries.at(-1)?.at ?? new Date().toISOString(), prs: entries.slice(-50) })); renameSync(tmp, path);
    },
  };
}

// ── reviewer-swap (REVIEW-LOOP) ─────────────────────────────────────────────────────────────────────────────────────────────────

export interface ReviewSwapState { overload: Record<string, { streak: number; lastAt: string }>; headRuns?: Record<string, { n: number; at: string }>; picks: ReadonlyArray<{ at: string; pr: number; reviewer: string }> }
export interface ReviewSwapPorts {
  read(): ReviewSwapState | null;
  write(s: ReviewSwapState): boolean;
  /** overload_streak_max · overload_cool_min — the loop's own agent.yaml policies */
  policy(): { streakMax: number; coolMin: number } | null;
  reviewers: readonly string[];
  /** #47535 r1b must 1: the read → decide → write as ONE critical section under the review-loop state lock (withReviewLoopStateLock —
   *  the lock every review-loop writer holds) · throws when the lock stays busy · absent = no lock (pure tests only) */
  locked?<T>(fn: () => T): T;
}

/** Pure: no-result runs in the hour per reviewer (the run key's PR → the newest pick of that PR at or before the run). */
export function noResultByReviewer(s: ReviewSwapState, nowMs: number): Map<string, number> {
  const out = new Map<string, number>();
  for (const [key, v] of Object.entries(s.headRuns ?? {})) {
    const at = Date.parse(v.at);
    if (!Number.isFinite(at) || nowMs - at >= HOUR_MS || v.n < 1) continue;
    const pr = Number(key.split('@')[0]);
    const pick = s.picks.filter(p => p.pr === pr && Date.parse(p.at) <= at).at(-1);
    if (pick) out.set(pick.reviewer, (out.get(pick.reviewer) ?? 0) + v.n);
  }
  return out;
}

export function reviewerSwapLever(ports: ReviewSwapPorts): Lever {
  const pull = reviewerSwapPull(ports);
  return (rx, now) => {
    if (!ports.locked) return pull(rx, now);
    try { return ports.locked(() => pull(rx, now)); }
    catch (e) { return { ok: false, why: `review-loop state lock: ${(e instanceof Error ? e.message : String(e)).slice(0, 120)} — no swap (next pull retries)` }; }
  };
}

function reviewerSwapPull(ports: ReviewSwapPorts): Lever {
  return (_rx, now) => {
    const pol = ports.policy();
    if (!pol) return { ok: false, why: 'review-loop policies unreadable (overload_streak_max · overload_cool_min)' };
    const s = ports.read();
    if (!s) return { ok: false, why: 'review-loop state unreadable' };
    const nowMs = now.getTime();
    const outNow = (r: string) => { const v = s.overload[r]; return !!v && v.streak >= pol.streakMax && nowMs - Date.parse(v.lastAt) < pol.coolMin * MIN_MS; };
    const counts = [...noResultByReviewer(s, nowMs)].filter(([r]) => !outNow(r)).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    if (!counts.length) return { ok: false, why: 'no reviewer failed in the hour — the held waits are cap / new-diff holds, not a reviewer (no swap)' };
    const [who, n] = counts[0]!;
    const left = ports.reviewers.filter(r => r !== who && !outNow(r));
    if (!left.length) return { ok: false, why: `${who} failed ${n}× in the hour but it is the last reviewer standing — no swap target` };
    s.overload[who] = { streak: Math.max(s.overload[who]?.streak ?? 0, pol.streakMax), lastAt: now.toISOString() };
    if (!ports.write(s)) return { ok: false, why: 'review-loop state write failed' };
    return { ok: true, why: `${who} out for ${pol.coolMin} min (${n} no-result run(s) in the hour) → the next pick takes ${left.join(' / ')}` };
  };
}

export function liveReviewSwapPorts(stateRoot: string): ReviewSwapPorts {
  const rl = require('../review-loop/index.js') as typeof import('../review-loop/index.js');
  const { REVIEWERS } = require('../review-mix/index.js') as typeof import('../review-mix/index.js');
  const home = join(stateRoot, 'loop-agents', 'review-loop');
  return {
    reviewers: REVIEWERS,
    read: () => { try { JSON.parse(readFileSync(rl.reviewLoopStatePath(home), 'utf8')); return rl.readReviewLoopState(home); } catch { return null; } },
    write: (s) => rl.writeReviewLoopState(home, s as ReturnType<typeof rl.readReviewLoopState>),
    locked: (fn) => rl.withReviewLoopStateLock(home, fn),
    policy: () => {
      try {
        const { parse } = require('yaml') as typeof import('yaml');
        const p = (parse(readFileSync(join(import.meta.dir, '../../../graphs/loop-agents/review-loop/agent.yaml'), 'utf8')) as { policies?: Record<string, unknown> }).policies ?? {};
        const streakMax = p.overload_streak_max; const coolMin = p.overload_cool_min;
        return typeof streakMax === 'number' && typeof coolMin === 'number' ? { streakMax, coolMin } : null;
      } catch { return null; }
    },
  };
}

// ── relaunch (RUN-DOCTOR) ───────────────────────────────────────────────────────────────────────────────────────────────────────

export interface RelaunchPorts {
  /** address → loop agent id (liaison loop-agent facts) · null = not a loop */
  loopIdOf(address: string): string | null;
  /** the registry re-fire (requestFire) · ok = queued for the registry's next tick */
  fire(graphId: string, reason: string, now: Date): { ok: boolean; line: string };
}

export function relaunchLever(ports: RelaunchPorts): Lever {
  return (rx, now) => {
    const m = /^subcoord_silent:([A-Z][A-Z0-9-]*)$/u.exec(rx.kpi);
    if (!m) return { ok: false, why: `${rx.kpi}: the row names no loop to relaunch (the hand-stall ladder of this body owns stalled hands)` };
    const id = ports.loopIdOf(m[1]!);
    if (!id) return { ok: false, why: `${m[1]} is not a loop agent here — nothing to relaunch` };
    const r = ports.fire(`${id}-agent`, `TC Rx ${rx.id} — ${m[1]} silent (relaunch)`, now);
    return r.ok ? { ok: true, why: `${m[1]} loop re-fired (${id}-agent · ${r.line})` } : { ok: false, why: `${id}-agent re-fire refused: ${r.line}` };
  };
}

export function liveRelaunchPorts(stateRoot: string): RelaunchPorts {
  return {
    loopIdOf: (address) => {
      const { readLoopAgentFacts } = require('../liaison/index.js') as typeof import('../liaison/index.js');
      return readLoopAgentFacts().find(a => a.address?.toUpperCase() === address.toUpperCase())?.id ?? null;
    },
    fire: (graphId, reason, now) => {
      try {
        const reg = require('../../loops/trigger-registry.js') as typeof import('../../loops/trigger-registry.js');
        const db = reg.openTriggerRegistry(stateRoot);
        try { const r = reg.requestFire(db, graphId, now, reason); return r ? { ok: true, line: `queued ${r.window}` } : { ok: false, line: 'not registered · retired · or already queued this minute' }; }
        finally { db.close(); }
      } catch (e) { return { ok: false, line: `registry: ${(e instanceof Error ? e.message : String(e)).slice(0, 160)}` }; }
    },
  };
}
