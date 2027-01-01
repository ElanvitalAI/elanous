// GUARDIAN-STATE-STALE-CREDITS (0.4.4 P0 · 대표 12-02 «수호자 상태 정지 · 크레딧 국면 오판») — the stall watch on the guardian's
// ONE llm-state fact: one incident, one owner, one clock.
//
// S: 12-02 10:36 a rail installed a guardian whose agent.yaml the lint refused (supervises: gate-desk twice); the pulse ran on
//    the 12-01 last-known-good copy, which predates the fuel_pace_* keys FUEL-BUDGET-ENFORCE reads → planFuelPhase threw on
//    every pass, the probe swallowed it, and the llm-state froze at 01:34Z on «every codex account L3 · credits-default» —
//    for 5 h, through the codex windows' reset (13:36–13:56): paid credits over a free subscription, and the role phase
//    (hand order · review mix) on «no-subscription».
// C: nobody saw it — the fuel KPI stayed green, no log row, no card; the consumers trusted a 5-hour-old fact.
// Q: who notices a frozen llm-state, and who owns the repair?
// A: this watch. Two independent detectors — the guardian pulse on every 연료관 pass (success OR failure) and every live
//    consumer decision (llm-decide · memo per process) — compare the latest llm-state's age with llm/accounts.yaml
//    levels.state_max_age_min. Over it = ONE incident `guardian-llm-state-stale` (kit/incident: same key from both detectors
//    merges · owner RUN-DOCTOR · P0 clock · ladder → OP → 대표) — resolved by the pulse at the first fresh state. Meanwhile
//    the consumers read the stale state as UNKNOWN (llm-decide staleOf: subscription first · no stale phase).
//
// 세 얼굴: 관측 = `elanous logs --category guardian.fuel` (state-stale · phase-failed · phase-probe-failed) ⊕
//          `eln policy explain llm-accounts` («⚠ STALE») ⊕ `<state>/cases/incident.jsonl` / 판단 근거 = levels.state_max_age_min /
//          수복과 인계 = RUN-DOCTOR diagnoses (`eln loop agent lint guardian` · the phase-failed line) → the ladder climbs to OP / 대표.
import { validLlmPolicyEvent, type LlmStateEvent, type LlmOverrideSet } from '../../resource-ledger/llm-policy-events.js';
import { hqLlmStateSync } from '../remote-hand/hq-ledger.js';
import type { IncidentIo } from '../incident/index.js';

export const STATE_STALE_INCIDENT_KEY = 'guardian-llm-state-stale';
/** The repair owner — the run doctor diagnoses failed loops (its coordinator rights run the lint and the retry). */
export const STATE_STALE_OWNER = 'RUN-DOCTOR';
/** Money is burning while it lasts (paid credits over a free subscription) — the fastest clock. */
export const STATE_STALE_SEVERITY = 'P0';

export interface StateAgeVerdict {
  readonly stale: boolean;
  /** Whole minutes since the state was written · null = no state / unparsable time. */
  readonly ageMin: number | null;
  readonly maxMin: number;
  readonly at: string | null;
}

/** Pure: the age verdict. No state at all is NOT a stall (an install the guardian never measured — nothing froze). */
export function judgeStateAge(stateAt: string | null, maxMin: number, nowMs: number): StateAgeVerdict {
  if (!stateAt) return { stale: false, ageMin: null, maxMin, at: null };
  const age = (nowMs - Date.parse(stateAt)) / 60_000;
  return { stale: !(age <= maxMin), ageMin: Number.isFinite(age) ? Math.round(age) : null, maxMin, at: stateAt };
}

/** The incident body — what froze, since when, and where to look first. */
export function staleDetail(v: StateAgeVerdict, cause: string | null): string {
  return `수호자 연료관 llm-state 가 ${v.ageMin ?? '?'}분째 갱신되지 않음 (마지막 ${v.at ?? '못 읽음'}${v.maxMin ? ` · 한도 levels.state_max_age_min ${v.maxMin}분` : ''}). `
    + '소비자는 지금 이 상태를 «모름»으로 읽는다(구독 우선 · 낡은 국면 미적용). '
    + '유료 호출의 한도는 그동안 지출 기록으로 직접 재고, 그 기록도 못 읽으면 새 유료 실행을 시작하지 않는다(구독은 그대로 간다). '
    + `${cause ? `원인 단서: ${cause.slice(0, 200)}. ` : ''}`
    + '먼저 볼 것: `eln loop agent lint guardian` · `elanous logs --category guardian.fuel --since 2h` · `eln policy explain llm-accounts`.';
}

export type WatchOutcome = 'fresh' | 'resolved' | 'raised' | 'merged' | 'refused' | 'no-io';

