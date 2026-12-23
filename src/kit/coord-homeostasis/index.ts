import { parseKpiLine, lineHolds } from '../elan-organ/subcoord-watch.js';
// COORD-PROBE-30M · 연방 항상성 (대표 12-05 08:43 «주요 조율자·슈퍼 엘란을 한 번에 진단 · 30분~1시간 · 한눈 덤프 · 이상하면 바로 깊게 · 가볍게» ·
// 08:50 «진단과 행동은 나눈다 — 행동 = 수호자 · 진단 = 감독의 감독(엘란)» · 08:51 «위생 = 각 조율자가 정말 살아서 일하나»).
//
// S: `eln loop dump` already reads every coordinator (identity · triggers · timeline · inbox · KPI · voice) and flags «멈춤 의심»; nothing
//    graded the coordinators on a clock, remembered the previous cycle, routed a cure, or checked that the cure worked.
// C: diagnosis and action must stay separate (an actor grading its own work never closes the loop): this module only observes →
//    classifies → prescribes → verifies. The cure is the restorer's (GUARDIAN · deputy RUN-DOCTOR) through desired-state rows.
// Q: vital signs per coordinator · a grade · a federation number · new findings once per episode · verify next cycle?
// A: pure functions over the dump (no IO): `vitalsOf` (one AgentDump ⊕ the extras the live cycle reads) → `signsOf` (vital signs ·
//    ok/warn/fail/unknown with the one-line evidence) → `gradeOf` → `diagnose` (this cycle vs the previous state: new findings ·
//    worsening · cleared · prescription verify/escalate) → the texts (card · digest · drill · rollup). Numbers = graphs/policies/
//    coord-homeostasis.yaml. Live cycle = ./live.ts.
//
// 세 얼굴: 관측 = the light loop dump (index · per agent) ⊕ the previous cycle state / 판단 근거 = the YAML table (sign thresholds · grade per
//   failing sign · prescription per sign) / 수복과 인계 = desired-state rows for GUARDIAN (prescriptions.jsonl) ⊕ one card per new finding to
//   the owner (liaison map) ⊕ one COS digest per cycle ⊕ escalation card to OP when a prescription passes its deadline still failing.
import { parse } from 'yaml';
import { overdueUnknownSignal } from '../../harness/signal-gate.js';
import type { AgentDump } from '../../loop-agent/v3/loop-dump.js';

export const SIGNS = ['alive', 'wired', 'responsive', 'acting', 'honest_kpi', 'promises', 'brain', 'escalation_route'] as const;
export type Sign = typeof SIGNS[number];
export const GRADES = ['healthy', 'degraded', 'sick', 'dead'] as const;
export type Grade = typeof GRADES[number];
export type SignState = 'ok' | 'warn' | 'fail' | 'unknown';
const GRADE_RANK: Readonly<Record<Grade, number>> = { healthy: 0, degraded: 1, sick: 2, dead: 3 };
export const GRADE_KO: Readonly<Record<Grade, string>> = { healthy: '건강', degraded: '저하', sick: '아픔', dead: '죽음' };
export const SIGN_KO: Readonly<Record<Sign, string>> = { alive: '살아있음', wired: '배선', responsive: '응답', acting: '행동', honest_kpi: '정직한 KPI', promises: '약속', brain: '두뇌', escalation_route: '올림 경로' };

// ── policy ────────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface SignPolicy { readonly means: string; readonly onFail: Grade; readonly prescribe: string; readonly deadlineMin: number; readonly n: Readonly<Record<string, number>>; readonly words: readonly string[] }
export interface HomeostasisPolicy {
  readonly unknownAlarmMin: number; readonly windowMin: number; readonly rollupEveryMin: number; readonly cardsPerCycleMax: number; readonly drillsPerCycleMax: number;
  readonly drillCases: number; readonly drillMailRows: number; readonly drillKpiPoints: number; readonly drillLessons: number;
  readonly lightBudgetMs: number; readonly lightBudgetReadBytes: number; readonly cardCooldownMin: number; readonly stormMin: number; readonly renotifyEveryMin: number; readonly lockStaleMin: number;
  readonly digestTo: string; readonly escalateTo: string; readonly restorer: string; readonly deputy: string; readonly neverCard: readonly string[];
  /** routing.no_deputy_prescribe — the action a `hand-duty-to-deputy` becomes for an agent that declares no deputy (null = unset) */
  readonly noDeputyPrescribe: string | null;
  readonly signs: Readonly<Record<Sign, SignPolicy>>;
  readonly infra: InfraPolicy;
  readonly ledger: string;
  /** GUARDIAN's consumption ledger (relative to the state root) ⊕ how much of its tail the cycle reads */
  readonly consumed: string; readonly consumedTailBytes: number;
}
export const INFRA_CLASSES = ['reach', 'load', 'disk', 'keys', 'ledger', 'leaked_processes', 'tick_bunching', 'git_refs', 'service_drift'] as const;
export type InfraClass = typeof INFRA_CLASSES[number];
export const INFRA_KO: Readonly<Record<InfraClass, string>> = { reach: '도달', load: '부하', disk: '디스크', keys: '구독·키', ledger: '원장', leaked_processes: '새는 프로세스', tick_bunching: '틱 몰림', git_refs: 'git ref', service_drift: '서비스 버전' };
export interface InfraClassPolicy { readonly means: string; readonly measured: boolean; readonly onFail: Grade; readonly prescribe: string; readonly deadlineMin: number; readonly n: Readonly<Record<string, number>>; readonly failStatus: readonly string[]; readonly warnStatus: readonly string[]; readonly okStatus: readonly string[] }
export interface InfraPolicy { readonly source: string; readonly maxAgeMin: number; readonly flapCycles: number; readonly flapChanges: number; readonly classes: Readonly<Record<InfraClass, InfraClassPolicy>> }
const INFRA_NUMS: Readonly<Partial<Record<InfraClass, readonly string[]>>> = { load: ['warn_ratio', 'fail_ratio'], disk: ['warn_free_mb', 'fail_free_mb'] };
const CYCLE_FIELDS = [['unknownAlarmMin', 'unknown_alarm_min'], ['windowMin', 'window_min'], ['rollupEveryMin', 'rollup_every_min'], ['cardsPerCycleMax', 'cards_per_cycle_max'], ['drillsPerCycleMax', 'drills_per_cycle_max'],
  ['drillCases', 'drill_cases'], ['drillMailRows', 'drill_mail_rows'], ['drillKpiPoints', 'drill_kpi_points'], ['drillLessons', 'drill_lessons'],
  ['lightBudgetMs', 'light_budget_ms'], ['lightBudgetReadBytes', 'light_budget_read_bytes'], ['cardCooldownMin', 'card_cooldown_min'], ['stormMin', 'storm_min'], ['renotifyEveryMin', 'renotify_every_min'], ['lockStaleMin', 'lock_stale_min']] as const;
const SIGN_NUMS: Readonly<Record<Sign, readonly string[]>> = {
  alive: ['warn_cadence_x'], wired: [], responsive: ['default_sla_min', 'fail_sla_x', 'backlog_growth_warn'],
  acting: ['failure_ratio_warn', 'failure_ratio_fail', 'min_attempts'], honest_kpi: ['outcome_red_ratio'], promises: ['overdue_grace_min'], brain: ['failures_warn', 'failures_fail'], escalation_route: ['self_escalations_warn'],
};
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const posNum = (v: unknown, at: string): number => { if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) throw new Error(`coord-homeostasis policy: ${at} must be a positive number`); return v; };
const word = (v: unknown, at: string): string => { if (typeof v !== 'string' || !v.trim()) throw new Error(`coord-homeostasis policy: ${at} must be a non-empty string`); return v.trim(); };

