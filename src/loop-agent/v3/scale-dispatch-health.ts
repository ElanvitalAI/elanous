/**
 * SCALE-POISON-PARK breaker (capsule_success_ratio_min was a KPI only — 12-06 judge 0.02 · review 0 over 50 while 12 capsules ran
 * per wake): when the contract window is full, the success ratio is under the agent's min AND the last capsule failed, the wake
 * runs ONE probe capsule instead of the full fan-out (half-open). The first success closes it. The incident to the run doctor
 * (capsuleHealthLive · capsule-failing:<agent>) stays the one row the owner reads. null = closed / no contract / no min.
 */
export function capsuleBreakerProbe(ledgerPath: string, minRatio: number | undefined, coolDownMin?: number, nowMs = Date.now()): number | null {
  if (typeof minRatio !== 'number' || !(minRatio > 0)) return null;
  try {
    const pl = require('../../kit/pipeline/live.js') as typeof import('../../kit/pipeline/live.js');
    const pk = require('../../kit/pipeline/index.js') as typeof import('../../kit/pipeline/index.js');
    const c = pl.loadPipelineContract();
    if (!c) return null;
    const { readCapsuleReceipts } = require('../../kit/loop-scale-out/capsule-executor.js') as typeof import('../../kit/loop-scale-out/capsule-executor.js');
    // the ledger tail (not just `successWindow` rows): infra rows are skipped by capsuleHealth, so a window-sized read behind a
    // run of infra rows would never fill the counted window (Terra #43807 r2).
    const rows = readCapsuleReceipts(ledgerPath, Number.POSITIVE_INFINITY) as unknown as ReadonlyArray<{ finishedAt?: unknown; doorOutcome?: { ok?: unknown; summary?: unknown; outcomeClass?: unknown } | null }>;
    const h = pk.capsuleHealth(rows, c.capsule.successWindow);
    const lastCounted = [...rows].reverse().find(pk.countedCapsule);
    const lastAtMs = typeof lastCounted?.finishedAt === 'string' ? Date.parse(lastCounted.finishedAt) : NaN;
    return breakerProbeFor(h, c.capsule.successWindow, minRatio, coolDownMin === undefined ? undefined : { lastAtMs: Number.isFinite(lastAtMs) ? lastAtMs : null, nowMs, coolDownMin });
  } catch { return null; }
}

/**
 * Pure: open (probe 1) when the window is full, ratio < min and the latest capsule failed.
 * REVIEW-LOOP-SCALE-ORGANS-BUDGET: the window only moves when capsules run, so a window of old failures kept the breaker open
 * forever (12-06 18:36Z failStreak 20 · nothing since). After `coolDownMin` with no counted capsule the old window is no longer
 * evidence about today's door — the breaker closes and the planner fans out again; the next failures re-open it.
 */
export function breakerProbeFor(h: { successRatio: number | null; window: number; failStreak: number }, window: number, minRatio: number,
  cool?: { readonly lastAtMs: number | null; readonly nowMs: number; readonly coolDownMin: number }): number | null {
  if (h.successRatio === null || h.window < window) return null;
  if (!(h.successRatio < minRatio && h.failStreak > 0)) return null;
  if (cool && cool.lastAtMs !== null && cool.coolDownMin > 0 && cool.nowMs - cool.lastAtMs >= cool.coolDownMin * 60_000) return null; // not-policy: unit conversion
  return 1;
}

/** PIPELINE-RNR-ONE-STREAM: the receipts' health ⊕ the run doctor's incident on a fail streak (opened once · resolved on a success) ·
 *  null = no contract / unreadable (fail-open: last-scale.json goes without it). */
export function capsuleHealthLive(id: string, stateRoot: string, ledgerPath: string, address: string, now = new Date()): import('../../kit/pipeline/index.js').CapsuleHealth | null {
  try {
    const pl = require('../../kit/pipeline/live.js') as typeof import('../../kit/pipeline/live.js');
    const pk = require('../../kit/pipeline/index.js') as typeof import('../../kit/pipeline/index.js');
    const c = pl.loadPipelineContract();
    if (!c) return null;
    const { readCapsuleReceipts } = require('../../kit/loop-scale-out/capsule-executor.js') as typeof import('../../kit/loop-scale-out/capsule-executor.js');
    // review #46356 r1·r2: read the whole ledger — infra rows and (with the freshness window) old rows are dropped inside capsuleHealth,
    // so a window-sized tail behind a burst of infra refusals would hide a fresh success
    const h = pk.capsuleHealth(readCapsuleReceipts(ledgerPath, Number.POSITIVE_INFINITY) as unknown as Parameters<typeof pk.capsuleHealth>[0], c.capsule.successWindow,
      c.capsule.successMaxAgeMin === undefined ? undefined : { nowMs: now.getTime(), maxAgeMin: c.capsule.successMaxAgeMin });
    try {
      const k = require('../../kit/incident/index.js') as typeof import('../../kit/incident/index.js');
      const live = require('../../kit/incident/live.js') as typeof import('../../kit/incident/live.js');
      const io = live.liveIncidentIo(stateRoot, live.msgStoreMail(address));
      const key = `capsule-failing:${id}`;
      const step = pk.capsuleIncidentStep(h, c.capsule.failStreakIncident);
      if (io && step === 'raise') k.raise(io, { key, owner: c.capsule.incidentOwner, by: address, severity: 'P1', refs: [`loop:${id}`],
        detail: `[${id} · 캡슐 연속 실패 ${h.failStreak}] 성공률 ${h.successRatio ?? '?'}(최근 ${h.window}) · 마지막: ${h.lastError ?? '?'} — 용량 문제 아님(단계판 failing · 상한 고정) · 문·도구·argv 진단` }, now);
      else if (io && step === 'resolve') k.resolve(io, key, { by: address, why: `캡슐 성공 — 성공률 ${h.successRatio ?? '?'}` }, now);
    } catch { /* incident kit unreadable — last-scale.json still carries the ratio */ }
    return h;
  } catch { return null; }
}