/** One watch pass over a verdict: stale → raise (merges into the open incident) · fresh → resolve the open one (only the
 *  `resolveOnFresh` detector — the guardian pulse — closes it). Never throws. */
export function watchStateAge(io: IncidentIo | null, v: StateAgeVerdict, o: { by: string; cause?: string | null; resolveOnFresh: boolean; now: Date }): WatchOutcome {
  if (!io) return 'no-io';
  try {
    const kit = require('../incident/index.js') as typeof import('../incident/index.js');
    if (!v.stale) {
      if (!o.resolveOnFresh) return 'fresh';
      return kit.resolve(io, STATE_STALE_INCIDENT_KEY, { by: o.by, why: `llm-state fresh again (${v.at ?? '-'})` }, o.now) ? 'resolved' : 'fresh';
    }
    const r = kit.raise(io, {
      key: STATE_STALE_INCIDENT_KEY, owner: STATE_STALE_OWNER, severity: STATE_STALE_SEVERITY, by: o.by,
      detail: staleDetail(v, o.cause ?? null), refs: ['cell:GUARDIAN-STATE-STALE-CREDITS', `llm-state:${v.at ?? '-'}`], actionRequired: true,
    }, o.now);
    return r.outcome === 'opened' ? 'raised' : r.outcome === 'refused' ? 'refused' : 'merged';
  } catch { return 'refused'; }
}

/** The live incident port (kit/incident policy · mail from the detector) — null when the policy is unreadable or under a test
 *  runner (a test never writes the live ledgers). */
export function liveStateWatchIo(stateRoot: string, from: string): IncidentIo | null {
  if (process.env.NODE_ENV === 'test' || process.env.BUN_TEST !== undefined) return null;
  try {
    const live = require('../incident/live.js') as typeof import('../incident/live.js');
    return live.liveIncidentIo(stateRoot, live.msgStoreMail(from));
  } catch { return null; }
}

/** Live consumer-side detector (llm-decide): at most one pass per process per `everyMs` · debug row ⊕ incident (merge). */
let consumerLast = 0;
let ioOverride: IncidentIo | null = null;
/** Simulations: where the consumer's notice goes (a test runner has no live port). */
export function setConsumerWatchIo(io: IncidentIo | null): void { ioOverride = io; }
export function reportStaleFromConsumer(v: StateAgeVerdict, now = new Date(), everyMs = 10 * 60_000): void {
  if (!v.stale || now.getTime() - consumerLast < everyMs) return;
  consumerLast = now.getTime();
  try { (require('../../debug/log.js') as typeof import('../../debug/log.js')).debug.log('guardian.fuel', 'state-stale', { at: v.at, ageMin: v.ageMin, maxMin: v.maxMin, by: 'consumer' }, { level: 'warn' }); } catch { /* observation only */ }
  try {
    const { elanousStateRoot } = require('../../autopilot/state-paths.js') as typeof import('../../autopilot/state-paths.js');
    watchStateAge(ioOverride ?? liveStateWatchIo(elanousStateRoot(), 'LLM-DECIDE'), v, { by: 'LLM-DECIDE', resolveOnFresh: false, now });
  } catch { /* the debug row stays */ }
}
/** Tests: forget the per-process memo. */
export function resetStateWatchMemo(): void { consumerLast = 0; }

/** The guardian snapshot travels as a ledger event, with its original observation time. Remote
 *  consumers treat a failed read as unknown, explain why, and retry through the HQ read memo. */
export function readHqGuardianState(hqEln: string, read = hqLlmStateSync): { state: LlmStateEvent | null; overrides?: LlmOverrideSet[]; warning: string | null } {
  try {
    const row = read(hqEln);
    if (row === null) return { state: null, warning: null };
    if (typeof row === 'object' && !Array.isArray(row) && 'state' in row && 'overrides' in row && Array.isArray(row.overrides) && row.overrides.every(o => o && o.event === 'llm-override' && o.op === 'set' && validLlmPolicyEvent(o)) && (row.state === null || (typeof row.state === 'object' && !Array.isArray(row.state) && (row.state as { event?: unknown }).event === 'llm-state' && validLlmPolicyEvent(row.state as Record<string, unknown>)))) {
      return { state: row.state as LlmStateEvent | null, overrides: row.overrides as LlmOverrideSet[], warning: null };
    }
    if (typeof row === 'object' && !Array.isArray(row) && 'event' in row &&
        row.event === 'llm-state' && validLlmPolicyEvent(row as Record<string, unknown>)) {
      return { state: row as LlmStateEvent, warning: null };
    }
  } catch { /* HQ did not return a successful frame */ }
  return { state: null, warning: 'HQ guardian state unavailable — unknown: subscription first, guardian phase not applied' };
}