/** Parse the table; a missing / bad field throws naming it (no silent default). */
export function parseHomeostasisPolicy(text: string): HomeostasisPolicy {
  const raw = parse(text) as unknown;
  if (!isObj(raw) || raw.version !== 1) throw new Error('coord-homeostasis policy: version must be 1');
  const cyc = isObj(raw.cycle) ? raw.cycle : {};
  const out: Record<string, unknown> = {};
  for (const [k, f] of CYCLE_FIELDS) out[k] = posNum(cyc[f], `cycle.${f}`);
  const r = isObj(raw.routing) ? raw.routing : {};
  out.digestTo = word(r.digest_to, 'routing.digest_to').toUpperCase(); out.escalateTo = word(r.escalate_to, 'routing.escalate_to').toUpperCase();
  out.restorer = word(r.restorer, 'routing.restorer').toUpperCase(); out.deputy = word(r.deputy, 'routing.deputy').toUpperCase();
  out.neverCard = (Array.isArray(r.never_card) ? r.never_card : []).map(x => String(x).toUpperCase());
  out.noDeputyPrescribe = r.no_deputy_prescribe === undefined ? null : word(r.no_deputy_prescribe, 'routing.no_deputy_prescribe');
  const s = isObj(raw.signs) ? raw.signs : {};
  const signs: Record<string, SignPolicy> = {};
  for (const sign of SIGNS) {
    const p = isObj(s[sign]) ? s[sign] : null;
    if (!p) throw new Error(`coord-homeostasis policy: signs.${sign} is missing`);
    const onFail = word(p.on_fail, `signs.${sign}.on_fail`);
    if (!(GRADES as readonly string[]).includes(onFail) || onFail === 'healthy') throw new Error(`coord-homeostasis policy: signs.${sign}.on_fail must be degraded|sick|dead`);
    const n: Record<string, number> = {};
    for (const f of SIGN_NUMS[sign]) n[f] = posNum(p[f], `signs.${sign}.${f}`);
    signs[sign] = { means: word(p.means, `signs.${sign}.means`), onFail: onFail as Grade, prescribe: word(p.prescribe, `signs.${sign}.prescribe`), deadlineMin: posNum(p.deadline_min, `signs.${sign}.deadline_min`), n,
      words: Array.isArray(p.error_words) ? p.error_words.map(String).filter(Boolean) : [] };
  }
  out.signs = signs;
  const inf = isObj(raw.infra) ? raw.infra : null;
  if (!inf) throw new Error('coord-homeostasis policy: infra is missing');
  const ic = isObj(inf.classes) ? inf.classes : {};
  const classes: Record<string, InfraClassPolicy> = {};
  for (const c of INFRA_CLASSES) {
    const p = isObj(ic[c]) ? ic[c] : null;
    if (!p) throw new Error(`coord-homeostasis policy: infra.classes.${c} is missing`);
    const onFail = word(p.on_fail, `infra.classes.${c}.on_fail`);
    if (!(GRADES as readonly string[]).includes(onFail) || onFail === 'healthy') throw new Error(`coord-homeostasis policy: infra.classes.${c}.on_fail must be degraded|sick|dead`);
    if (typeof p.measured !== 'boolean') throw new Error(`coord-homeostasis policy: infra.classes.${c}.measured must be true|false`);
    const n: Record<string, number> = {};
    for (const f of INFRA_NUMS[c] ?? []) n[f] = posNum(p[f], `infra.classes.${c}.${f}`);
    const list = (v: unknown): string[] => (Array.isArray(v) ? v.map(x => String(x).toLowerCase()).filter(Boolean) : []);
    classes[c] = { means: word(p.means, `infra.classes.${c}.means`), measured: p.measured, onFail: onFail as Grade, prescribe: word(p.prescribe, `infra.classes.${c}.prescribe`),
      deadlineMin: posNum(p.deadline_min, `infra.classes.${c}.deadline_min`), n, failStatus: list(p.fail_status), warnStatus: list(p.warn_status), okStatus: list(p.ok_status) };
    if (c === 'reach' && (!classes[c]!.okStatus.length || !classes[c]!.failStatus.length)) throw new Error('coord-homeostasis policy: infra.classes.reach needs ok_status and fail_status');
  }
  out.infra = { source: word(inf.source, 'infra.source'), maxAgeMin: posNum(inf.max_age_min, 'infra.max_age_min'), flapCycles: posNum(inf.flap_cycles, 'infra.flap_cycles'),
    flapChanges: posNum(inf.flap_changes, 'infra.flap_changes'), classes };
  out.ledger = word(isObj(raw.prescriptions) ? raw.prescriptions.ledger : undefined, 'prescriptions.ledger');
  out.consumed = word(isObj(raw.prescriptions) ? raw.prescriptions.consumed : undefined, 'prescriptions.consumed');
  out.consumedTailBytes = posNum(isObj(raw.prescriptions) ? raw.prescriptions.consumed_tail_bytes : undefined, 'prescriptions.consumed_tail_bytes');
  return out as unknown as HomeostasisPolicy;
}

// ── vitals (one coordinator, from its dump ⊕ extras) ────────────────────────────────────────────────────────────────────

export interface FleetOutcome { readonly landsPerH: number | null; readonly target: number | null }
export interface Vitals {
  readonly id: string; readonly address: string; readonly owner: string; readonly host: string;
  readonly liveness: AgentDump['identity']['liveness']; readonly level: string;
  readonly lastTickAgeMin: number | null; readonly cadenceMin: number; readonly staleAfterMin: number;
  readonly triggers: number; readonly refused: string | null;
  readonly unread: number | null; readonly oldestUnreadMin: number | null; readonly slaMin: number | null;
  readonly acted: number; readonly failed: number; readonly kpiBreached: boolean; readonly kpiKnown: boolean; readonly kpiAllOk: boolean;
  readonly overduePromises: number | null; readonly heldIncidentsOverdue: number | null;
  readonly brainFailures: number | null; readonly brainErrorHits: number; readonly selfEscalations: number;
}

/** Extras the dump does not carry (the live cycle reads them · sims pass literals). */
export interface VitalsExtra { readonly owner?: string | null; readonly slaMin?: number | null; readonly overduePromises?: number | null }

/** One coordinator's vitals from its dump (pure). */
export function vitalsOf(d: AgentDump, policy: HomeostasisPolicy, now: Date, x: VitalsExtra = {}): Vitals {
  const addr = d.identity.address.toUpperCase();
  const words = policy.signs.brain.words.map(w => w.toLowerCase());
  const texts = [...d.inbox.bus.map(b => `${b.refused ?? ''} ${b.message ?? ''} ${b.text ?? ''}`), ...(d.logs ?? []).map(l => `${l.event} ${l.text}`),
    ...(d.lastTick?.failed ?? [])].map(t => t.toLowerCase());
  const brainErrorHits = texts.filter(t => words.some(w => t.includes(w))).length;
  const graceMs = policy.signs.promises.n.overdue_grace_min! * 60_000;
  const held = d.incidents === null ? null : d.incidents.filter(i => i.state !== 'resolved' && i.holder.toUpperCase() === addr && i.owner.toUpperCase() === addr
    && Number.isFinite(Date.parse(i.since)) && now.getTime() - Date.parse(i.since) > graceMs).length;
  const verdicts = d.kpi.lines.map(k => { const parsed = parseKpiLine(k.line); return parsed ? lineHolds(parsed) : k.ok; });
  const kpiKnown = verdicts.length > 0 && verdicts.every(ok => ok !== null);
  return {
    id: d.identity.id, address: addr, owner: (x.owner ?? d.identity.l0 ?? policy.escalateTo).toUpperCase(), host: d.identity.host,
    liveness: d.identity.liveness, level: d.identity.level,
    lastTickAgeMin: d.identity.lastTickAgeMin, cadenceMin: d.identity.cadenceMin, staleAfterMin: d.identity.staleAfterMin,
    triggers: d.triggers.length, refused: d.identity.refused,
    unread: d.inbox.unread, oldestUnreadMin: d.inbox.unread ? d.inbox.oldestUnreadMin : null, slaMin: x.slaMin ?? null,
    acted: d.counts.acted + (d.counts.execs - d.counts.execFailed), failed: d.counts.failed + d.counts.execFailed + d.counts.denied,
    kpiBreached: d.kpi.breached, kpiKnown, kpiAllOk: kpiKnown && verdicts.every(ok => ok === true),
    overduePromises: x.overduePromises ?? null, heldIncidentsOverdue: held,
    brainFailures: d.voice.failures, brainErrorHits, selfEscalations: d.inbox.sent.filter(m => m.peer.toUpperCase() === addr).length,
  };
}

// ── vital signs ─────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface SignReading { readonly sign: Sign; readonly state: SignState; readonly why: string }

