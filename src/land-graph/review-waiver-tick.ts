// REVIEW-WAIVER-OWN-TICK (대표 12-06 10:5x «리뷰 면제 틱은 중요 장치 · 면제 틱만 떼서 빠르게») — the review waiver's own short tick.
//
// 12-06: the waiver ran inline at the head of the land steward tick, so it decided once per land tick (~35 min: its own collect
// 14 min ⊕ the land decide 24 min). Nobody noticed for 90 min that no waiver was decided: no KPI, no alarm, no owner.
//
// 세 얼굴:
//   관측 = <stateRoot>/land-graph/review-waiver-tick.json (one row per completed run: at · completedAt · status · line · timing) ⊕
//          KPI review_waiver_decision_age_min (train-manager agent.yaml · liaison-map) ⊕ `eln land review-waiver status`.
//   판단 근거 = graphs/policies/review-waiver-delegation.yaml run.* (tick_every_min · stale_alarm_min · land_tick_fallback).
//   수복과 인계 = its own trigger (graphs/triggers/review-waiver.yaml) · a stale run → ONE channel line on loop:train-manager per
//          stale episode (graphs/triggers/review-waiver-stale-absent.yaml wakes `eln land review-waiver watch`) · no mail · the
//          land tick reads the result and, while the own tick is stale, starts that tick in a process of its own (land_tick_fallback).
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { reviewWaiverLine, runReviewWaiver, tryLoadReviewWaiverPolicy, type ReviewWaiverPolicy, type ReviewWaiverPorts, type ReviewWaiverResult } from './review-waiver.js';

export const REVIEW_WAIVER_TICK_FILE = 'land-graph/review-waiver-tick.json';
export const REVIEW_WAIVER_TICK_LEDGER = 'land-graph/review-waiver-ticks.jsonl';
export const REVIEW_WAIVER_ALARM_FILE = 'land-graph/review-waiver-alarm.json';
/** REVIEW-WAIVER-BUDGET: the last attempt that was not a decision (blocked by the lock · failed) — written at once, never the tick
 *  row (whose age is the KPI and the absent trigger's clock). */
export const REVIEW_WAIVER_ATTEMPT_FILE = 'land-graph/review-waiver-attempt.json';
export interface ReviewWaiverAttempt { readonly at: string; readonly status: 'blocked' | 'failed' | 'waiting'; readonly why: string; readonly holder?: { pid: number | null; ageMin: number } }
export const readReviewWaiverAttempt = (stateRoot: string): ReviewWaiverAttempt | null => readJson<ReviewWaiverAttempt>(join(stateRoot, REVIEW_WAIVER_ATTEMPT_FILE));

/** One completed run, as the land tick and the watch read it. */
export interface ReviewWaiverTickRow {
  readonly at: string; readonly completedAt: string; readonly status: string; readonly line: string; readonly by: 'own-tick' | 'land-tick';
  readonly counts: { waived: number; repair: number; escalated: number; waiting: number };
  readonly timing: ReviewWaiverResult['timing'] | null;
}

const readJson = <T>(p: string): T | null => { try { return JSON.parse(readFileSync(p, 'utf8')) as T; } catch { return null; } };
const writeJson = (p: string, v: unknown): void => {
  mkdirSync(dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(v, null, 2));
  renameSync(tmp, p);
};

export const readReviewWaiverTick = (stateRoot: string): ReviewWaiverTickRow | null => readJson<ReviewWaiverTickRow>(join(stateRoot, REVIEW_WAIVER_TICK_FILE));

/** Age (minutes) of the last completed run · null = never ran. The KPI review_waiver_decision_age_min. */
export function reviewWaiverDecisionAgeMin(stateRoot: string, now: Date): number | null {
  const row = readReviewWaiverTick(stateRoot);
  const ms = row ? Date.parse(row.completedAt) : NaN;
  return Number.isFinite(ms) ? Math.max(0, Math.floor((now.getTime() - ms) / 60_000)) : null;
}

/** Run the waiver once and record it (only a completed run is a decision: the row stays otherwise, so a stuck or failing device
 *  ages into the alarm) · `channel` given → an open stale alarm gets its one recovery line right after the completed run (the absent
 *  trigger only wakes the watch while the row is stale, so the recovery is posted here). */
