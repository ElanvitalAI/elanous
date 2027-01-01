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
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { tryAdvisoryFileLock } from '../../storage/advisory-file-lock.js';
import type { Lever } from './rx-sub-hook.js';
// #47893 pregate release-build-gate: never sources.ts (its main-guarded await breaks a require() in the bundle)
import { loadCoordinatorOrganPolicy } from './coordinator-organ-policy.js';
import { refusalEvents } from '../../land-graph/refusal-reader.js';

const MIN_MS = 60_000; // not-policy: unit conversion
const HOUR_MS = 60 * MIN_MS; // not-policy: «the last hour» = the TC row's own hour (tc-stage-jam per_stage_hour_max window)
const LIST_MAX = 10; // not-policy: one pull names at most this many heads (the rest ride the next pull)

// ── land-repair-lane (TRAIN-MANAGER) ────────────────────────────────────────────────────────────────────────────────────────────

export interface LandRow { readonly at: string; readonly pr: number; readonly head: string; readonly event: string; readonly action?: string; readonly cls?: string; readonly why?: string; readonly verdict?: string; readonly until?: string; readonly synthetic?: boolean; readonly persist?: boolean }
export interface RepairFact { readonly at: string; readonly pr: number; readonly head: string }
export interface WakeEntry { readonly pr: number; readonly head: string; readonly at: string; readonly freshness?: true }
export interface LandRepairPorts {
  ledger(): readonly LandRow[];
  train?(): readonly LandRow[];
  repairRows(): readonly RepairFact[];
  /** `${pr}@${head}` → why off the land line (the lane will not take it) */
  excluded(): ReadonlyMap<string, string>;
  wake(): readonly WakeEntry[];
  writeWake(entries: readonly WakeEntry[]): void;
  churnClasses: readonly string[];
}

import { isLedgerRefusal } from '../../land-graph/refusal-events.js';

const isTrainRefusal = (r: LandRow): boolean =>
  r.event === 'train.parked' || r.event === 'train.hold' || r.event === 'train.conflict' || (r.event === 'train.shard' && r.verdict === 'red');

const isTrainChurn = (r: LandRow, churnClasses: readonly string[]): boolean =>
  r.event === 'train.conflict'
  || (!!r.cls && churnClasses.includes(r.cls))
  || (typeof r.why === 'string' && ['repair-lane', 'needs-merge', 'merge-conflict', 'merge-tree conflict'].some(w => r.why!.includes(w)));

/** Pure: the heads to (re)wake and the hour's refusal classes. */
export function landRepairPlan(p: Pick<LandRepairPorts, 'churnClasses'> & { ledger: readonly LandRow[]; train?: readonly LandRow[]; repairs: readonly RepairFact[]; excluded: ReadonlyMap<string, string>; wake: readonly WakeEntry[]; conflicts?: readonly RepairFact[] }, nowMs: number):
  { heads: Array<{ pr: number; head: string; since: string; again: boolean }>; classes: Array<[string, number]>; skipped: { excluded: number; taken: number; held: number }; prune: string[] } {
  // Future or malformed events cannot establish the current head, a hold, or a landing at this tick.
  const observed = (r: LandRow) => !r.synthetic && !r.persist && Number.isFinite(Date.parse(r.at)) && Date.parse(r.at) <= nowMs;
  const rows = p.ledger.filter(observed);
  const trainAll = (p.train ?? []).filter(observed);
  const current = new Map<number, string>(); const landed = new Set<number>();
  // r1 m0: the PR's newest verdict row (decision · refused) — a hold (GitHub draft · queue drop · [hold] · review / security hold) or a
  // security-finding refusal puts that head off the land line for the lane too: never (re)woken · and pruned from the wake already there
  const verdict = new Map<number, LandRow>();
  const ts = (at: string): number => { const t = Date.parse(at); return Number.isFinite(t) ? t : -Infinity; };
  for (const r of [...rows, ...trainAll].sort((a, b) => ts(a.at) - ts(b.at))) {
    if (typeof r.pr === 'number' && typeof r.head === 'string' && r.head) current.set(r.pr, r.head);
    if (r.event === 'landed' || r.event === 'train.landed' || r.event === 'train.landed-by-other'
      || (r.event === 'train.unpark-drop' && typeof r.why === 'string' && (r.why.includes('MERGED') || r.why.includes('CLOSED')))) {
      if (typeof r.pr === 'number') landed.add(r.pr);
    }
    if (r.event === 'decision' || r.event === 'refused') verdict.set(r.pr, r);
  }
  const heldOff = (pr: number, head: string): boolean => {
    const v = verdict.get(pr);
    return !!v && v.head === head && (v.action === 'hold' || v.cls === 'held' || v.cls === 'security-finding');
  };
  const inHour = (at: string): boolean => { const t = Date.parse(at); return nowMs - t < HOUR_MS && t <= nowMs; };
  const hour = rows.filter(r => isLedgerRefusal(r) && inHour(r.at));
  const trainHour = (p.train ?? []).filter(r => !r.synthetic && !r.persist && isTrainRefusal(r) && inHour(r.at));
  const classes = new Map<string, number>();
  for (const r of refusalEvents(rows, trainAll, nowMs - HOUR_MS, nowMs + 1)) {
    const cls = r.cls || (typeof r.why === 'string' && r.why.split(/[:·(]/u)[0]?.trim().slice(0, 40)) || r.event;
    classes.set(cls, (classes.get(cls) ?? 0) + 1);
  }
  const first = new Map<string, { pr: number; head: string; since: string }>();
  const candidates: readonly RepairFact[] = p.conflicts ?? [
    ...hour.filter(r => r.cls && p.churnClasses.includes(r.cls)),
    ...trainHour.filter(r => typeof r.pr === 'number' && typeof r.head === 'string' && !!r.head && isTrainChurn(r, p.churnClasses)),
  ];
  for (const r of candidates) {
    if (!inHour(r.at) || landed.has(r.pr) || (current.has(r.pr) && current.get(r.pr) !== r.head)) continue;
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
    if (p.repairs.some(r => r.pr === h.pr && r.head === h.head && Date.parse(r.at) >= Date.parse(woke ?? h.since) && Date.parse(r.at) <= nowMs)) { taken += 1; continue; }
    heads.push({ ...h, again: woke !== undefined });
  }
  heads.sort((a, b) => Date.parse(a.since) - Date.parse(b.since) || a.pr - b.pr);
  // the wake already there: a landed PR · an old head · an excluded or held head leaves it (the lane must not take what the land line dropped)
  const prune = p.wake.filter(w => landed.has(w.pr) || (current.has(w.pr) && current.get(w.pr) !== w.head) || p.excluded.has(`${w.pr}@${w.head}`) || heldOff(w.pr, w.head)).map(w => `${w.pr}@${w.head}`);
  return { heads, classes: [...classes].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])), skipped: { excluded, taken, held }, prune };
}