/** The vital signs (pure). `prevUnread` = this agent's unread at the previous cycle (trend) · `fleet` = situation outcome. */
export function signsOf(v: Vitals, policy: HomeostasisPolicy, prevUnread: number | null, fleet: FleetOutcome | null): SignReading[] {
  const P = policy.signs; const out: SignReading[] = [];
  const r = (sign: Sign, state: SignState, why: string): void => { out.push({ sign, state, why }); };
  // 1 alive — a tick within cadence
  if (v.level === 'off') r('alive', 'fail', 'level off');
  else if (v.lastTickAgeMin === null) r('alive', v.liveness === 'never' ? 'fail' : 'unknown', '틱 기록 없음');
  else if (v.liveness === 'stalled' || v.lastTickAgeMin > v.staleAfterMin) r('alive', 'fail', `마지막 틱 ${v.lastTickAgeMin}분 전(기준 ${Math.round(v.staleAfterMin)}분)`);
  else if (v.lastTickAgeMin > v.cadenceMin * P.alive.n.warn_cadence_x!) r('alive', 'warn', `마지막 틱 ${v.lastTickAgeMin}분 전(주기 ${v.cadenceMin}분)`);
  else r('alive', 'ok', `마지막 틱 ${v.lastTickAgeMin}분 전`);
  // 2 wired — a registered trigger · never ran = dead even with a process
  if (v.refused) r('wired', 'fail', `agent.yaml 거부 — ${v.refused.slice(0, 80)}`);
  else if (v.triggers === 0) r('wired', 'fail', '등록된 트리거 없음');
  else if (v.liveness === 'never') r('wired', 'fail', '한 번도 안 돎');
  else r('wired', 'ok', `트리거 ${v.triggers}`);
  // 3 responsive — oldest unanswered vs SLA ⊕ backlog trend
  const sla = v.slaMin ?? P.responsive.n.default_sla_min!;
  if (v.unread === null) r('responsive', 'unknown', '우편 원장 못 읽음');
  else {
    const grew = prevUnread !== null ? v.unread - prevUnread : null;
    const trend = grew === null ? '' : ` · 추세 ${grew >= 0 ? '+' : ''}${grew}`;
    const old = v.oldestUnreadMin;
    if (v.unread > 0 && old !== null && old > sla * P.responsive.n.fail_sla_x!) r('responsive', 'fail', `미답 ${v.unread} · 가장 오래 ${old}분(SLA ${sla}분)${trend}`);
    else if ((v.unread > 0 && old !== null && old > sla) || (grew !== null && grew >= P.responsive.n.backlog_growth_warn!)) r('responsive', 'warn', `미답 ${v.unread} · 가장 오래 ${old ?? '?'}분(SLA ${sla}분)${trend}`);
    else r('responsive', 'ok', `미답 ${v.unread}${trend}`);
  }
  // 4 acting — breach ⇒ actions · and they succeed
  const attempts = v.acted + v.failed;
  const ratio = attempts ? v.failed / attempts : 0;
  if (v.kpiBreached && attempts === 0) r('acting', 'fail', 'KPI 위반인데 행동 0(창 안)');
  else if (attempts >= P.acting.n.min_attempts! && ratio >= P.acting.n.failure_ratio_fail!) r('acting', 'fail', `행동 ${attempts} 중 실패 ${v.failed}(${Math.round(ratio * 100)}%)`);
  else if (attempts >= P.acting.n.min_attempts! && ratio >= P.acting.n.failure_ratio_warn!) r('acting', 'warn', `행동 ${attempts} 중 실패 ${v.failed}(${Math.round(ratio * 100)}%)`);
  else r('acting', 'ok', `행동 ${attempts} · 실패 ${v.failed}`);
  // 5 honest KPI — stock KPI green while the outcome is red and nothing acted
  const red = fleet && fleet.landsPerH !== null && fleet.target ? fleet.landsPerH < fleet.target * P.honest_kpi.n.outcome_red_ratio! : null;
  if (!v.kpiKnown || red === null) r('honest_kpi', 'unknown', !v.kpiKnown ? 'KPI 못 읽음' : '결과(착지/h) 못 읽음');
  else if (v.kpiAllOk && red && attempts === 0) r('honest_kpi', 'fail', `KPI 초록 · 착지 ${fleet!.landsPerH}/h(목표 ${fleet!.target}) · 행동 0`);
  else r('honest_kpi', 'ok', v.kpiAllOk ? `KPI 초록 · 착지 ${fleet!.landsPerH}/h` : 'KPI 위반을 스스로 보고');
  // 6 promises — deadlines met or handed to a deputy (a bare «blocked» marker does not count)
  {
    const n = (v.overduePromises ?? 0) + (v.heldIncidentsOverdue ?? 0);
    const missing = [v.overduePromises === null ? '약속 원장' : '', v.heldIncidentsOverdue === null ? '사건 원장' : ''].filter(Boolean);
    const shown = `기한 지난 약속 ${v.overduePromises ?? '?'} · 자기가 쥔 사건 ${v.heldIncidentsOverdue ?? '?'}`;
    // a breach seen in the readable ledger is a fail · otherwise an unreadable ledger is unknown, never «0 = ok»
    if (n > 0) r('promises', 'fail', shown);
    else if (missing.length) r('promises', 'unknown', `${missing.join('·')} 못 읽음 — ${shown}`);
    else r('promises', 'ok', '기한 지난 약속 0');
  }
  // 7 brain — repeating LLM errors
  if (v.brainFailures === null && v.brainErrorHits === 0) r('brain', 'unknown', '목소리 원장 못 읽음');
  else {
    const n = Math.max(v.brainFailures ?? 0, v.brainErrorHits);
    r('brain', n >= P.brain.n.failures_fail! ? 'fail' : n >= P.brain.n.failures_warn! ? 'warn' : 'ok', `LLM 오류 ${n}`);
  }
  // 8 escalation route — report self-addressed mail to the owner for follow-up.
  if (v.selfEscalations >= P.escalation_route.n.self_escalations_warn!) r('escalation_route', 'warn', `자기 자신에게 올림 ${v.selfEscalations}`);
  else if (v.unread === null) r('escalation_route', 'unknown', '우편 원장 못 읽음');
  else r('escalation_route', 'ok', `자기 자신에게 올림 ${v.selfEscalations}`);
  return out;
}

/** Grade = the worst on_fail of the failing signs · else degraded if any warns · else healthy (all unknown = null: not graded). */
export function gradeOf(signs: readonly SignReading[], policy: HomeostasisPolicy): Grade | null {
  if (signs.every(s => s.state === 'unknown')) return null;
  let g: Grade = 'healthy';
  for (const s of signs) {
    const cand: Grade = s.state === 'fail' ? policy.signs[s.sign].onFail : s.state === 'warn' ? 'degraded' : 'healthy';
    if (GRADE_RANK[cand] > GRADE_RANK[g]) g = cand;
  }
  return g;
}

// ── §1b infra hygiene (per host / account · GUARDIAN's pulse world rows, read only) ─────────────────────────────────────────