export async function runReviewWaiverTick(ports: ReviewWaiverPorts, o: { policy?: ReviewWaiverPolicy; by?: ReviewWaiverTickRow['by']; root?: string; channel?: (line: string) => void } = {}): Promise<{ result: ReviewWaiverResult; row: ReviewWaiverTickRow | null }> {
  const at = ports.now().toISOString();
  const result = await runReviewWaiver(ports, o.policy, o.root ? { root: o.root } : {});
  // Only a completed run is a decision: locked · fail-closed · a failed graph leave the row as it was, so a device that keeps
  // failing ages into the stale alarm instead of looking healthy.
  if (result.status !== 'done') {
    const attempt: ReviewWaiverAttempt = result.status === 'locked'
      ? { at, status: 'blocked', why: `review-waiver lock held${result.lockHeld ? ` by pid ${result.lockHeld.pid ?? '?'} for ${result.lockHeld.ageMin}m` : ''}`, ...(result.lockHeld ? { holder: result.lockHeld } : {}) }
      : { at, status: result.status === 'waiting' ? 'waiting' : 'failed', why: (result.waiting[0]?.why ?? `graph ${result.status}`).slice(0, 200) };
    try { writeJson(join(ports.stateRoot, REVIEW_WAIVER_ATTEMPT_FILE), attempt); } catch { /* observation only */ }
    return { result, row: null };
  }
  const row: ReviewWaiverTickRow = {
    at, completedAt: ports.now().toISOString(), status: result.status, line: reviewWaiverLine(result), by: o.by ?? 'own-tick',
    counts: { waived: result.waived.length, repair: result.repair.length, escalated: result.escalated.length, waiting: result.waiting.length },
    timing: result.timing ?? null,
  };
  writeJson(join(ports.stateRoot, REVIEW_WAIVER_TICK_FILE), row);
  appendFileSync(join(ports.stateRoot, REVIEW_WAIVER_TICK_LEDGER), `${JSON.stringify({ kind: 'run', ...row })}\n`);
  if (o.channel) {
    const policy = o.policy ?? (() => { const l = tryLoadReviewWaiverPolicy(); return l.ok ? l.policy : null; })();
    if (policy) try { watchReviewWaiver(ports.stateRoot, policy, ports.now(), o.channel); } catch { /* observation only */ }
  }
  return { result, row };
}

/** Stale = no completed run within run.stale_alarm_min (or never). */
export function reviewWaiverStale(stateRoot: string, policy: ReviewWaiverPolicy, now: Date): { stale: boolean; ageMin: number | null } {
  const ageMin = reviewWaiverDecisionAgeMin(stateRoot, now);
  return { stale: ageMin === null || ageMin >= policy.run.staleAlarmMin, ageMin };
}

/** The watch: ONE channel line per stale episode (episode = the last completed run it is measured from) · one recovery line. */
export function watchReviewWaiver(stateRoot: string, policy: ReviewWaiverPolicy, now: Date, channel: (line: string) => void): { stale: boolean; ageMin: number | null; alarmed: boolean; recovered: boolean } {
  const { stale, ageMin } = reviewWaiverStale(stateRoot, policy, now);
  const p = join(stateRoot, REVIEW_WAIVER_ALARM_FILE);
  const prev = readJson<{ episode: string | null; at: string; open: boolean }>(p);
  const episode = readReviewWaiverTick(stateRoot)?.completedAt ?? null;
  if (stale) {
    if (prev?.open && prev.episode === episode) return { stale, ageMin, alarmed: false, recovered: false };
    channel(`[기차 매니저 · 리뷰 면제 정지] 마지막 면제 판정 ${ageMin === null ? '기록 없음' : `${ageMin}분 전`} (기준 ${policy.run.staleAlarmMin}분) · eln land review-waiver status · eln loop trigger fires review-waiver`);
    writeJson(p, { episode, at: now.toISOString(), open: true });
    return { stale, ageMin, alarmed: true, recovered: false };
  }
  if (prev?.open) {
    channel(`[기차 매니저 · 리뷰 면제 회복] 마지막 면제 판정 ${ageMin}분 전`);
    writeJson(p, { episode, at: now.toISOString(), open: false });
    return { stale, ageMin, alarmed: false, recovered: true };
  }
  return { stale, ageMin, alarmed: false, recovered: false };
}

/** The land tick's view: the own tick's last line · a stale own tick is started beside it when the policy allows. */
export async function landTickWaiverLine(stateRoot: string, now: Date, startOwnTick: () => void, o: { policy?: ReviewWaiverPolicy } = {}): Promise<string> {
  const loaded = o.policy ? { ok: true as const, policy: o.policy } : tryLoadReviewWaiverPolicy();
  if (!loaded.ok) return `review-waiver: fail-closed (${loaded.why})`.slice(0, 200);
  const { stale, ageMin } = reviewWaiverStale(stateRoot, loaded.policy, now);
  const row = readReviewWaiverTick(stateRoot);
  if (!stale) return row?.line ? `${row.line} · ${ageMin}m ago` : '';
  const age = ageMin === null ? 'never ran' : `${ageMin}m`;
  if (!loaded.policy.run.landTickFallback) return `review-waiver: stale (${age}) · own tick not deciding`;
  // LAND-WHEEL-WITHOUT-THE-WAIVER (12-25: the waiver took 13 and 18 min of a land tick that is cut at 30): the land tick never waits
  // for it. The waiver's own lock refuses a second one, so a start beside a running waiver costs nothing.
  try { startOwnTick(); } catch (e) { return `review-waiver: stale (${age}) · own tick did not start: ${String(e).slice(0, 120)}`; }
  return `review-waiver: stale (${age}) · own tick started in its own process`;
}

export const reviewWaiverTickExists = (stateRoot: string): boolean => existsSync(join(stateRoot, REVIEW_WAIVER_TICK_FILE));