export function landRepairLaneLever(ports: LandRepairPorts, prIds?: readonly number[], conflicts?: readonly RepairFact[]): Lever {
  return (_rx, now) => {
    const train = ports.train?.() ?? [];
    const plan = landRepairPlan({ conflicts, churnClasses: ports.churnClasses, ledger: ports.ledger(), train, repairs: ports.repairRows(), excluded: ports.excluded(), wake: ports.wake() }, now.getTime());
    if (prIds) {
      plan.heads = plan.heads.filter(h => prIds.includes(h.pr));
      plan.prune = plan.prune.filter(key => prIds.includes(Number(key.split('@')[0])));
    }
    const top = plan.classes.slice(0, 3).map(([c, n]) => `${c} ${n}`).join(' · ') || 'none';
    const pruned = new Set(plan.prune);
    const kept = ports.wake().filter(w => !pruned.has(`${w.pr}@${w.head}`));
    const prunedNote = pruned.size ? ` · pruned from the wake ${[...pruned].map(k => `#${k.split('@')[0]}`).join(', ')}` : '';
    if (!plan.heads.length) {
      if (pruned.size) ports.writeWake(kept);
      const backoff = [...new Set(train.filter(r => r.event === 'train.loop-backoff' && !r.synthetic && !r.persist &&
        Number.isSafeInteger(r.pr) && r.pr > 0 && (!prIds || prIds.includes(r.pr)) &&
        Number.isFinite(Date.parse(r.at)) && Date.parse(r.at) <= now.getTime() &&
        typeof r.until === 'string' && Date.parse(r.until) > now.getTime()).map(r => r.pr))].slice(0, LIST_MAX);
      // This is a ledger observation, not proof it remains blocked: an outage recovery can clear it early.
      const backoffNote = backoff.length ? ` · queue backoff reported: ${backoff.map(pr => `#${pr}`).join(', ')}` : '';
      return { ok: false, why: `nothing for the repair lane — churn heads in the hour: excluded ${plan.skipped.excluded} · held ${plan.skipped.held} · already taken ${plan.skipped.taken} · refusals in the hour: ${top} (the jam is not the lane's)${prunedNote}${backoffNote}` };
    }
    // Preserve unrelated pending entries: the live wake writer keeps at most 50.
    // Replacing an entry for the same PR costs no additional slot.
    let slots = Math.max(0, 50 - kept.length);
    const pick = plan.heads.filter(h => {
      if (kept.some(w => w.pr === h.pr)) return true;
      if (slots === 0) return false;
      slots--; return true;
    }).slice(0, LIST_MAX);
    if (!pick.length) return { ok: false, why: `repair wake at capacity — no head admitted · refusals in the hour: ${top}` };
    const at = now.toISOString();
    const keep = kept.filter(w => !pick.some(h => h.pr === w.pr));
    try { ports.writeWake([...keep, ...pick.map(h => ({ pr: h.pr, head: h.head, at }))]); }
    catch (error) {
      return { ok: false, why: `repair wake write failed for ${pick.map(h => `#${h.pr}@${h.head}`).join(', ')}: ${error instanceof Error ? error.message : String(error)}` };
    }
    return { ok: true, why: `repair lane woken for ${pick.length} head(s) (${pick.map(h => `#${h.pr}${h.again ? ' again' : ''}`).join(', ')}${plan.heads.length > pick.length ? ' …' : ''}) · refusals in the hour: ${top}${plan.heads.length > pick.length ? ' · remaining heads await capacity or next pull' : ''}${prunedNote}` };
  };
}

export function liveLandRepairPorts(stateRoot: string): LandRepairPorts {
  const rl = require('../smart-merge/repair-lane.js') as typeof import('../smart-merge/repair-lane.js');
  const lg = require('../../land-graph/land-graph.js') as typeof import('../../land-graph/land-graph.js');
  const { CHURN_REFUSALS } = require('../../land-graph/lane-order.js') as typeof import('../../land-graph/lane-order.js');
  return {
    churnClasses: CHURN_REFUSALS,
    ledger: () => lg.readLedger(stateRoot),
    train: () => {
      const p = join(stateRoot, 'land-graph', 'train.jsonl');
      if (!existsSync(p)) return [];
      return readFileSync(p, 'utf8').split('\n').filter(l => l.trim()).map((line, i) => {
        try { const row: unknown = JSON.parse(line); if (!row || typeof row !== 'object' || Array.isArray(row)) throw Error('expected object'); return row as LandRow; }
        catch { throw Error(`train ledger unreadable: invalid line ${i + 1}`); }
      });
    },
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

export interface ReviewSwapState { overload: Record<string, { streak: number; lastAt: string; swap?: true }>; headRuns?: Record<string, { n: number; at: string }>; picks: ReadonlyArray<{ at: string; pr: number; reviewer: string }> }
export interface ReviewSwapPorts {
  read(): ReviewSwapState | null;
  write(s: ReviewSwapState): boolean;
  /** overload_streak_max · overload_cool_min — the loop's own agent.yaml policies */
  policy(): { streakMax: number; coolMin: number } | null;
  reviewers: readonly string[];
  /** Reviewers the mix gives work to that answered within the day before `now`: taking the last of these out stops every review. Absent = all of `reviewers`. */
  usable?(now: Date): readonly string[];
  /** Overload answers in the hour per reviewer (review ledger) · null = unreadable. Absent = the run counts below (pure tests only). */
  overloads?(sinceMs: number): ReadonlyMap<string, number> | null;
  /** #47535 r1b must 1: the read → decide → write as ONE critical section under the review-loop state lock (withReviewLoopStateLock —
   *  the lock every review-loop writer holds) · throws when the lock stays busy · absent = no lock (pure tests only) */
  locked?<T>(fn: () => T): T;
}

/** Pure: no-result runs in the hour per reviewer (the run key's PR → the newest pick of that PR at or before the run). */
export function noResultByReviewer(s: ReviewSwapState, nowMs: number): Map<string, number> {
  const out = new Map<string, number>();
  for (const [key, v] of Object.entries(s.headRuns ?? {})) {
    const at = Date.parse(v.at);
    if (!Number.isFinite(at) || at > nowMs || nowMs - at >= HOUR_MS || v.n < 1) continue;
    const pr = Number(key.split('@')[0]);
    // Picks can arrive out of order. On equal timestamps keep the last recorded pick.
    const pick = s.picks.reduce<(typeof s.picks)[number] | undefined>((latest, p) => {
      const pickedAt = Date.parse(p.at);
      return p.pr === pr && pickedAt <= at && (!latest || pickedAt >= Date.parse(latest.at)) ? p : latest;
    }, undefined);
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
    // 12-22 07:50Z: four PRs whose head had moved were counted as terra ×9 and gemini ×3 no-result runs. Both were taken out while they
    // answered every review they were given, no review started for half an hour, and seven waiver cards went to OP instead.
    const failed = ports.overloads ? ports.overloads(nowMs - HOUR_MS) : noResultByReviewer(s, nowMs);
    if (!failed) return { ok: false, why: 'review ledger unreadable — no reviewer is blamed (no swap)' };
    const counts = [...failed].filter(([r]) => !outNow(r)).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    if (!counts.length) return { ok: false, why: 'no reviewer failed in the hour — the held waits are cap / new-diff holds, not a reviewer (no swap)' };
    // TC-RX-MULTI-SUBJECT-AND-SUBJECT-FIELD ④: one pull takes the worst reviewer (as before) AND every other reviewer that failed as
    // a dead one does — at least overload_streak_max no-result runs in the hour (the loop's own overload bar) — so two dead reviewers
    // of the same cause go out in ONE tick (TC-FLOW S2) · a reviewer with one stray no-result run stays · never the last one standing
    const usable = ports.usable?.(now) ?? ports.reviewers, out: Array<[string, number]> = [];
    for (const [who, n] of counts) {
      if (out.length && n < pol.streakMax) break;
      if (!usable.some(r => r !== who && !outNow(r) && !out.some(([o]) => o === r))) break;
      out.push([who, n]);
    }
    if (!out.length) { const [who, n] = counts[0]!; return { ok: false, why: `${who} failed ${n}× in the hour but it is the last reviewer standing — no swap target` }; }
    for (const [who] of out) s.overload[who] = { streak: Math.max(s.overload[who]?.streak ?? 0, pol.streakMax), lastAt: now.toISOString(), swap: true };
    if (!ports.write(s)) return { ok: false, why: 'review-loop state write failed' };
    const left = usable.filter(r => !outNow(r) && !out.some(([o]) => o === r));
    const [who, n] = out[0]!;
    const also = out.slice(1).map(([w, k]) => `${w} (${k})`).join(' · ');
    return { ok: true, why: `${who} out for ${pol.coolMin} min (${n} no-result run(s) in the hour)${also ? ` ⊕ also out: ${also}` : ''} → the next pick takes ${left.join(' / ')}` };
  };
}

/** `facts` replaces the outside readings (accounts, quota) in a scene; the decision itself is always the live one. */
export function liveReviewSwapPorts(stateRoot: string, facts: Partial<import('../review-mix/live.js').LiveSignalDeps> = {}): ReviewSwapPorts {
  const rl = require('../review-loop/index.js') as typeof import('../review-loop/index.js');
  const { liveReviewerKeys } = require('../review-mix/index.js') as typeof import('../review-mix/index.js');
  const home = join(stateRoot, 'loop-agents', 'review-loop');
  const record = (since: number) => {
    const { liveReviewerRuns } = require('../review-mix/live.js') as typeof import('../review-mix/live.js');
    const { reviewerRecordSince } = require('../review-mix/index.js') as typeof import('../review-mix/index.js');
    const runs = liveReviewerRuns(stateRoot);
    return runs && reviewerRecordSince(runs, since);
  };
  return {
    reviewers: liveReviewerKeys(),
    usable: (now) => {
      // Who the loop could start right now (accounts, quota, blocks) and who has really answered within a day.
      const { liveReviewDecision } = require('../review-mix/live.js') as typeof import('../review-mix/live.js');
      const day = record(now.getTime() - 24 * HOUR_MS);
      try { return liveReviewDecision(1, { ...facts, stateRoot }).order.filter(r => day?.get(r)?.answered); }
      catch { return []; } // nobody known to be usable: nobody is taken out
    },
    overloads: (since) => { const now = record(since); return now && new Map([...now].filter(([, v]) => v.overloads > 0).map(([r, v]) => [r, v.overloads])); },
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
        try {
          const stage = reg.listTriggers(db).find(t => t.graphId === graphId)?.stage;
          if (!stage || stage === 'retired') return { ok: false, line: stage ?? 'not registered' };
          const r = reg.requestFire(db, graphId, now, reason); // no new row = this minute already holds one: what was asked for happens
          return { ok: true, line: r ? `queued ${r.window}` : 'already queued this minute' };
        }
        finally { db.close(); }
      } catch (e) { return { ok: false, line: `registry: ${(e instanceof Error ? e.message : String(e)).slice(0, 160)}` }; }
    },
  };
}

// ── brd-ready-refill (BRD) · ORG-SUPPLY-UNDER-TC ───────────────────────────────────────────────────────────────────────────────
// S: 12-18 13:2x WIN-PWSH7-CHILD-FIRST (P0) waited on WIN-BUNDLED-PWSH7-RUNTIME, whose PR #47711 had landed 6 h earlier — the
//    predecessor stayed yellow on a missing judge receipt, so the successor was never claimable and hands idled.
// A: the predecessor re-judge — a yellow cell on the board window whose every unmet predecessor already LANDED (cell-landed.ts) gets
//    those predecessors cleared (the old list first goes to the undo file) → it is claimable on the hands' next pull. Undo = put the
//    old list back (eln release checklist set <cell> --predecessor …). Nothing stale = fail with the facts (true starvation: BRD's own
//    next-board pull · the hook hands the row up).

export interface RefillCell { readonly id: string; readonly version: string; readonly predecessors: readonly string[] }
export interface BrdRefillPorts {
  /** yellow cells on the board window that name predecessors (board order) */
  cells(): readonly RefillCell[];
  /** a predecessor's status on that board (else its newest) · undefined = unknown cell */
  statusOf(id: string, version: string): string | undefined;
  /** the predecessor's landed PR (evidence line) · null = not landed */
  landedOf(id: string, version: string): number | null;
  /** the undo record first (old predecessors) — false = no write, no act */
  writeUndo(rows: ReadonlyArray<{ cell: string; version: string; predecessors: readonly string[]; cleared: readonly string[] }>, now: Date): string | null;
  /** the act: set the cell's predecessors to `keep` ⊕ one evidence line */
  setPredecessors(cell: string, version: string, keep: readonly string[], why: string): void;
  /** Durable, bounded isolation for one board cell; omitted by pure callers. */
  hold?: {
    reason(cell: string, version: string, now: Date): string | null;
    record(cell: string, version: string, now: Date, reason: string): void;
  };
}
const PRED_DONE = new Set(['green', 'done']);

/** Pure: the cells whose unmet predecessors all landed → what to clear. */
export function refillPlan(p: Pick<BrdRefillPorts, 'cells' | 'statusOf' | 'landedOf' | 'hold'>, failures?: string[], now?: Date): Array<{ cell: string; version: string; predecessors: readonly string[]; cleared: string[]; prs: number[] }> {
  const out: Array<{ cell: string; version: string; predecessors: readonly string[]; cleared: string[]; prs: number[] }> = [];
  for (const c of p.cells()) {
    try {
      const held = now && p.hold?.reason(c.id, c.version, now);
      if (held) { failures?.push(`${c.id}@${c.version}: held: ${held}`); continue; }
    } catch (error) {
      if (!failures) throw error;
      failures.push(`${c.id}@${c.version}: hold could not be read: ${String(error)}`);
      continue;
    }
    try {
      const unmet = c.predecessors.filter(id => !PRED_DONE.has(p.statusOf(id, c.version) ?? ''));
      if (!unmet.length) continue;
      const prs = unmet.map(id => p.landedOf(id, c.version));
      if (prs.some(x => x === null)) continue;
      out.push({ cell: c.id, version: c.version, predecessors: c.predecessors, cleared: unmet, prs: prs as number[] });
    } catch (error) {
      if (!failures) throw error;
      const reason = error instanceof Error ? error.message : String(error);
      failures.push(`${c.id}@${c.version}: ${reason}`);
      if (now && p.hold) {
        try { p.hold.record(c.id, c.version, now, reason); }
        catch (holdError) { failures.push(`${c.id}@${c.version}: hold could not be recorded: ${String(holdError)}`); }
      }
    }
  }
  return out;
}

export function brdReadyRefillLever(ports: BrdRefillPorts): Lever {
  return (rx, now) => {
    const failures: string[] = [];
    const plan = refillPlan(ports, failures, now).slice(0, LIST_MAX);
    if (!plan.length && failures.length) return { ok: false, why: `predecessor reads failed: ${failures.join('; ')}` };
    if (!plan.length) return { ok: false, why: `no cell is blocked only by a landed predecessor (${ports.cells().length} cells with predecessors on the window) — true ready starvation: BRD next-board pull / new cells` };
    const undo = ports.writeUndo(plan, now);
    if (!undo) return { ok: false, why: 'undo file not written — no predecessor cleared (undo first)' };
    const done: string[] = [];
    for (const r of plan) {
      const keep = r.predecessors.filter(id => !r.cleared.includes(id));
      try { ports.setPredecessors(r.cell, r.version, keep, `BRD ready-refill (TC Rx ${rx.id}): predecessor ${r.cleared.map((id, i) => `${id} landed #${r.prs[i]}`).join(' · ')} — no longer blocks · undo ${undo}`); done.push(`${r.cell}@${r.version}`); }
      catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        failures.push(`${r.cell}@${r.version}: ${reason}`);
        try { ports.hold?.record(r.cell, r.version, now, reason); }
        catch (holdError) { failures.push(`${r.cell}@${r.version}: hold could not be recorded: ${String(holdError)}`); }
      }
    }
    const failureNote = failures.length ? ` · failures: ${failures.join('; ')}` : '';
    return done.length ? { ok: true, why: `${done.length} cell(s) claimable — landed predecessors cleared (${done.join(', ')}) · undo ${undo}${failureNote}` }
      : { ok: false, why: `predecessor writes failed for ${plan.length} cell(s) · undo ${undo}${failureNote}` };
  };
}

export function liveBrdRefillPorts(stateRoot: string, confirm?: (pr: number) => boolean, nowOf: () => Date = () => new Date()): BrdRefillPorts {
  const { join: j } = require('node:path') as typeof import('node:path');
  const { existsSync, mkdirSync } = require('node:fs') as typeof import('node:fs');
  const { landedCellsOf } = require('./cell-landed.js') as typeof import('./cell-landed.js');
  const holdDir = j(stateRoot, 'elan', 'rx-levers', 'brd-refill-holds');
  const holdFile = (cell: string, version: string) => j(holdDir, `${createHash('sha256').update(JSON.stringify([cell, version])).digest('hex')}.json`);
  const locked = <T>(file: string, fn: () => T): T => {
    const release = tryAdvisoryFileLock(`${file}.lock`);
    if (!release) throw new Error('cell hold is busy');
    try { return fn(); } finally { release(); }
  };
  const hold: NonNullable<BrdRefillPorts['hold']> = {
    reason: (cell, version, now) => {
      const file = holdFile(cell, version);
      return locked(file, () => {
        let text: string;
        try { text = readFileSync(file, 'utf8'); }
        catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
        const row = JSON.parse(text) as { cell?: unknown; version?: unknown; until?: unknown; reason?: unknown };
        if (row.cell !== cell || row.version !== version || typeof row.until !== 'number' || !Number.isFinite(row.until) || typeof row.reason !== 'string') throw new Error('invalid cell hold record');
        return now.getTime() < row.until ? `${row.reason} (until ${new Date(row.until).toISOString()})` : null;
      });
    },
    record: (cell, version, now, reason) => {
      const { loadRxLeverPolicy } = require('./rx-sub-hook.js') as typeof import('./rx-sub-hook.js');
      const restMin = loadRxLeverPolicy().stop?.restMin;
      if (!restMin) throw new Error('refill hold policy unavailable');
      const file = holdFile(cell, version);
      locked(file, () => {
        try {
          const prior = JSON.parse(readFileSync(file, 'utf8')) as { cell?: unknown; version?: unknown; until?: unknown; reason?: unknown };
          if (prior.cell !== cell || prior.version !== version || typeof prior.until !== 'number' || !Number.isFinite(prior.until) || typeof prior.reason !== 'string') throw new Error('invalid cell hold record');
          if (now.getTime() < prior.until) return;
        } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
        const temp = `${file}.${randomUUID()}.tmp`;
        try {
          writeFileSync(temp, JSON.stringify({ cell, version, until: now.getTime() + restMin * MIN_MS, reason }), { mode: 0o600 });
          renameSync(temp, file);
        } finally { try { require('node:fs').unlinkSync(temp); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; } }
      });
    },
  };
  const db = (): import('bun:sqlite').Database | null => {
    const p = j(stateRoot, 'release', 'features.sqlite');
    if (!existsSync(p)) return null;
    const { Database } = require('bun:sqlite') as typeof import('bun:sqlite');
    return new Database(p, { readonly: true });
  };
  const depOf = (id: string, version: string): { version: string; status: string } | null => {
    const d = db(); if (!d) return null;
    try {
      const same = d.query('SELECT version, status FROM assignments WHERE feature_id = ?1 AND version = ?2').get(id, version) as { version: string; status: string } | null;
      return same ?? (d.query('SELECT version, status FROM assignments WHERE feature_id = ?1 ORDER BY updated_at DESC LIMIT 1').get(id) as { version: string; status: string } | null);
    } finally { d.close(); }
  };
  return {
    hold,
    cells: () => {
      const d = db(); if (!d) return [];
      try {
        const boards = (d.query('SELECT version FROM release_schedules WHERE cut_at > ?1 ORDER BY cut_at, version LIMIT ?2')
          .all(nowOf().toISOString(), loadCoordinatorOrganPolicy().boardWindow) as { version: string }[]).map(b => b.version);
        if (!boards.length) return [];
        const rows = d.query(`SELECT feature_id AS id, version, predecessors FROM assignments WHERE status = 'yellow' AND predecessors IS NOT NULL AND predecessors != '' AND predecessors != '[]' AND version IN (${boards.map(() => '?').join(', ')})`).all(...boards) as { id: string; version: string; predecessors: string }[];
        return rows.flatMap(r => { try { const p = JSON.parse(r.predecessors) as unknown; return Array.isArray(p) && p.length ? [{ id: r.id, version: r.version, predecessors: p.filter((x): x is string => typeof x === 'string') }] : []; } catch { return []; } })
          .sort((a, b) => boards.indexOf(a.version) - boards.indexOf(b.version) || a.id.localeCompare(b.id));
      } finally { d.close(); }
    },
    // #47893 r1t m6: the dependency's ONE assignment — the same board's when it exists (the work-pull predecessor rule reads that one),
    // else its newest (the external status) — and only that assignment's evidence counts (never another board's landed PR)
    statusOf: (id, version) => depOf(id, version)?.status,
    landedOf: (id, version) => {
      const dep = depOf(id, version); if (!dep) return null;
      return landedCellsOf(stateRoot, [{ id, version: dep.version }], ...(confirm ? [confirm] : [])).get(`${id}@${dep.version}`) ?? null;
    },
    writeUndo: (rows, now) => {
      try {
        const dir = j(stateRoot, 'elan', 'rx-levers', 'undo'); mkdirSync(dir, { recursive: true });
        const path = j(dir, `brd-ready-refill-${now.toISOString().replace(/[:.]/gu, '-')}.json`);
        writeFileSync(path, JSON.stringify({ at: now.toISOString(), lever: 'brd-ready-refill', undo: 'eln release checklist set <cell> --version <v> --predecessor <predecessors…>', rows }));
        return path;
      } catch { return null; }
    },
    setPredecessors: (cell, version, keep, why) => {
      const cl = require('../../release-loop/checklist.js') as typeof import('../../release-loop/checklist.js');
      const fs = require('../../release-loop/feature-store.js') as typeof import('../../release-loop/feature-store.js');
      cl.setItem(version, cell, { predecessors: [...keep] }, 'BRD');
      fs.evidenceAdd(cell, version, why, 'BRD');
    },
  };
}

// ── dsp-reassign (DSP) · ORG-SUPPLY-UNDER-TC ───────────────────────────────────────────────────────────────────────────────────
// Hands idle beside ready cells after DSP's own assign = the other body: re-fire the fleet conductor (the capsule fleet DSP supervises
// · graphs/triggers/fleet-conductor.yaml) through the registry's one door (requestFire — the same door relaunch uses). Undo = none
// (a request · the conductor's own ledger records what it launched).
export interface DspReassignPorts { fire(graphId: string, reason: string, now: Date): { ok: boolean; line: string }; readonly conductor: string }
export function dspReassignLever(ports: DspReassignPorts): Lever {
  return (rx, now) => {
    const r = ports.fire(ports.conductor, `TC Rx ${rx.id} — hands idle beside ready cells (dsp-reassign → the fleet takes them)`, now);
    return r.ok ? { ok: true, why: `${ports.conductor} re-fired (${r.line}) — the ready cells the idle hands did not take go to capsules` }
      : { ok: false, why: `${ports.conductor} re-fire refused: ${r.line}` };
  };
}
export function liveDspReassignPorts(stateRoot: string): DspReassignPorts {
  return { conductor: 'fleet-conductor', fire: liveRelaunchPorts(stateRoot).fire };
}

// closed-hosts-recheck (GATE-DESK · after the room request found no room to ask for): every server is measured again now. A healthy one that
// was closed opens on that reading (SERVER-CLOSE-REOPEN-DOOR), so the queue gets a server without a person.
export function hostsRecheckLever(ports: Pick<RelaunchPorts, 'fire'>): Lever {
  return (rx, now) => {
    const r = ports.fire('host-readiness', `TC Rx ${rx.id}: the jam is not room, measure the servers again`, now);
    return { ok: r.ok, why: `host-readiness ${r.ok ? 're-fired' : 're-fire refused'}: ${r.line}` };
  };
}

/** Re-fire fleet-conductor for stage impl so it checks PR creation across workers and reassigns stalled work. */
export function fleetImplReassignLever(ports: DspReassignPorts): Lever {
  return (rx, now) => {
    const r = ports.fire(ports.conductor, `TC Rx ${rx.id} — stage impl below target (fleet-impl-reassign → check PR creation & reassign stalled work)`, now);
    return r.ok ? { ok: true, why: `${ports.conductor} re-fired (${r.line}) — checks PR creation across workers and reassigns stalled work` }
      : { ok: false, why: `${ports.conductor} re-fire refused: ${r.line}` };
  };
}

// ── gate-room-request (GATE-DESK) · ORG-SUPPLY-UNDER-TC (OP 12-18 ⑥) ────────────────────────────────────────────────────────────
// A pregate jam (or a lost host's room) → the desk's own demand → request door (liveScaleTick: request rows in the capacity ledger ·
// the guardian executes · never a lease, never a run) is run once now for the TC row. A tick that asks for nothing = fail with the
// lanes' room (the jam is not room — the row climbs).
export interface GateRoomPorts { scaleTick(now: Date): { readonly requested: ReadonlyArray<{ readonly lane: string; readonly slots: number }>; readonly pending: number } }
export function gateRoomRequestLever(ports: GateRoomPorts): Lever {
  return (_rx, now) => {
    const r = ports.scaleTick(now);
    if (!r.requested.length) return { ok: false, why: `the desk asks for no room now (pending requests ${r.pending}) — the pregate jam is not room` };
    return { ok: true, why: `room requested from GUARDIAN: ${r.requested.map(x => `${x.lane} +${x.slots}`).join(' · ')} (capacity ledger · pending ${r.pending})` };
  };
}
export function liveGateRoomPorts(stateRoot: string): GateRoomPorts {
  return { scaleTick: (now) => (require('../gate-desk/live.js') as typeof import('../gate-desk/live.js')).liveScaleTick(stateRoot, { nowMs: now.getTime() }) };
}

// ── hand-tab-restart (RUN-DOCTOR) · #47893 r1t m2 ───────────────────────────────────────────────────────────────────────────────
// A TC row on stalled hands (stage impl) → the hand-tab-health graph (RUN-DOCTOR owns it: same-session restart of unhealthy hand tabs ·
// tab_restarts_per_tick) is re-fired through the registry's one door now, instead of waiting for its beat.
export function handTabRestartLever(ports: Pick<RelaunchPorts, 'fire'> & { readonly graph: string }): Lever {
  return (rx, now) => {
    const r = ports.fire(ports.graph, `TC Rx ${rx.id} — stalled hands (restart unhealthy hand tabs now)`, now);
    return r.ok ? { ok: true, why: `${ports.graph} re-fired (${r.line}) — unhealthy hand tabs restart on their same session` }
      : { ok: false, why: `${ports.graph} re-fire refused: ${r.line}` };
  };
}

// ── guardian-hands-supply (GUARDIAN) · TC-NO-DOOR-HANDS-GUARDIAN / run-doctor-hands-supply (RUN-DOCTOR) · TC-NO-DOOR-HANDS-RUN-DOCTOR ──
// Guarded hands act door for GUARDIAN and RUN-DOCTOR: claim-for idle hands on ready cells when idle_with_work_seats exist, and
// append an idempotent capacity-request Rx row in GUARDIAN's own ledger when live/working hands are insufficient against the target.
export interface GuardianHandsPorts {
  table(now: Date): {
    readonly at: string;
    readonly stages: ReadonlyArray<{ readonly id: string; readonly value: number | null; readonly target: number | null; readonly red: boolean | null; readonly why?: string; readonly unreachable?: string }>;
    readonly requests: ReadonlyArray<{ readonly stage: string; readonly kind: string; readonly to?: string; readonly why?: string }>;
    readonly aux: Readonly<Record<string, unknown>>;
  } | null;
  claimFor(now: Date, value: number | null, target: number): { readonly ok: boolean; readonly why: string };
  requestCapacity(input: {
    readonly rxId: string;
    readonly at: string;
    readonly kpi: string;
    readonly symptom: string;
    readonly due: string;
    readonly verify: string;
    readonly now: Date;
  }): { readonly ok: boolean; readonly id: string; readonly why?: string };
}

function handsSupplyLever(ports: GuardianHandsPorts): Lever {
  return (rx, now) => {
    const table = ports.table(now);
    if (!table) return { ok: false, why: 'stage-capacity table missing, stale or unreadable' };
    const hands = table.stages.find(s => s.id === 'hands');
    if (!hands) return { ok: false, why: 'stage-capacity table has no hands stage' };

    const idleSeats = Array.isArray(table.aux.idle_with_work_seats)
      ? table.aux.idle_with_work_seats.filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
      : [];
    const handsLive = typeof table.aux.hands_live === 'number' && Number.isFinite(table.aux.hands_live)
      ? table.aux.hands_live
      : null;
    const target = typeof hands.target === 'number' && Number.isFinite(hands.target) ? hands.target : 0;
    const hasResourceRequest = table.requests.some(q => q.stage === 'hands' && q.kind === 'resource');
    const handsInsufficient = hasResourceRequest
      || Boolean(hands.unreachable)
      || (hands.target !== null && (handsLive !== null ? handsLive < hands.target : (hands.value !== null ? hands.value < hands.target : hands.red === true)))
      || (idleSeats.length === 0 && hands.red === true);

    const actions: string[] = [];
    let claimOk = false;
    let claimWhy = '';
    if (idleSeats.length > 0) {
      const claimed = ports.claimFor(now, hands.value, target);
      claimOk = claimed.ok;
      claimWhy = claimed.why;
      if (claimed.ok) actions.push(claimed.why);
    }

    let capOk = false;
    let capWhy = '';
    if (handsInsufficient) {
      const symptom = `Hands insufficient (${hands.value ?? '?'}/${hands.target ?? '?'}${handsLive !== null ? ` · live ${handsLive}` : ''}) — ${hands.why || rx.symptom}`.slice(0, 400);
      const cap = ports.requestCapacity({
        rxId: rx.id,
        at: table.at,
        kpi: rx.kpi || 'stage_throughput:hands',
        symptom,
        due: rx.due,
        verify: rx.verify,
        now,
      });
      capOk = cap.ok;
      if (cap.ok) actions.push(`capacity-request ${cap.id} -> GUARDIAN`);
      else capWhy = cap.why ?? 'guardian capacity request failed';
    }

    if (actions.length > 0 && (!handsInsufficient || capOk)) {
      return {
        ok: true,
        why: actions.join(' · ') + (idleSeats.length > 0 && !claimOk ? ` · claim-for failed: ${claimWhy}` : ''),
      };
    }
    const errors = [
      ...(idleSeats.length > 0 && !claimOk ? [claimWhy] : []),
      ...(handsInsufficient && !capOk ? [capWhy] : []),
    ].filter(Boolean);
    return {
      ok: false,
      why: errors.length ? errors.join(' · ') : 'no idle hands to claim-for and hands are not insufficient',
    };
  };
}

export function guardianHandsSupplyLever(ports: GuardianHandsPorts): Lever {
  return handsSupplyLever(ports);
}

export function runDoctorHandsSupplyLever(ports: GuardianHandsPorts): Lever {
  return handsSupplyLever(ports);
}

function liveHandsSupplyPorts(stateRoot: string, actor: string): GuardianHandsPorts {
  return {
    table: (now) => (require('../stage-capacity/live.js') as typeof import('../stage-capacity/live.js')).readLatestTable(stateRoot, now.getTime(), 30),
    claimFor: (now, value, target) => (require('../stage-capacity/levers.js') as typeof import('../stage-capacity/levers.js'))
      .liveIdleHandClaimFor(stateRoot)
      .pull({ now, actor, flow: { kpi: 'stage_throughput:hands', value, target } as never }),
    requestCapacity: (input) => {
      const id = `tc:stage-capacity:request:resource:hands@${input.at}`;
      try {
        const ledgerMod = require('../elan-ledger/index.js') as typeof import('../elan-ledger/index.js');
        const ledger = ledgerMod.loadElanLedgerPolicy();
        const path = ledgerMod.rxPath(stateRoot, 'guardian', {}, ledger);
        mkdirSync(dirname(path), { recursive: true });
        const row = ledgerMod.rxRow({
          id,
          elan: 'TC',
          kpi: input.kpi,
          symptom: input.symptom,
          actor: 'GUARDIAN',
          door: 'Check available slots and expand hand capacity within policy',
          due: input.due,
          verify: input.verify,
          succession: ['OP'],
        }, input.now, ledger);
        ledgerMod.appendRxOnce(path, [row], () => ({ organ: 'tc', owner: 'GUARDIAN', council: 'stage-capacity' }));
        return { ok: true, id };
      } catch (e) {
        return { ok: false, id, why: `guardian capacity request failed: ${(e instanceof Error ? e.message : String(e)).slice(0, 160)}` };
      }
    },
  };
}

export function liveGuardianHandsPorts(stateRoot: string): GuardianHandsPorts {
  return liveHandsSupplyPorts(stateRoot, 'GUARDIAN');
}

export function liveRunDoctorHandsPorts(stateRoot: string): GuardianHandsPorts {
  return liveHandsSupplyPorts(stateRoot, 'RUN-DOCTOR');
}