/** One world row of GUARDIAN's pulse (kind host · account · credential) — only the fields read here. */
export interface WorldRow { readonly kind: string; readonly id: string; readonly status: string; readonly lastSeen?: string | null; readonly facts?: Record<string, unknown>; readonly meta?: Record<string, unknown> }
/** The infra source as read: rows, or why it could not be measured (missing · corrupt). */
export type InfraSource = { readonly ok: true; readonly at: string; readonly rows: readonly WorldRow[] } | { readonly ok: false; readonly why: string };
export interface InfraReading { readonly subject: string; readonly kind: 'host' | 'account' | 'source'; readonly cls: InfraClass; readonly state: SignState; readonly why: string;
  /** reach flipped ≥ flap_changes in the last flap_cycles — a mark beside the state (a down host stays fail) */
  readonly flapping?: boolean }

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Read the infra classes (pure). `reachHistory` = host → its reach states of the previous cycles (newest last · flapping). */
export function infraOf(src: InfraSource, policy: HomeostasisPolicy, now: Date, reachHistory: Readonly<Record<string, readonly boolean[]>>): InfraReading[] {
  const C = policy.infra.classes; const out: InfraReading[] = [];
  if (!src.ok) return [{ subject: policy.infra.source, kind: 'source', cls: 'ledger', state: 'fail', why: `측정 불가 — ${src.why}` }];
  const age = (now.getTime() - Date.parse(src.at)) / 60_000;
  if (!Number.isFinite(age) || age > policy.infra.maxAgeMin) {
    return [{ subject: policy.infra.source, kind: 'source', cls: 'ledger', state: 'fail', why: `측정 불가 — 원천 ${Number.isFinite(age) ? `${Math.round(age)}분` : '시각 모름'} 묵음(기준 ${policy.infra.maxAgeMin}분)` }];
  }
  out.push({ subject: policy.infra.source, kind: 'source', cls: 'ledger', state: 'ok', why: `원천 ${Math.round(age)}분 전` });
  for (const r of src.rows) {
    const f = r.facts ?? {}; const m = r.meta ?? {};
    if (r.kind === 'host') {
      // reach is read only from a known status word — anything else (unknown · empty) is «not measured», never «reached»
      const st = r.status.toLowerCase();
      const known = C.reach.okStatus.includes(st) || C.reach.failStatus.includes(st);
      if (!known) { out.push({ subject: r.id, kind: 'host', cls: 'reach', state: 'unknown', why: `도달 모름 — 상태 «${r.status || '빈 값'}»` }); continue; }
      const up = C.reach.okStatus.includes(st);
      const hist = [...(reachHistory[r.id] ?? []), up].slice(-policy.infra.flapCycles);
      const changes = hist.slice(1).filter((x, i) => x !== hist[i]).length;
      const flapping = changes >= policy.infra.flapChanges;
      const flap = flapping ? ` · 흔들림(최근 ${hist.length}주기 도달 바뀜 ${changes}회)` : '';
      // a host that is down NOW fails — flapping is a mark, never a downgrade · an up host that flaps is watched (warn)
      if (!up) out.push({ subject: r.id, kind: 'host', cls: 'reach', state: 'fail', why: `도달 안 됨 — ${String(f.why ?? r.status)}${flap}`, ...(flapping ? { flapping } : {}) });
      else out.push({ subject: r.id, kind: 'host', cls: 'reach', state: flapping ? 'warn' : 'ok', why: flapping ? `도달${flap}` : '도달', ...(flapping ? { flapping } : {}) });
      if (!up) continue;
      const ratio = num(f.ratio);
      out.push({ subject: r.id, kind: 'host', cls: 'load', state: ratio === null ? 'unknown' : ratio >= C.load.n.fail_ratio! ? 'fail' : ratio >= C.load.n.warn_ratio! ? 'warn' : 'ok', why: ratio === null ? 'load 모름' : `load/코어 ${ratio}` });
      const disk = isObj(m.diskGc) ? m.diskGc : isObj(f.disk) ? f.disk : null;
      const freeAfter = num(disk?.freeAfterBytes);
      const freeMb = num(disk?.freeMb) ?? num(disk?.free_mb) ?? num(f.freeMb) ?? (freeAfter !== null ? freeAfter / 1e6 : null);
      const hold = isObj(m.diskHold) ? m.diskHold.held === true || m.diskHold.reserved === true : m.diskHold === true;
      out.push({ subject: r.id, kind: 'host', cls: 'disk', state: hold ? 'fail' : freeMb === null ? 'unknown' : freeMb < C.disk.n.fail_free_mb! ? 'fail' : freeMb < C.disk.n.warn_free_mb! ? 'warn' : 'ok',
        why: hold ? `디스크 압박 보류(배치 제외)${freeMb !== null ? ` · 여유 ${Math.round(freeMb)}MB` : ''}` : freeMb === null ? '디스크 모름' : `여유 ${Math.round(freeMb)}MB` });
    } else if (r.kind === 'account' || r.kind === 'credential') {
      const st = `${r.status} ${String(f.why ?? '')} ${String(f.error ?? '')}`.toLowerCase();
      const fail = C.keys.failStatus.some(w => st.includes(w)); const warn = C.keys.warnStatus.some(w => st.includes(w));
      if (fail || warn) out.push({ subject: `${r.kind}:${r.id}`, kind: 'account', cls: 'keys', state: fail ? 'fail' : 'warn', why: `${r.status}${f.why ? ` — ${String(f.why)}` : ''}` });
    }
  }
  return out;
}

// ── the cycle (this vs previous state) ─────────────────────────────────────────────────────────────────────────────────

export interface AgentHealth { readonly id: string; readonly address: string; readonly owner: string; readonly host: string; readonly grade: Grade | null; readonly signs: readonly SignReading[]; readonly unread: number | null }
export interface HostHealth { readonly subject: string; readonly kind: 'host' | 'account' | 'source'; readonly grade: Grade | null; readonly readings: readonly InfraReading[] }
/** A finding = one warn/fail sign of one subject · `key` = subject:sign (one episode until the sign is ok again). */
export interface Finding {
  readonly key: string; readonly kind: 'coord' | 'infra'; readonly id: string; readonly address: string; readonly owner: string; readonly host: string;
  readonly sign: Sign | InfraClass; readonly state: 'warn' | 'fail'; readonly why: string; readonly grade: Grade | null;
  /** infra fail findings on this coordinator's host (GUARDIAN stalled ← disk 100%) */
  readonly causes: readonly string[];
  /** a flapping host's reach — its warn↔fail swings stay one episode (no card per flip) */
  readonly flapping?: boolean;
}
const nextRung = { surgery: 'quick-win', 'quick-win': 'medium-term', 'medium-term': 'long-term', 'long-term': null } as const;

/** GUARDIAN's desired-state row (the restorer's input) — appended on open and on every transition. */
export interface Prescription {
  /** `finding` = the EPISODE id `<agent:sign>@<openedAt>` — GUARDIAN's queue (src/kit/homeostasis readQueue · id = finding) treats one
   *  consumed row per id as done forever, so a sign that fails again must get a new id or its second episode is never executed ·
   *  `key` = the stable `<agent:sign>` (the cycle state map key · absent on rows written before episodes) */
  readonly v: 1; readonly finding: string; readonly key?: string; readonly kind: 'coord' | 'infra'; readonly agent: string; readonly address: string; readonly host: string; readonly sign: string; readonly why: string;
  /** Coordinator prescriptions keep one episode and one GUARDIAN action across review deadlines. */
  readonly rung?: keyof typeof nextRung;
  readonly action: string; readonly restorer: string; readonly deputy: string; readonly openedAt: string; readonly deadline: string;
  readonly state: 'open' | 'verified' | 'self-healed' | 'escalated' | 'resolved'; readonly at: string; readonly verifyWhy?: string;
  /** what GUARDIAN reported for this row (its consumption ledger) — set on the verify step */
  readonly consumed?: { readonly executed: boolean; readonly by: string; readonly trail: readonly string[]; readonly at: string; readonly before?: string | null; readonly after?: string | null };
}
/** The stable `<agent:sign>` of a prescription row (rows written before episode ids carry it in `finding`). */
export const rxKey = (p: Pick<Prescription, 'finding' | 'key'>): string => p.key ?? p.finding;
export interface CycleState {
  readonly v: 1; readonly at: string | null;
  /** First unmeasured reading per coordinator sign, persisted across cycles. */
  readonly unknownSince?: Readonly<Record<string, string>>;
  /** finding key → first seen (the episode) · the state it had */
  readonly open: Readonly<Record<string, { readonly since: string; readonly state: 'warn' | 'fail' }>>;
  /** finding key → last carded (the cooldown) */
  readonly carded: Readonly<Record<string, string>>;
  /** agent id → unread at that cycle (the trend) */
  readonly unread: Readonly<Record<string, number | null>>;
  /** subject → grade at that cycle (worsening) */
  readonly grades: Readonly<Record<string, Grade | null>>;
  /** host → reach states of the last cycles (flapping) */
  readonly reach: Readonly<Record<string, readonly boolean[]>>;
  /** open / escalated prescriptions by finding key (the newest row) */
  readonly prescriptions: Readonly<Record<string, Prescription>>;
  readonly lastRollupAt: string | null;
  /** a COS digest whose send failed — sent again next cycle (send before commit) */
  readonly pendingDigest?: string | null;
}
export const EMPTY_STATE: CycleState = { v: 1, at: null, open: {}, carded: {}, unread: {}, grades: {}, reach: {}, prescriptions: {}, lastRollupAt: null };

/** What to send this cycle (pure decision — the live cycle only delivers). */
export interface Outbox {
  /** owner cards (one per new finding · cooldown · capped) */
  readonly cards: ReadonlyArray<{ readonly to: string; readonly finding: Finding; readonly also?: readonly Finding[] }>;
  /** one storm card per sign/class with ≥ storm_min new findings (instead of per-owner cards) */
  readonly storms: ReadonlyArray<{ readonly to: string; readonly sign: string; readonly findings: readonly Finding[] }>;
  /** escalation cards (prescriptions past deadline still failing) */
  readonly escalations: readonly Prescription[];
  /** new findings that get a deep drill (coordinators only · capped) */
  readonly drills: readonly Finding[];
}

export interface Diagnosis {
  readonly at: string;
  readonly health: readonly AgentHealth[];
  readonly hosts: readonly HostHealth[];
  /** healthy ÷ graded (null = nothing graded) for coordinators and hosts · the worst-first list (both) */
  readonly federation: {
    /** (healthy coordinators ⊕ healthy hosts) ÷ (graded coordinators ⊕ graded hosts) — the one federation number */
    readonly share: number | null;
    readonly healthyShare: number | null; readonly graded: number; readonly healthy: number; readonly hostShare: number | null; readonly hostsGraded: number; readonly hostsHealthy: number;
    readonly worst: ReadonlyArray<{ readonly name: string; readonly grade: Grade }>;
  };
  readonly unmeasured: readonly InfraClass[];
  readonly newFindings: readonly Finding[];
  readonly worsened: ReadonlyArray<{ readonly id: string; readonly from: Grade | null; readonly to: Grade }>;
  readonly cleared: readonly string[];
  /** prescription transitions this cycle (open for new fail findings · verified · escalated) */
  readonly prescriptions: readonly Prescription[];
  readonly outbox: Outbox;
  readonly state: CycleState;
}

function gradeOfInfra(rs: readonly InfraReading[], policy: HomeostasisPolicy): Grade | null {
  if (rs.every(r => r.state === 'unknown')) return null;
  let g: Grade = 'healthy';
  for (const r of rs) { const cand: Grade = r.state === 'fail' ? policy.infra.classes[r.cls].onFail : r.state === 'warn' ? 'degraded' : 'healthy'; if (GRADE_RANK[cand] > GRADE_RANK[g]) g = cand; }
  return g;
}
const shortHost = (h: string): string => h.split('.')[0]!.toLowerCase();

/** Diagnose one cycle (pure): grade every coordinator and host against the previous state, decide rows and mail. */
/** One GUARDIAN consumption row (#42826 · prescriptions-consumed.jsonl) — only the fields the verify step reads. */
export interface ConsumedRow { readonly finding: string; readonly executed: boolean; readonly by: string; readonly trail: readonly string[]; readonly at: string;
  /** #42836 re-measure receipt of the agent's duties around the playbook (a prescription about an agent) — absent otherwise */
  readonly before?: string | null; readonly after?: string | null }

/** What the cycle could read of GUARDIAN's consumption ledger — `complete` = every row was in reach (a missing ledger is complete
 *  and empty · a ledger longer than the tail window is not) · null = unreadable. Only a complete read may say «no record». */
export interface ConsumedRead { readonly rows: readonly ConsumedRow[]; readonly complete: boolean }

/** The newest consumption row that answers THIS prescription episode — the same boundary as GUARDIAN's queue (#42836 readQueue):
 *  the episode id (`finding`) exactly · a row written before the episode opened is an older episode's (legacy bare ids) · equal
 *  times → the later line wins (append order). */
export function consumedFor(rows: readonly ConsumedRow[], p: Pick<Prescription, 'finding' | 'openedAt'>): ConsumedRow | null {
  const opened = Date.parse(p.openedAt);
  let best: ConsumedRow | null = null;
  for (const r of rows) {
    if (r.finding !== p.finding) continue;
    const t = Date.parse(r.at);
    if (!Number.isFinite(t) || (Number.isFinite(opened) && t < opened)) continue;
    if (!best || t >= Date.parse(best.at)) best = r;
  }
  return best;
}
const trailLine = (c: ConsumedRow): string => `${c.by} ${c.trail.slice(-3).join(' → ') || '—'}${c.before !== undefined ? ` · 재측정 ${c.before ?? '?'} → ${c.after ?? '?'}` : ''}`;

const isReroute = (p: Prescription): boolean => Date.parse(p.at) < Date.parse(p.deadline);
/** The prescription action that needs the target agent's own declared deputy (graphs/loop-agents/guardian/homeostasis/agent-deputy.yaml). */
export const DEPUTY_ACTION = 'hand-duty-to-deputy';
/** OP-RX-NO-DEPUTY: the action a coordinator finding is prescribed — `hand-duty-to-deputy` for an agent that declares no deputy
 *  (`hasDeputy` → false) becomes routing.no_deputy_prescribe · unknown (null / no port) keeps the table's action. */
export function prescribedAction(action: string, agent: string, policy: HomeostasisPolicy, hasDeputy: ((agent: string) => boolean | null) | null): string {
  return action === DEPUTY_ACTION && policy.noDeputyPrescribe && hasDeputy?.(agent) === false ? policy.noDeputyPrescribe : action;
}
export function diagnose(rows: readonly Vitals[], prev: CycleState, policy: HomeostasisPolicy, now: Date, fleet: FleetOutcome | null, infraSrc: InfraSource | null = null,
  consumed: ConsumedRead | null = null, retiredHosts: ReadonlySet<string> = new Set(), hasDeputy: ((agent: string) => boolean | null) | null = null): Diagnosis {
  const at = now.toISOString(); const nowMs = now.getTime();
  const unknownSince = { ...prev.unknownSince };
  const measured = new Map<string, SignState>();
  // The alarm is a warning in the outbox. Verification still reads the raw measurement.
  function assessSignal<T extends { readonly state: SignState; readonly why: string }>(key: string, reading: T): T {
    measured.set(key, reading.state);
    if (reading.state !== 'unknown') {
      delete unknownSince[key];
      return reading;
    }
    const prior = unknownSince[key];
    const since = prior && Date.parse(prior) <= nowMs ? prior : at;
    unknownSince[key] = since;
    const ageMin = overdueUnknownSignal(nowMs, since, policy.unknownAlarmMin);
    if (ageMin === null) return reading;
    return { ...reading, state: 'warn', why: `미측정 ${Math.floor(ageMin)}분 (기준 ${policy.unknownAlarmMin}분) · ${reading.why}` };
  }
  const readings = infraSrc ? infraOf(infraSrc, policy, now, prev.reach) : [];
  const sourceFresh = readings.some(r => r.kind === 'source' && r.state === 'ok');
  // A fresh termination closes the same placement episode as registry retirement, including its alarm timer.
  const retired = new Set(retiredHosts);
  if (infraSrc?.ok && sourceFresh) for (const row of infraSrc.rows) {
    if (row.kind === 'host' && row.status.toLowerCase() === 'terminated') retired.add(row.id);
  }
  const infra = readings.filter(r =>
    !(r.kind === 'host' && r.cls === 'reach' && policy.infra.classes.reach.prescribe === 'hold-out-of-placement' && retired.has(r.subject)))
    .map(r => assessSignal(`${r.kind}:${r.subject}:${r.cls}`, r));
  const subjectKeys = [...new Set(infra.map(r => `${r.kind}\u0000${r.subject}`))];
  const hosts: HostHealth[] = subjectKeys.map(k => {
    const [kind, subject] = k.split('\u0000') as ['host' | 'account' | 'source', string];
    const rs = infra.filter(r => r.subject === subject && r.kind === kind);
    return { subject, kind, grade: gradeOfInfra(rs, policy), readings: rs };
  });
  const infraFindings: Finding[] = infra.filter((r): r is InfraReading & { state: 'warn' | 'fail' } => r.state === 'warn' || r.state === 'fail').map(r => ({
    key: `${r.kind}:${r.subject}:${r.cls}`, kind: 'infra' as const, id: r.subject, address: r.subject, owner: policy.restorer, host: r.kind === 'host' ? r.subject : '',
    sign: r.cls, state: r.state, why: r.why, grade: hosts.find(h => h.subject === r.subject && h.kind === r.kind)?.grade ?? null, causes: [], ...(r.flapping ? { flapping: true } : {}) }));
  const badHost = (h: string): string[] => infraFindings.filter(f => f.host && shortHost(f.host) === shortHost(h) && f.state === 'fail').map(f => `${f.id} ${INFRA_KO[f.sign as InfraClass]} ${f.why}`);
  const health: AgentHealth[] = rows.map(v => {
    const signs = signsOf(v, policy, prev.unread[v.id] ?? null, fleet)
      .map(reading => assessSignal(`${v.id}:${reading.sign}`, reading));
    return { id: v.id, address: v.address, owner: v.owner, host: v.host, grade: gradeOf(signs, policy), signs, unread: v.unread };
  });
  const coordFindings: Finding[] = health.flatMap(h => h.signs.filter((s): s is SignReading & { state: 'warn' | 'fail' } => s.state === 'warn' || s.state === 'fail')
    .map(s => ({ key: `${h.id}:${s.sign}`, kind: 'coord' as const, id: h.id, address: h.address, owner: h.owner, host: h.host, sign: s.sign, state: s.state, why: s.why, grade: h.grade,
      causes: s.sign === 'alive' || s.sign === 'acting' || s.sign === 'wired' ? badHost(h.host) : [] })));
  const findingsNow = [...coordFindings, ...infraFindings];
  const nowKeys = new Set(findingsNow.map(f => f.key));
  // what was actually MEASURED this cycle, by finding key (review fix 2): ok · warn · fail · unknown — absent = not measured at all.
  // Only ok/warn heals or clears; unknown / absent (dump row missing · ledger unreadable · host down so its disk is not read) keeps it open.
  // accounts are only listed when bad — an account row read ok this cycle reads as keys ok
  if (infraSrc?.ok && sourceFresh) for (const r of infraSrc.rows) {
    const key = `account:${r.kind}:${r.id}:keys`;
    if ((r.kind !== 'account' && r.kind !== 'credential') || measured.has(key)) continue;
    const state = policy.infra.classes.keys.okStatus.includes(r.status.toLowerCase()) ? 'ok' : 'unknown';
    measured.set(key, state);
    if (state === 'ok') delete unknownSince[key];
  }
  const healedNow = (key: string): boolean => { const m = measured.get(key); return m === 'ok' || m === 'warn'; };
  // a warn that becomes a fail is a new episode (worse) — the key stays, the state is remembered · a flapping host's swing is not
  const newFindings = findingsNow.filter(f => !prev.open[f.key] || (prev.open[f.key]!.state === 'warn' && f.state === 'fail' && !f.flapping));
  const cleared = Object.keys(prev.open).filter(k => !nowKeys.has(k) && measured.get(k) === 'ok');
  const graded = health.filter(h => h.grade !== null);
  const worsened = [...health.map(h => ({ id: h.id, g: h.grade })), ...hosts.map(h => ({ id: `${h.kind}:${h.subject}`, g: h.grade }))]
    .filter(x => x.g !== null && prev.grades[x.id] !== undefined && GRADE_RANK[x.g!] > GRADE_RANK[prev.grades[x.id] ?? 'healthy'])
    .map(x => ({ id: x.id, from: prev.grades[x.id] ?? null, to: x.g! }));
  // prescriptions: verify the open ones · open one per new fail finding (warns are watched, not prescribed)
  const rx: Prescription[] = [];
  const open: Record<string, Prescription> = {};
  const escalated: Record<string, Prescription> = {};
  for (const [key, p] of Object.entries(prev.prescriptions)) {
    // GUARDIAN's report for this row (its consumption ledger · #42826) — the measurement still decides; the report says who did what
    const c = consumedFor(consumed?.rows ?? [], p);
    const cx = c ? { consumed: { executed: c.executed, by: c.by, trail: c.trail, at: c.at, ...(c.before !== undefined ? { before: c.before, after: c.after ?? null } : {}) } } : {};
    if (p.kind === 'infra' && p.sign === 'reach' && p.action === 'hold-out-of-placement' && retired.has(p.host)) {
      rx.push({ ...p, ...cx, state: 'resolved', at, verifyWhy: retiredHosts.has(p.host) ? 'retired: host registry' : 'retired: host observation' });
      continue;
    }
    // «no record» only from a complete read — an unreadable ledger or one longer than the tail window says it does not know
    const by = c ? ` · 수호자 ${c.executed ? '집행' : '집행 불가'}: ${trailLine(c)}` : consumed?.complete ? ' · 수호자 소비 기록 없음' : ' · 수호자 소비 기록 모름(원장 못 읽음 · 읽은 범위 밖)';
    // OP-RX-NO-DEPUTY: a deputy prescription for an agent that declares no deputy can never execute («<agent>: no deputy declared») —
    // while its sign still fails it is closed here and the loop below opens a new episode with routing.no_deputy_prescribe
    if (p.kind === 'coord' && !healedNow(key) && prescribedAction(p.action, p.agent, policy, hasDeputy) !== p.action && findingsNow.some(x => x.key === key && x.state === 'fail')) {
      rx.push({ ...p, ...cx, state: 'resolved', at, verifyWhy: `대리 미선언 — ${policy.noDeputyPrescribe} 로 다시 처방${c ? by : ''}` }); continue;
    }
    const f = findingsNow.find(x => x.key === key);
    const healedState = c?.executed === true ? 'verified' : 'self-healed';
    if (p.state === 'escalated') {
      if (healedNow(key)) {
        rx.push({ ...p, ...cx, state: healedState, at, verifyWhy: `${isReroute(p) ? '재배정 뒤 회복' : '기한 넘긴 뒤 회복'}${c ? by : ''}` });
        continue;
      }
      // After the first card, review once per sign deadline. A late observation never skips a rung.
      const rung = p.rung && nextRung[p.rung];
      if (rung && f && p.kind === 'coord' && !isReroute(p) && nowMs >= Date.parse(p.at) + policy.signs[p.sign as Sign].deadlineMin * 60_000) {
        const row = { ...p, ...cx, rung, at, verifyWhy: `Still failing: ${f.why}` };
        rx.push(row);
        escalated[key] = row;
      } else escalated[key] = p;
      continue;
    }
    if (healedNow(key)) { rx.push({ ...p, ...cx, state: healedState, at, verifyWhy: `${f ? `경고로 내려옴 — ${f.why}` : '징후 정상'}${c ? by : ''}` }); continue; }
    // GUARDIAN could not execute it (unsupported playbook) → re-route to escalate_to now, no waiting for the deadline
    if (c && !c.executed) { const row: Prescription = { ...p, ...cx, state: 'escalated', at, verifyWhy: `수호자 집행 불가 — ${trailLine(c)} · 다른 주인 필요` }; rx.push(row); escalated[key] = row; continue; }
    if (!f || measured.get(key) === 'unknown') {   // unknown / not measured this cycle — never «healed» · past the deadline it goes to OP once, saying it could not be verified
      if (Date.parse(p.deadline) <= nowMs) { const row: Prescription = { ...p, ...cx, state: 'escalated', at, verifyWhy: `기한 지남 · 검증 불가(미측정 — ${measured.get(key) === 'unknown' ? '징후 모름' : '대상 관측 없음'})${by}` }; rx.push(row); escalated[key] = row; continue; }
      open[key] = p; continue;
    }
    if (Date.parse(p.deadline) <= nowMs) {
      const row: Prescription = { ...p, ...cx, state: 'escalated', at, verifyWhy: `기한 지남 · 여전히 ${f.why}${by}`,
        ...(p.kind === 'coord' ? { rung: nextRung[p.rung ?? 'surgery'] ?? 'long-term' } : {}) };
      rx.push(row);
      escalated[key] = row;
      continue;
    }
    open[key] = p;
  }
  for (const f of findingsNow) {
    if (f.state !== 'fail' || open[f.key] || escalated[f.key]) continue;
    const sp = f.kind === 'coord' ? policy.signs[f.sign as Sign] : policy.infra.classes[f.sign as InfraClass];
    const row: Prescription = { v: 1, finding: `${f.key}@${at}`, key: f.key, kind: f.kind, agent: f.id, address: f.address, host: f.host, sign: f.sign, why: f.causes.length ? `${f.why} ← ${f.causes.join(' · ')}` : f.why,
      ...(f.kind === 'coord' ? { rung: 'surgery' as const } : {}),
      action: f.kind === 'coord' ? prescribedAction(sp.prescribe, f.id, policy, hasDeputy) : sp.prescribe, restorer: policy.restorer, deputy: policy.deputy, openedAt: at, deadline: new Date(nowMs + sp.deadlineMin * 60_000).toISOString(), state: 'open', at };
    rx.push(row); open[f.key] = row;
  }
  // mail decisions: cooldown per finding · storms collapse · cap · drills
  const cooled = (k: string): boolean => { const t = Date.parse(prev.carded[k] ?? ''); return Number.isFinite(t) && nowMs - t < policy.cardCooldownMin * 60_000; };
  const newKeys = new Set(newFindings.map(f => f.key));
  // review fix 4: a persisting finding never carded (cut by the card cap · a send that failed) waits in the queue — carded on a later cycle
  // review fix 1: a persisting finding carded longer than renotify_every_min ago is carded again (bounded re-alert · not the flood guard)
  const due = (k: string): boolean => { const t = Date.parse(prev.carded[k] ?? ''); return !Number.isFinite(t) || nowMs - t >= policy.renotifyEveryMin * 60_000; };
  const queued = findingsNow.filter(f => !newKeys.has(f.key) && due(f.key));
  const fresh = [...newFindings.filter(f => !cooled(f.key)), ...queued];
  const bySign = new Map<string, Finding[]>();
  for (const f of fresh) bySign.set(f.sign, [...(bySign.get(f.sign) ?? []), f]);
  const storms = [...bySign.entries()].filter(([, fs]) => fs.length >= policy.stormMin).map(([sign, fs]) => ({ to: policy.escalateTo, sign, findings: fs }));
  const stormed = new Set(storms.flatMap(s => s.findings.map(f => f.key)));
  const ordered = fresh.filter(f => !stormed.has(f.key))
    .sort((a, b) => (b.state === 'fail' ? 1 : 0) - (a.state === 'fail' ? 1 : 0) || GRADE_RANK[b.grade ?? 'healthy'] - GRADE_RANK[a.grade ?? 'healthy']);
  // one card per subject per cycle (the worst finding heads it · the rest ride along) — a never-ran agent fails alive ⊕ wired: one card
  const bySubject = new Map<string, Finding[]>();
  for (const f of ordered) { const k = `${f.kind}:${f.id}`; bySubject.set(k, [...(bySubject.get(k) ?? []), f]); }
  const cards = [...bySubject.values()].slice(0, policy.cardsPerCycleMax)
    .map(([f, ...also]) => ({ to: policy.neverCard.includes(f!.owner) ? policy.digestTo : f!.owner, finding: f!, ...(also.length ? { also } : {}) }));
  const drills = [...new Map([...ordered, ...storms.flatMap(s => s.findings)].filter(f => f.kind === 'coord').map(f => [f.id, f] as const)).values()].slice(0, policy.drillsPerCycleMax);
  // an open finding keeps its last-carded time (the reminder clock) · a closed one keeps it for the cooldown only
  const carded: Record<string, string> = Object.fromEntries(Object.entries(prev.carded).filter(([k, t]) => nowKeys.has(k) || nowMs - Date.parse(t) < policy.cardCooldownMin * 60_000));
  for (const c of cards) for (const f of [c.finding, ...(c.also ?? [])]) carded[f.key] = at;
  for (const s of storms) for (const f of s.findings) carded[f.key] = at;
  const escalations = rx.filter(r => r.state === 'escalated' && prev.prescriptions[rxKey(r)]?.state !== 'escalated');
  const hostsGraded = hosts.filter(h => h.kind === 'host' && h.grade !== null);
  const hostsHealthy = hostsGraded.filter(h => h.grade === 'healthy').length;
  const healthy = graded.filter(h => h.grade === 'healthy').length;
  const worst = [...graded.filter(h => h.grade !== 'healthy').map(h => ({ name: h.address, grade: h.grade! })),
    ...hosts.filter(h => h.grade !== null && h.grade !== 'healthy').map(h => ({ name: h.subject, grade: h.grade! }))]
    .sort((a, b) => GRADE_RANK[b.grade] - GRADE_RANK[a.grade] || a.name.localeCompare(b.name));
  const openMap: Record<string, { since: string; state: 'warn' | 'fail' }> = {};
  for (const f of findingsNow) {
    const prior = prev.open[f.key];
    const state = measured.get(f.key) === 'unknown' && prior ? prior.state : f.state;
    openMap[f.key] = { since: prior?.since ?? at, state };
  }
  const retiredReachKeys = new Set(policy.infra.classes.reach.prescribe === 'hold-out-of-placement'
    ? [...retired].map(host => `host:${host}:reach`) : []);
  for (const k of retiredReachKeys) delete unknownSince[k];
  // Retirement closes this placement episode, not the host's other unknown findings.
  for (const [k, o] of Object.entries(prev.open)) if (!openMap[k] && !retiredReachKeys.has(k) && measured.get(k) !== 'ok') openMap[k] = o;   // not measured ok → no false «cleared»
  const reach: Record<string, readonly boolean[]> = { ...prev.reach };
  const reachKnown = (st: string): boolean => policy.infra.classes.reach.okStatus.includes(st.toLowerCase()) || policy.infra.classes.reach.failStatus.includes(st.toLowerCase());
  if (infraSrc?.ok && sourceFresh) for (const r of infraSrc.rows) if (r.kind === 'host' && reachKnown(r.status)) reach[r.id] = [...(prev.reach[r.id] ?? []), policy.infra.classes.reach.okStatus.includes(r.status.toLowerCase())].slice(-policy.infra.flapCycles);
  const state: CycleState = {
    v: 1, at, open: openMap, carded, unknownSince,
    unread: { ...prev.unread, ...Object.fromEntries(health.map(h => [h.id, h.unread])) },
    grades: { ...prev.grades, ...Object.fromEntries(health.map(h => [h.id, h.grade])), ...Object.fromEntries(hosts.map(h => [`${h.kind}:${h.subject}`, h.grade])) },
    reach, prescriptions: { ...open, ...escalated }, lastRollupAt: prev.lastRollupAt,
  };
  return {
    at, health, hosts,
    federation: { share: graded.length + hostsGraded.length ? (healthy + hostsHealthy) / (graded.length + hostsGraded.length) : null,
      healthyShare: graded.length ? healthy / graded.length : null, graded: graded.length, healthy,
      hostShare: hostsGraded.length ? hostsHealthy / hostsGraded.length : null, hostsGraded: hostsGraded.length, hostsHealthy, worst },
    unmeasured: INFRA_CLASSES.filter(c => !policy.infra.classes[c].measured),
    newFindings, worsened, cleared, prescriptions: rx, outbox: { cards, storms, escalations, drills }, state,
  };
}

// ── texts ───────────────────────────────────────────────────────────────────────────────────────────────────────────────

const pct = (x: number | null): string => (x === null ? '?' : `${Math.round(x * 100)}%`);
export const gradeCell = (g: Grade | null): string => (g === null ? '?' : GRADE_KO[g]);
const signKo = (f: Pick<Finding, 'kind' | 'sign'>): string => (f.kind === 'coord' ? SIGN_KO[f.sign as Sign] : INFRA_KO[f.sign as InfraClass]);
const meansOf = (f: Pick<Finding, 'kind' | 'sign'>, policy: HomeostasisPolicy): { means: string; prescribe: string; deadlineMin: number } =>
  (f.kind === 'coord' ? policy.signs[f.sign as Sign] : policy.infra.classes[f.sign as InfraClass]);

/** One owner card (one finding · the drill page path). */
/** `action` = the prescription row this cycle holds for the finding (OP-RX-NO-DEPUTY: a no-deputy agent's row is not the table's
 *  action) · absent = the table's. */
export function cardText(f: Finding, policy: HomeostasisPolicy, drill: string | null, voice: string, also: readonly Finding[] = [], action?: string): string {
  const sp = meansOf(f, policy);
  return [`[${voice} · 항상성 진단] ${f.address} ${gradeCell(f.grade)} — ${signKo(f)} ${f.state === 'fail' ? '실패' : '경고'}: ${f.why}`,
    ...(also.length ? [`같이: ${also.map(a => `${signKo(a)} ${a.state === 'fail' ? '실패' : '경고'} — ${a.why}`).join(' · ')}`] : []),
    ...(f.causes.length ? [`원인 후보(인프라): ${f.causes.join(' · ')}`] : []),
    `징후: ${sp.means}`,
    f.state === 'fail' ? `처방: ${action ?? sp.prescribe} → ${policy.restorer} 원장 행 (대리 ${policy.deputy}) · 기한 ${sp.deadlineMin}분 · 다음 주기에 검증` : '처방 없음(경고 — 다음 주기 다시 봄)',
    ...(drill ? [`깊은 덤프: ${drill}`] : []), f.kind === 'coord' ? `확인: eln loop dump --agent ${f.id}` : '확인: eln loop probe'].join('\n');
}

/** One storm card (≥ storm_min new findings of one sign/class in one cycle). */
export function stormText(s: Outbox['storms'][number], voice: string): string {
  const f0 = s.findings[0]!;
  return `[${voice} · 항상성 폭풍] ${signKo(f0)} 새 징후 ${s.findings.length}건 한 주기 — ${s.findings.slice(0, 8).map(f => f.address).join(' · ')}${s.findings.length > 8 ? ` 외 ${s.findings.length - 8}` : ''} · 공통 원인부터(예: 키·구독 401) · 처방 행은 각자 수호자 원장 · 확인: eln loop probe`;
}

/** The one-line federation number (rollup · digest head · fed snapshot). */
export function homeostasisLine(d: Pick<Diagnosis, 'at' | 'federation'>, max = 5): string {
  const f = d.federation;
  return `연방 항상성 ${pct(f.share)} (건강 ${f.healthy + f.hostsHealthy}/${f.graded + f.hostsGraded}) · 조율자 ${pct(f.healthyShare)} (${f.healthy}/${f.graded}) · 호스트 ${pct(f.hostShare)} (${f.hostsHealthy}/${f.hostsGraded})${f.worst.length ? ` · 나쁜 순 ${f.worst.slice(0, max).map(h => `${h.name} ${GRADE_KO[h.grade]}`).join(' · ')}` : ''} · ${d.at.slice(11, 16)}Z`;
}

/** The one COS digest per cycle (null = nothing changed this cycle → no mail). */
export function digestText(d: Diagnosis, voice: string, page: string | null): string | null {
  const opened = d.prescriptions.filter(p => p.state === 'open').length; const verified = d.prescriptions.filter(p => p.state === 'verified').length; const selfHealed = d.prescriptions.filter(p => p.state === 'self-healed').length; const escRows = d.outbox.escalations; const esc = escRows.length; const rer = escRows.filter(isReroute).length;
  if (!d.newFindings.length && !d.worsened.length && !d.cleared.length && !esc && !verified && !selfHealed) return null;
  return [`[${voice} · 항상성 요약] ${homeostasisLine(d)}`,
    `새 징후 ${d.newFindings.length}${d.newFindings.length ? ` — ${d.newFindings.slice(0, 6).map(f => `${f.address} ${signKo(f)}`).join(' · ')}` : ''} · 나빠짐 ${d.worsened.length} · 회복 ${d.cleared.length}${d.cleared.length ? ` — ${d.cleared.slice(0, 6).join(' · ')}` : ''}`,
    `처방(수호자 원장) 새로 ${opened} · 검증 닫힘 ${verified} · Self-healed ${selfHealed} · 기한 넘김 ${esc - rer} · 재배정 ${rer} · 카드 ${d.outbox.cards.length} · 폭풍 ${d.outbox.storms.length}`, ...(page ? [`한 장: ${page}`] : [])].join('\n');
}

/** An escalation before the deadline = a re-route (GUARDIAN could not execute it) — not an overdue prescription. */

/** The escalation card (a prescription past its deadline still failing · or one GUARDIAN could not execute) — to escalate_to. */
export function escalationText(p: Prescription, voice: string): string {
  return `[${voice} · ${isReroute(p) ? '처방 재배정(수호자 집행 불가)' : '처방 기한 넘김'}] ${p.address} ${p.sign} — ${p.verifyWhy ?? p.why} · 처방 ${p.action} → ${p.restorer}(대리 ${p.deputy}) · 열림 ${p.openedAt.slice(11, 16)}Z · 기한 ${p.deadline.slice(11, 16)}Z${p.rung ? ` · Rung: ${p.rung}` : ''}`;
}

const rank = (g: Grade | null): number => (g ? GRADE_RANK[g] : -1);
function sortedHealth(d: Diagnosis): AgentHealth[] {
  return [...d.health].sort((a, b) => rank(b.grade) - rank(a.grade) || a.address.localeCompare(b.address));
}

/** Shared by WATCH and loop probe. Keep the escalation guard separate from the seven vital signs. */
export function homeostasisView(d: Diagnosis) {
  // Active episodes must stay visible on quiet cycles; this cycle's transitions override their prior state.
  const prescriptions = new Map(Object.values(d.state.prescriptions).map(p => [p.finding, p]));
  for (const p of d.prescriptions) prescriptions.set(p.finding, p);
  const signs = SIGNS.filter(s => s !== 'escalation_route');
  const vitals = sortedHealth(d).flatMap(h => signs.map(sign => {
    const r = h.signs.find(x => x.sign === sign);
    return { address: h.address, sign, state: r?.state ?? 'unknown', why: r?.why ?? 'No reading', grade: h.grade };
  }));
  return { vitals, prescriptionRows: [...prescriptions.values()] };
}

export function renderHomeostasisMd(d: Diagnosis, view = homeostasisView(d)): string {
  const sym: Readonly<Record<SignState, string>> = { ok: '·', warn: '△', fail: '✕', unknown: '?' };
  const cell = (r: { state: SignState; why: string } | undefined): string => (!r ? '' : r.state === 'ok' ? sym.ok : `${sym[r.state]} ${r.why.replace(/\|/gu, '/')}`);
  const health = sortedHealth(d);
  const out = [`# 연방 항상성 — ${d.at}`, '', `- ${homeostasisLine(d, 20)}`, `- 새 징후 ${d.newFindings.length} · 나빠짐 ${d.worsened.length} · 회복 ${d.cleared.length} · Prescription rows ${view.prescriptionRows.length} · verified ${view.prescriptionRows.filter(p => p.state === 'verified').length} · self-healed ${view.prescriptionRows.filter(p => p.state === 'self-healed').length}`,
    ...(d.unmeasured.length ? [`- 미측정(원천 없음): ${d.unmeasured.map(c => INFRA_KO[c]).join(' · ')}`] : []), '',
    '## Coordinator vital signs', '', '| Address | Sign | State | Evidence | Grade |', '|---|---|---|---|---|'];
  const safe = (text: string): string => text.replace(/\|/gu, '/').replace(/[\r\n]+/gu, ' ');
  for (const r of view.vitals) {
    out.push(`| ${safe(r.address)} | ${r.sign} | ${r.state} | ${safe(r.why)} | ${r.grade ?? 'unknown'} |`);
  }
  out.push('', '## Escalation route', '', '| Address | State | Evidence |', '|---|---|---|');
  for (const h of health) {
    const r = h.signs.find(x => x.sign === 'escalation_route');
    out.push(`| ${safe(h.address)} | ${r?.state ?? 'unknown'} | ${safe(r?.why ?? 'No reading')} |`);
  }
  if (d.hosts.length) {
    const cls = INFRA_CLASSES.filter(c => c !== 'ledger' && d.hosts.some(h => h.readings.some(r => r.cls === c)));
    out.push('', '## 인프라 위생 (호스트 · 계정)', '');
    if (cls.length) {
      out.push(`| 등급 | 대상 | ${cls.map(c => INFRA_KO[c]).join(' | ')} |`, `|---|---|${cls.map(() => '---').join('|')}|`);
      for (const h of d.hosts.filter(x => x.kind !== 'source').sort((a, b) => rank(b.grade) - rank(a.grade) || a.subject.localeCompare(b.subject))) {
        out.push(`| ${gradeCell(h.grade)} | ${h.subject} | ${cls.map(c => cell(h.readings.find(r => r.cls === c))).join(' | ')} |`);
      }
    }
    const src = d.hosts.find(h => h.kind === 'source');
    if (src) out.push('', `원천: ${src.readings.map(r => r.why).join(' · ')}`);
  }
  if (view.prescriptionRows.length) out.push('', '## Prescriptions', '',
    '| Finding | State | Action | Restorer | Deputy | Deadline | Evidence |', '|---|---|---|---|---|---|---|',
    ...view.prescriptionRows.map(p => `| ${safe(p.finding)} | ${p.state} | ${safe(p.action)} | ${safe(p.restorer)} | ${safe(p.deputy)} | ${p.deadline} | ${safe(p.verifyWhy ?? p.why)} |`));
  return `${out.join('\n')}\n`;
}

/** The deep drill page of one agent (the last cases · inbox oldest · KPI history · lessons cited ⊕ the full dump page). */
export function renderDrillMd(f: Finding, agentMd: string, extra: {
  cases: ReadonlyArray<{ at: string; kind: string; subject: string; why: string }>; inboxOldest: ReadonlyArray<{ id: number; at: string; peer: string; body: string }>;
  kpiHistory: ReadonlyArray<{ at: string; v: number | null }>; lessons: ReadonlyArray<{ id: string; status: string; text: string }>;
}): string {
  const cut = (s: string, n = 160): string => { const l = s.replace(/\s+/gu, ' ').trim(); return l.length > n ? `${l.slice(0, n - 1)}…` : l; };
  return [`# 깊은 덤프 — ${f.address} · ${signKo(f)} ${f.state === 'fail' ? '실패' : '경고'}`, '', `> ${f.why}`, ...(f.causes.length ? ['', `> 원인 후보(인프라): ${f.causes.join(' · ')}`] : []), '',
    '## 마지막 사례', '', ...(extra.cases.length ? extra.cases.map(c => `- ${c.at} · ${c.kind} · ${cut(c.subject, 60)} — ${cut(c.why)}`) : ['- (없음)']), '',
    '## 받은편지함 가장 오래된 것', '', ...(extra.inboxOldest.length ? extra.inboxOldest.map(m => `- #${m.id} ${m.at} ← ${m.peer}: ${cut(m.body)}`) : ['- (없음)']), '',
    '## KPI 이력', '', ...(extra.kpiHistory.length ? [extra.kpiHistory.map(h => `${h.at.slice(11, 16)}=${h.v ?? '?'}`).join(' · ')] : ['- (없음)']), '',
    '## 인용된 교훈', '', ...(extra.lessons.length ? extra.lessons.map(l => `- ${l.id} [${l.status}] ${cut(l.text)}`) : ['- (없음)']), '',
    '---', '', agentMd].join('\n');
}
