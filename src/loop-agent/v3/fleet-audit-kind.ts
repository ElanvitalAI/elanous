import { assessOutcome, outcomePolicy, readOutcomes, reportOutcomeFindings, type Evidence } from '../../kit/fleet-audit/outcomes.js';
// LOOP-AGENT v3 executor kind `fleet-audit.observe` — audit a fleet of loop agents (SUPERVISOR-AUDITOR-LOOP · 0.3.39 ·
// 대표 11-28 16:5x «스스로 돌아가도록» · 08:4x «신규 감독 = 플러그인»).
//
// S: the hourly supervisor audit and the 15-min live check ran in a Claude session cron (shell + `eln loop agent <id>` text).
// C: a new supervisor is a plugin — an agent.yaml instance on a shared kind, no agent-specific TS. Any agent.yaml whose body
//    entry node is this kind gets this body (src/loop-agent/registry.ts registerKindBody): an HQ auditor today, a kingdom's own
//    fleet auditor tomorrow, each with its own policies.
// A: observe = kit/fleet-audit over every agent home (memory.ts · journal.ts readers) ⊕ the trigger registry rows → KPI
//    `watch_only_agents` ⊕ one subject per flagged agent · plan = the kit ladder (≤ heal_max_per_tick) ⊕ one `report` per tick
//    ⊕ `notify-red` once per red episode · actions = the doors: `refire` (trigger registry requestFire — the registry's own tick
//    runs it) · `owner-card` (deduped mail to the agent's L0 with its top refusal) · `l0-hand` (✋ to this agent's L0) ·
//    `report` (ledger file ⊕ HQ bus status line ⊕ the hourly OP summary mail) · `notify-red` (OP mail ⊕ telegram, once).
//
// 세 얼굴: 관측 = the homes and the registry (fail open: an unreadable fleet = KPI «모름», never 0) / 판단 근거 = the agent.yaml
//          policies through pn() (kit fleetPolicy) / 수복과 인계 = the ladder (each rung once per episode · rung_wait_min apart)
//          ⊕ red → OP ⊕ telegram once · every door is a port (sims inject them · live = the existing doors below).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { BodyEnv } from '../registry.js';
import type { ActionResult, AgentBody, Observation, PlannedAction, Subject } from '../runtime.js';
import { agentHome } from '../memory.js';
import { journalDir, readJournal } from '../journal.js';
import { pn } from '../policy-context.js';
import {
  fleetPolicy, healPlan, hourKey, judgeFleet, ledgerTable, noteRung, readAuditMemory, readElanSimPassRates, readFleetReading, reassessKpiState, redStep, rollScores, summaryLines, writeAuditMemory,
  flagKo, whyLine, withListed, type AuditMemory, type ElanSimPassRate, type FleetFlag, type FleetMember, type FleetPolicy, type FleetReading, type FleetVerdict, type HealStep,
} from '../../kit/fleet-audit/index.js';
import {
  appendSupAgenda, readSupAgenda, readSupReportPolicy, renderSupPage, supCard, supFailedBy, supOverlaps, supPaths, supProposals, supRows, supSlot, type SupReportPolicy,
} from '../../kit/fleet-audit/sup-report.js';
import { recordKingdomsAuditTick } from '../../kit/fleet-audit/kingdoms-stability.js';
import { effectRatio, opProxyCount, raiseFailures, readAcctPolicy, tickRunRatio, unansweredMailByRecipient, type AccountabilityFacts, type AcctPolicy } from '../../kit/fleet-audit/accountability.js';

/** The seat-state root (the SUP page dir is under it) — the one resolver the wake doors use. */
const seatStateRoot = (): string => (require('../../loops/msg-wake.js') as typeof import('../../loops/msg-wake.js')).resolveSeatStateRoot();

import { answerAuditOwnerInbox } from './audit-owner-inbox.js';

import { cardLabel, postedMsgRef } from '../posted-ref.js';
/** AUD-OWNER-CARD-MSG0: one reading for a posted id — kit at loop-agent/posted-ref.ts (re-exported for the scenes). */
export { cardLabel };

export const FLEET_AUDIT_KIND = 'fleet-audit.observe';

export interface FleetAuditDeps {
  independent?(now: Date): ReadonlyMap<string, Evidence>;
  answered?(marker: string, owner: string): boolean;
  /** The fleet to audit (self excluded) · null = the definitions / registry could not be read. */
  members(): FleetMember[] | null;
  reading(m: FleetMember, now: Date, windowMin: number): FleetReading | null;
  /** Ask the trigger registry to run `trigger` on its next tick. */
  refire(trigger: string, reason: string, now: Date): { ok: boolean; line: string };
  /** Deduped mail from this agent (null = already sent · false = could not send). */
  post(key: string, to: string, body: string, kind: string): number | string | null | false;
  /** One status line into the HQ bus space (deduped by key). */
  bus(key: string, body: string, now: Date): 'posted' | 'duplicate' | 'failed';
  /** Optional body-room summary override for isolated scenes; live ticks read the world ledger. */
  bodyRoom?(now: Date): string | undefined;
  /** The CEO channel (telegram) — true = delivered. */
  notify(line: string, key: string): Promise<boolean> | boolean;
  /** KPI-OWNERS (대표 11-29 16:2x): the accountability line — unowned KPIs · detectors nobody owns · detect→act ratio
   *  (kit/supervisor-index/owners) over `windowH` · absent = not wired (sims that do not exercise it). */
  owners?(now: Date, windowH: number): string;
  /** Answer audit requests from this tick's readings on the existing report action. */
  answerInbox?(now: Date, verdicts: readonly FleetVerdict[]): number;
  /** OUTCOME-CHECK-ONE: walk the result contracts doors registered (checker = this auditor · kit/outcome-check) — met → closed ·
   *  deadline → retry → incident owned by the issuer (2nd → coordinator) · unreadable → «미측정» — and return the fact line.
   *  Absent = not wired (sims that do not exercise it). */
  outcomes?(now: Date): Promise<string> | string;
  /** SUP-AUDIT-KPI-REPLACE: the five accountability facts per member (OP proxy · effect · tick run · overdue prescriptions) —
   *  one read per tick for the whole fleet · a member missing from the map = «모름». Absent = not wired (old verdict). */
  accountability?(members: readonly FleetMember[], now: Date, policy: AcctPolicy, windowMin: number): ReadonlyMap<string, AccountabilityFacts>;
  /** SUP-AUDIT-KPI-REPLACE: the acct policy (graphs/policies/sup-audit-kpi.yaml) — absent = the shipped file. */
  acctPolicy?(): { policy: AcctPolicy | null; error: string | null };
  /** RCA A3 ①: refused outcome-incident raises in the window (kit/fleet-audit/accountability raiseFailures) · null = unreadable. */
  raiseFailures?(now: Date, policy: AcctPolicy, windowMin: number): { n: number; last: string | null } | null;
  /** AUD-SUP-REPRESENTATIVE (대표 11-30 10:3x): the «SUP 한 장» doors (graphs/policies/sup-report.yaml · kit/fleet-audit/sup-report) —
   *  absent = not wired (sims that do not exercise it · the page is off). */
  sup?: SupDeps;
  /** ELAN-SIM-AUDIT-AXIS: per-ELAN expectation-table pass rates (absent = not wired). */
  simPassRates?(now: Date): ReadonlyMap<string, ElanSimPassRate>;
  /** AUD-FALSE-GREEN-WORLD-CROSSCHECK: cross-check liaison-map primary_kpi against dashboard figures (null = unmeasured). */
  worldPrimaryKpi?(m: FleetMember, now: Date, windowMin: number): { readonly ok: boolean | null; readonly value?: number; readonly direction?: 'lower' | 'higher'; readonly target?: number } | null;
  effectReading?(m: FleetMember, now: Date): { value: number; direction: 'lower' | 'higher'; target?: number } | null;
  /** Start the recovery intake with the measured KPI target; repairGoal alone is only the repair ledger entry. */
  scopedRecovery?(organ: string, target: number, evidence: string, now: Date): string;
  repairGoal?(organ: string, evidence: string, now: Date): 'opened' | 'already-open';
}

type EffectAction = { action: string; target: string; what: string };
type FailedEffectAction = { action: string; target: string; what: string; reason: string | null };
type EvidenceStatus = 'acted' | 'failed' | 'idle' | 'unavailable';
type EffectRound = {
  at: string;
  actions: EffectAction[] | null;
  failedActions?: FailedEffectAction[];
  evidenceStatus?: EvidenceStatus;
  before: number | null;
  after: number | null;
  change: number | null;
  target: number | null;
};
type EffectRecord = { id: string; consecutiveBreaches: number; ineffective: number; at: string; value: number | null; direction: 'lower' | 'higher' | null; target: number | null; rounds: EffectRound[]; requests: string[] };

function readOrganRoundEvidence(home: string, agentId: string, sinceMs: number, untilMs: number): Pick<EffectRound, 'actions' | 'failedActions' | 'evidenceStatus'> {
  if (agentId !== 'heal') {
    try {
      return {
        actions: readJournal(home, sinceMs, untilMs).filter(x => x.status === 'acted').map(x => ({ action: x.action, target: x.target, what: x.what })),
      };
    } catch {
      return { actions: null };
    }
  }
  let journalPresent = false;
  let journalRows: ReturnType<typeof readJournal> = [];
  let journalUnreadable = false;
  const jDir = journalDir(home);
  if (existsSync(jDir)) {
    journalPresent = true;
    try { journalRows = readJournal(home, sinceMs, untilMs); }
    catch { journalUnreadable = true; }
  }
  let logPresent = false;
  let logUnreadable = false;
  const logActed: EffectAction[] = [];
  const logFailed: FailedEffectAction[] = [];
  let rawLog: string | null = null;
  try {
    rawLog = readFileSync(join(home, 'heal-actions.jsonl'), 'utf8');
    logPresent = true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code !== 'ENOENT') logUnreadable = true;
  }
  if (rawLog !== null) {
    for (const line of rawLog.split('\n')) {
      if (!line.trim()) continue;
      let row: {
        at?: string; outcome?: string; error?: string; failure?: string | number;
        host?: string; kind?: string; actions?: string[]; ready?: boolean;
        closed?: boolean; back?: string[]; detail?: string; proof?: string;
      };
      try {
        row = JSON.parse(line) as typeof row;
        if (!row || typeof row !== 'object' || Array.isArray(row)) { logUnreadable = true; break; }
      } catch {
        logUnreadable = true;
        break;
      }
      const t = Date.parse(row.at ?? '');
      if (!Number.isFinite(t) || t < sinceMs || t > untilMs) continue;
      const succeeded = row.ready === true || row.closed === true || (Array.isArray(row.back) && row.back.length > 0);
      const actionName = row.outcome === 'error'
        ? 'heal-tick'
        : row.closed
          ? 'close-gone-host'
          : row.kind === 'cap-gap'
            ? 'restore-bundle'
            : 'restore-host';
      const target = String(
        row.host
        ?? (Array.isArray(row.back) && row.back.length ? row.back.join(',') : undefined)
        ?? row.failure
        ?? (row.outcome === 'error' ? 'heal-loop.yaml' : 'heal'),
      );
      if (succeeded) {
        const what = Array.isArray(row.actions) && row.actions.length
          ? row.actions.join(', ')
          : Array.isArray(row.back) && row.back.length
            ? `restored ${row.back.join(', ')}`
            : String(row.proof ?? row.detail ?? 'restored');
        logActed.push({ action: actionName, target, what });
      } else {
        const reason = String(row.error ?? row.detail ?? 'failed');
        logFailed.push({ action: actionName, target, what: reason, reason });
      }
    }
  }
  let idleTickInWindow = false;
  let lastTickUnreadable = false;
  try {
    const rawTick = readFileSync(join(home, 'last-tick.json'), 'utf8');
    const tick = JSON.parse(rawTick) as { at?: string; processed?: number; outcome?: string };
    const t = Date.parse(tick?.at ?? '');
    if (Number.isFinite(t) && t >= sinceMs && t <= untilMs && tick.processed === 0 && tick.outcome === 'ok') {
      idleTickInWindow = true;
    }
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code !== 'ENOENT') lastTickUnreadable = true;
  }
  if (journalUnreadable || logUnreadable || lastTickUnreadable) {
    return { actions: null, evidenceStatus: 'unavailable' };
  }
  if (!journalPresent && !logPresent && !idleTickInWindow) {
    return { actions: null, evidenceStatus: 'unavailable' };
  }
  const journalActed = journalRows
    .filter(x => x.status === 'acted')
    .map(x => ({ action: x.action, target: x.target, what: x.what }));
  const journalFailed = journalRows
    .filter(x => x.status === 'failed' || x.status === 'refused')
    .map(x => ({ action: x.action, target: x.target, what: x.what, reason: x.reason ?? null }));
  const actions = journalActed.length ? journalActed : logActed;
  const failedActions = journalFailed.length ? journalFailed : logFailed;
  if (actions.length > 0) {
    return { actions, ...(failedActions.length ? { failedActions } : {}), evidenceStatus: 'acted' };
  }
  if (failedActions.length > 0) {
    return { actions: [], failedActions, evidenceStatus: 'failed' };
  }
  return { actions: [], evidenceStatus: 'idle' };
}

export interface SupDeps {
  /** The table · null = off / refused. */
  policy(): SupReportPolicy | null;
  /** The seat-state root (the page dir is under it). */
  seatState(): string;
  /** Result-contract failures in [sinceMs, untilMs) by issuer address ⊕ the global fact line (kit/outcome-check outcomeStats). */
  outcomes(p: SupReportPolicy, sinceMs: number, untilMs: number): { readonly line: string; readonly failedBy: Readonly<Record<string, number>> };
  /** KPI overlaps among the members — `<kpi>:<id>·<id>` (kit/supervisor-index accountability). */
  overlaps(p: SupReportPolicy): string[];
  /** Write the page · false = could not. */
  write(file: string, text: string): boolean;
}

const HEAL_DESCRIBE: Readonly<Record<HealStep['action'], string>> = {
  refire: '틱이 멈춘 루프 에이전트의 트리거를 레지스트리에 한 번 요청한다(다음 레지스트리 틱이 실행 · 목표 확인·재시도·예외 카드는 레지스트리 몫) — 되돌릴 것 없음',
  'owner-card': '보기만 하는(또는 재기동으로 안 돌아온) 루프 에이전트의 L0 에 카드 한 장 — 가장 많은 거절 이유와 확인 명령',
  'l0-hand': '주인 카드 뒤에도 그대로면 이 감사관의 L0 에 ✋ 한 장',
};

export function createFleetAuditBody(env: BodyEnv, deps: FleetAuditDeps = liveFleetAuditDeps(env)): AgentBody {
  const home = agentHome(env.stateRoot, env.card.id);
  const outcomeP = outcomePolicy();
  let verdicts: FleetVerdict[] = []; let steps: HealStep[] = []; let red = { red: false, due: false, sinceMin: null as number | null };
  let mem: AuditMemory = readAuditMemory(home); let policy: FleetPolicy | null = null;
  let effects: Record<string, EffectRecord> = {};
  try { effects = (JSON.parse(readFileSync(join(home, 'fleet-audit.json'), 'utf8')) as { effects?: Record<string, EffectRecord> }).effects ?? {}; } catch { /* first audit */ }
  const saveEffects = () => { (mem as AuditMemory & { effects: Record<string, EffectRecord> }).effects = effects; };

  const observe = (ctx: { now: Date }): Observation => {
    // SUP-AUDIT-KPI-REPLACE: the outcome verdict is on whenever the acct policy reads (graphs/policies/sup-audit-kpi.yaml)
    const ap = deps.acctPolicy ? deps.acctPolicy() : deps.accountability ? readAcctPolicy() : { policy: null, error: null };
    const p = policy = { ...fleetPolicy(pn), acct: ap.policy };
    mem = readAuditMemory(home);
    const members = deps.members();
    if (members === null) { verdicts = []; steps = []; return { kpi: null, subjects: [], facts: ['루프 에이전트 정의·레지스트리 읽기 실패 → 모름'] }; }
    let acct: ReadonlyMap<string, AccountabilityFacts> | null = null; let acctErr: string | null = ap.error;
    if (ap.policy && deps.accountability) { try { acct = deps.accountability(members, ctx.now, ap.policy, p.windowMin); } catch (e) { acctErr = e instanceof Error ? e.message.slice(0, 120) : String(e); } }
    const simRates = deps.simPassRates ? deps.simPassRates(ctx.now) : null;
    const primaryBreachSince = (mem.primaryBreachSince ??= {});
    const readings: FleetReading[] = []; const unread: string[] = []; const readErrors: string[] = [];
    const measured = new Map<string, { value: number; direction: 'lower' | 'higher'; target?: number } | null>();
    for (const m of members) {
      let r: FleetReading | null = null;
      try { r = deps.reading(m, ctx.now, p.windowMin); }
      catch (e) { readErrors.push(`${m.id}: ${String(e).slice(0, 120)}`); }
      if (r) {
        const withAcct = acct?.has(m.id) ? { ...r, acct: acct.get(m.id)! } : r;
        const simPassRate = simRates?.get(m.id) ?? null;
        const withSim = simPassRate !== null ? { ...withAcct, simPassRate } : withAcct;
        let wp: { readonly ok: boolean | null; readonly value?: number; readonly direction?: 'lower' | 'higher'; readonly target?: number } | null = null;
        if (deps.worldPrimaryKpi) { try { wp = deps.worldPrimaryKpi(m, ctx.now, p.windowMin); } catch { wp = null; } }
        try { measured.set(m.id, deps.effectReading ? deps.effectReading(m, ctx.now) : wp && typeof wp.value === 'number' && wp.direction && typeof wp.target === 'number' ? { value: wp.value, direction: wp.direction, target: wp.target } : null); } catch { measured.set(m.id, null); }
        if (wp?.ok === false) {
          primaryBreachSince[m.id] ??= ctx.now.toISOString();
          readings.push(reassessKpiState(withSim, { ok: false, breachSince: withSim.breachSince ?? primaryBreachSince[m.id] }));
        } else if (wp?.ok === true) {
          delete primaryBreachSince[m.id];
          readings.push(reassessKpiState(withSim, { ok: true }));
        } else {
          readings.push(withSim);
        }
      } else { unread.push(m.id); const record = effects[m.id]; if (record) { record.consecutiveBreaches = 0; record.ineffective = 0; record.at = ctx.now.toISOString(); record.value = null; record.direction = null; record.target = null; } }
    }
    if (ap.policy) for (const r of readings) {
      const now = ctx.now.toISOString(); const sample = measured.get(r.id) ?? null;
      const valid = sample && Number.isFinite(sample.value) ? sample : null;
      const scopedTarget = valid && typeof valid.target === 'number' && Number.isFinite(valid.target) ? valid.target : null;
      const prev = effects[r.id];
      if (prev?.at === now) continue;
      const record: EffectRecord = prev ?? { id: r.id, consecutiveBreaches: 0, ineffective: 0, at: now, value: null, direction: null, target: null, rounds: [], requests: [] };
      record.requests = record.requests.filter(t => Date.parse(t) > +ctx.now - 86_400_000 && Date.parse(t) <= +ctx.now);
      if (r.kpiState === 'breach') {
        record.consecutiveBreaches++;
        if (prev && record.consecutiveBreaches > 1 && Date.parse(prev.at) < +ctx.now) {
          const ev = readOrganRoundEvidence(agentHome(env.stateRoot, r.id), r.id, Date.parse(prev.at) + 1, +ctx.now);
          const actions = ev.actions;
          const before = prev.value; const after = valid?.value ?? null;
          const change = before !== null && after !== null && prev.direction === valid?.direction ? after - before : null;
          record.rounds.push({
            at: now,
            actions,
            ...(ev.failedActions ? { failedActions: ev.failedActions } : {}),
            ...(ev.evidenceStatus ? { evidenceStatus: ev.evidenceStatus } : {}),
            before,
            after,
            change,
            target: scopedTarget,
          });
          record.rounds = record.rounds.slice(-ap.policy.effectRepair.rounds);
          if (actions === null || change === null) record.ineffective = 0;
          else if (actions.length === 0) record.ineffective++;
          else if (valid!.direction === 'lower' ? change >= 0 : change <= 0) record.ineffective++;
          else record.ineffective = 0;
          if (record.ineffective >= ap.policy.effectRepair.rounds && record.requests.length < ap.policy.effectRepair.dailyLimit && (!deps.scopedRecovery || scopedTarget !== null)) {
            try {
              const evidence = deps.scopedRecovery
                ? JSON.stringify({ target: scopedTarget, rounds: record.rounds })
                : JSON.stringify(record.rounds.map(({ target: _target, ...round }) => round));
              if (deps.scopedRecovery && scopedTarget !== null) deps.scopedRecovery(r.id, scopedTarget, evidence, ctx.now);
              const repair = deps.repairGoal?.(r.id, evidence, ctx.now);
              // An already-open repair still owns this incident; without a request marker every tick re-records it.
              if (repair === 'opened' || repair === 'already-open') record.requests.push(now);
            } catch { /* retry on next measured round */ }
          }
        }
      } else if (r.kpiState === 'ok') { record.consecutiveBreaches = 0; record.ineffective = 0; record.rounds = []; }
      else { record.consecutiveBreaches = 0; record.ineffective = 0; }
      record.at = now; record.value = valid?.value ?? null; record.direction = valid?.direction ?? null; record.target = scopedTarget;
      effects[r.id] = record;
    }
    const independent = deps.independent?.(ctx.now);
    verdicts = judgeFleet(readings.map(r => ({ ...r, auditOutcome: assessOutcome(r, independent?.get(r.id), outcomeP) })), p, ctx.now);
    rollScores(mem, verdicts, ctx.now);
    steps = healPlan(verdicts, mem, p, ctx.now);
    // the KPI counts the sick (watch-only ⊂ sick): with the acct policy on, a busy agent with a long red KPI is not «healthy»
    const watchOnly = verdicts.filter(v => v.health === 'sick').length;
    red = redStep(mem, watchOnly, p, ctx.now);
    let rf = '';
    if (ap.policy && deps.raiseFailures) { const x = (() => { try { return deps.raiseFailures!(ctx.now, ap.policy!, p.windowMin); } catch { return null; } })(); rf = x === null ? ' · 사건 올리기 실패 모름' : x.n ? ` · 사건 올리기 실패 ${x.n} (최근 ${x.last?.slice(0, 80)})` : ''; }
    saveEffects(); writeAuditMemory(home, mem);
    const subjects: Subject[] = verdicts.filter(v => v.flags.length).map(v => ({ id: v.id, kind: v.flags[0]!, summary: `${v.flags.map(flagKo).join(' · ')} · ${whyLine(v)}`.slice(0, 240), ...(v.tickAgeMin !== null ? { ageMin: v.tickAgeMin } : {}) }));
    const auditAge = mem.lastAuditAt ? Math.round((ctx.now.getTime() - Date.parse(mem.lastAuditAt)) / 60_000) : null;
    const n = (f: FleetFlag) => verdicts.filter(v => v.flags.includes(f)).length;
    const facts = [
      `루프 에이전트 ${members.length} · 읽음 ${readings.length}${unread.length ? ` · 못 읽음 ${unread.join(',')}` : ''} · 보기만 함 ${n('watch-only')}${ap.policy ? ` · 아픔 ${verdicts.filter(v => v.health === 'sick').length} · 저하 ${verdicts.filter(v => v.health === 'degraded').length}${acct ? '' : ` (책임 지표 모름${acctErr ? `: ${acctErr}` : ''})`}` : ` · 결과 판정 꺼짐(${acctErr ?? '정책 없음'})`}${rf} · 거짓 초록 ${n('false-green')} · 틱 정지 ${n('tick-stale')} · KPI 없음 ${n('kpi-missing')}`,
      ...(deps.owners ? [(() => { try { return `책임 배선: ${deps.owners!(ctx.now, pn('owners_window_h'))}`; } catch (e) { return `책임 배선 모름 — ${e instanceof Error ? e.message.slice(0, 120) : String(e)}`; } })()] : []),
      `audit_age_min ${auditAge ?? '?'} · 빨강 ${red.red ? `예(${Math.round(red.sinceMin ?? 0)}분)` : '아님'} · 사다리 ${steps.map(s => `${s.action}:${s.target}`).join(', ') || '없음'}`,
      ...readErrors.map(error => `Read failed: ${error}`),
    ];
    // no outcome patterns: the ladder itself is the memory (one rung per episode) — a lesson candidate per tick would be L0 noise
    return { kpi: unread.length ? null : watchOnly, subjects, facts };
  };

  const plan: AgentBody['plan'] = (_obs, ctx): PlannedAction[] => {
    const out: PlannedAction[] = steps.map(s => ({ action: s.action, target: s.target, why: s.why || s.episode }));
    out.push({ action: 'report', target: ctx.now.toISOString().slice(0, 16), why: '감사 원장 ⊕ HQ 상태 줄 ⊕ 매시 요약' });
    if (red.due && mem.redSince) out.push({ action: 'notify-red', target: mem.redSince, why: `보기만 함·아픔 ${verdicts.filter(v => v.flags.includes('watch-only') || (v.outcomeJudged && v.health === 'sick')).length} · ${Math.round(red.sinceMin ?? 0)}분` });
    return out;
  };

  /** AUD-SUP-REPRESENTATIVE: a decision request to the SUP card's reader (OP) is also an agenda row of the next «SUP 한 장». */
  const toAgenda = (key: string, to: string, id: number | string | null, line: string, now: Date): void => {
    if (!deps.sup) return;
    try { const sp = deps.sup.policy(); if (sp && to === sp.cardTo) appendSupAgenda(supPaths(deps.sup.seatState(), sp, '').agenda, { at: now.toISOString(), key, to, id, line }); } catch { /* the mail went · the page misses one row */ }
  };

  /** AUD-SUP-REPRESENTATIVE (대표 11-30 10:3x): the «SUP 한 장» — once per slot (graphs/policies/sup-report.yaml · qa-retro 와 같은 시각)
   *  from this tick's verdicts: the page under the seat-state root ⊕ ONE card to OP (abnormal → kind decision = COS door ② · else info). */
  const supTick = (now: Date, prevAuditAt: string | null): string => {
    const sd = deps.sup!; const sp = sd.policy();
    if (!sp) return 'SUP 한 장 꺼짐(sup-report.yaml 없음·거부)';
    const slot = supSlot(now, sp);
    if (mem.lastSupSlot === slot.key) return `SUP 한 장 ${slot.key} 이미`;
    const windowH = slot.daily ? 24 : sp.windowH;
    const untilMs = now.getTime(); const sinceMs = untilMs - windowH * 3_600_000;
    const paths = supPaths(sd.seatState(), sp, slot.key);
    const oc = sd.outcomes(sp, sinceMs, untilMs);
    const auditAgeMin = prevAuditAt ? Math.max(0, (untilMs - Date.parse(prevAuditAt)) / 60_000) : null;
    const rows = supRows(sp, verdicts, { id: env.card.id, auditAgeMin, auditAgeMaxMin: pn('audit_age_max_min') }, oc.failedBy, sd.overlaps(sp));
    const input = { slot, at: now.toISOString(), windowH, rows, proposals: supProposals(rows, sp.proposalsMax), agenda: readSupAgenda(paths.agenda, sinceMs, untilMs + 1), outcomeLine: oc.line };
    if (!sd.write(paths.page, renderSupPage(sp, input))) return `SUP 한 장 ${slot.key} 쓰기 실패`;
    const card = supCard(sp, input, paths.page);
    const id = deps.post(`sup-report:${slot.key}`, sp.cardTo, card.body, card.kind);
    if (id === false) return `SUP 한 장 ${slot.key} 카드 실패(다음 틱 재시도)`;
    mem.lastSupSlot = slot.key;
    return `SUP 한 장 ${slot.key} 이상 ${rows.filter(r => r.state !== '정상').length}/${rows.length} · 카드 ${id === null ? '이미' : cardLabel(id)}`;
  };

  const stepOf = (action: string, target: string) => steps.find(s => s.action === action && s.target === target) ?? null;
  const verdictOf = (id: string) => verdicts.find(v => v.id === id) ?? null;
  const heal = (action: HealStep['action']) => ({
    describe: HEAL_DESCRIBE[action],
    run(target: string, ctx: { now: Date }): ActionResult {
      const s = stepOf(action, target); const v = verdictOf(target);
      if (!s || !v) return { ok: false, line: `${action}:${target}: 방금 감사의 사다리에 없는 대상` };
      const done = (ok: boolean, line: string, ref?: string): ActionResult => {
        if (ok) { mem = readAuditMemory(home); noteRung(mem, s, ctx.now); writeAuditMemory(home, mem); }
        return { ok, line: `${target}: ${line}`, ...(ref ? { ref } : {}), ...(ok ? { undo: '없음 — 요청·카드 한 장(상태 변화 없음) · 다음 감사로 확인' } : {}) };
      };
      if (action === 'refire') {
        if (!v.trigger) return done(false, '등록된 트리거가 없다 — 재기동 문 없음');
        const r = deps.refire(v.trigger, `fleet-audit: ${s.why}`.slice(0, 280), ctx.now);
        return done(r.ok, r.line, `trigger:${v.trigger}`);
      }
      const isHand = action === 'l0-hand';
      const to = isHand ? env.card.supervisor : v.l0;
      // AUD-SUP-REPRESENTATIVE: every mail is headed by the voice ⊕ the rule id — [AUD · owner-card] (대표 11-30 10:3x «답 머리 [AUD · 규칙 id]»)
      const body = isHand
        ? `✋ [${env.card.address} · l0-hand] ${target} (L0 ${to}) — ${s.why} · 주인(${v.l0}) 카드 ${Math.round(policy?.rungWaitMin ?? 0)}분 뒤에도 그대로 · 판단: eln loop agent ${target} status · 감사: eln loop agent ${env.card.id} status`
        : `[${env.card.address} · owner-card] ${target} (L0 ${to}) — ${s.why} · 다음: 행동권·몸(거절 이유) 확인 · eln loop agent ${target} status`;
      const key = `fleet-audit:${action}:${target}:${s.episode}`;
      const id = deps.post(key, to, body.slice(0, 900), 'request');
      if (id !== false && id !== null) toAgenda(key, to, id, body, ctx.now);
      // AUD-OWNER-CARD-MSG0: a parked/held card (`digest:<row>` · OP machine digest or reader hold) is named as such — never «카드 #0 · msg:0»
      if (typeof id === 'string' && id.startsWith('digest:')) return done(true, `${to} 카드 요약함 보관(${id} · 우편 행 아님 — 다음 요약 한 통에 실림)`, id);
      return id === false ? done(false, `${to} 우편 실패`) : done(true, id === null ? `${to} 카드 이미 있음(같은 사건)` : `${to} 카드 ${cardLabel(id)}`, id === null ? undefined : postedMsgRef(id));
    },
  });

  const actions: AgentBody['actions'] = {
    refire: heal('refire'), 'owner-card': heal('owner-card'), 'l0-hand': heal('l0-hand'),
    report: {
      describe: '감사 원장(표) 파일 ⊕ HQ 버스 상태 한 줄 ⊕ 매시 한 번 OP 요약 우편(≤6줄) — 되돌릴 것 없음(기록)',
      async run(target, ctx): Promise<ActionResult> {
        const p = policy ?? fleetPolicy(pn); const hour = hourKey(ctx.now);
        mem = readAuditMemory(home);
        reportOutcomeFindings(verdicts, mem.findings ??= {}, ctx.now, outcomeP, deps);
        const prevAuditAt = mem.lastAuditAt;
        const at = ctx.now.toISOString();
        const dir = join(home, 'audit'); const file = join(dir, `${hour.slice(11, 13)}.md`); // 24 rolling hour files (overwritten daily) ⊕ latest.md
        let ledger = 'latest.md';
        try { mkdirSync(dir, { recursive: true }); const organs = verdicts.map(v => effects[v.id]).filter(Boolean); const t = ledgerTable(verdicts, mem.baseScores, at) + '\n## Action and KPI effect\n\n' + organs.map(x => `- ${x!.id}: consecutive breaches ${x!.consecutiveBreaches}; ${JSON.stringify(x!.rounds)}`).join('\n') + '\n'; writeFileSync(join(dir, 'latest.md'), t); writeFileSync(file, t); writeFileSync(join(dir, 'latest.json'), JSON.stringify({ at, organs }, null, 2)); ledger = file; }
        catch (e) { ledger = `쓰기 실패(${e instanceof Error ? e.message.slice(0, 60) : 'error'})`; }
        const watch = verdicts.filter(v => v.flags.includes('watch-only'));
        const flagged = verdicts.filter(v => v.flags.length);
        const status = `[감독 감사 ${at.slice(11, 16)}Z] ${verdicts.length} 중 이상 ${flagged.length}${flagged.length ? ` (${flagged.slice(0, 5).map(v => `${v.id} ${v.flags.map(flagKo).join('·')}`).join(' · ')})` : ''} · 보기만 함 ${watch.length}${red.red ? ' · 🔴' : ''}`;
        const bus = deps.bus(`fleet-audit:status:${target}`, status, ctx.now);
        let mailed = 'skip';
        if (mem.lastSummaryHour !== hour) {
          let acts = '?';
          try {
            const rows = readJournal(home, ctx.now.getTime() - p.windowMin * 60_000, ctx.now.getTime()).filter(r => r.status === 'acted' && r.action !== 'report');
            const c = (a: string) => rows.filter(r => r.action === a).length;
            acts = `재기동 요청 ${c('refire')} · 주인 카드 ${c('owner-card')} · ✋ ${c('l0-hand')} · 빨강 알림 ${c('notify-red')}`;
          } catch { /* journal unreadable → «?» */ }
          let bodyRoom: string | undefined;
          try { bodyRoom = deps.bodyRoom ? deps.bodyRoom(ctx.now) : (await import('../../kit/fleet-conductor/body-room.js')).liveBodyRoomLine(ctx.now.getTime()); } catch { /* no ledger in this world */ }
          const lines = summaryLines(verdicts, mem.baseScores, { hour, ...(bodyRoom ? { bodyRoom } : {}), red: red.red, redSinceMin: red.sinceMin, ledger, actsLastHour: acts }, p);
          lines[0] = `[${env.card.address} · summary] ${lines[0]!.replace(/^\[([^\]]*)\]\s*/u, '$1 · ')}`;
          const id = deps.post(`fleet-audit:summary:${hour}`, env.card.supervisor, lines.join('\n'), 'info');
          if (id !== false) { mem.lastSummaryHour = hour; mailed = id === null ? 'dup' : cardLabel(id); } else mailed = 'failed';
        }
        // OUTCOME-CHECK-ONE: every tick also checks the doors' result contracts (one kit · the auditor is their checker)
        let outcomes = '';
        if (deps.outcomes) { try { outcomes = ` · ${await deps.outcomes(ctx.now)}`; } catch (e) { outcomes = ` · 결과 계약 모름 — ${e instanceof Error ? e.message.slice(0, 80) : String(e)}`; } }
        let sup = '';
        if (deps.sup) { try { sup = ` · ${supTick(ctx.now, prevAuditAt)}`; } catch (e) { sup = ` · SUP 한 장 실패 — ${e instanceof Error ? e.message.slice(0, 80) : String(e)}`; } }
        try { recordKingdomsAuditTick(env.stateRoot, ctx.now, verdicts); } catch { /* fail-soft: 4-kingdom audit ledger never breaks report */ }
        let inbox = '';
        if (deps.answerInbox) {
          try { inbox = ` · audit replies ${deps.answerInbox(ctx.now, verdicts)}`; }
          catch { inbox = ' · audit inbox failed (retry next tick)'; }
        }
        mem.lastAuditAt = at; writeAuditMemory(home, mem);
        return { ok: true, line: `원장 ${ledger} · 버스 ${bus} · 요약 ${mailed}${outcomes}${sup}${inbox}`, ref: `file:${ledger}` };
      },
    },
    'notify-red': {
      describe: '빨강(보기만 함 ≥ red_watch_only_min 이 red_after_min 지속) — OP 우편 ⊕ 텔레그램 한 번(빨강 사건마다)',
      async run(target): Promise<ActionResult> {
        mem = readAuditMemory(home);
        if (mem.redSince !== target) return { ok: false, line: `notify-red:${target}: 지금 빨강 사건이 아니다` };
        const watch = verdicts.filter(v => v.flags.includes('watch-only') || (v.outcomeJudged && v.health === 'sick')); // SUP-AUDIT-KPI-REPLACE: red counts the sick
        const line = `🔴 [${env.card.address} · notify-red] 보기만 함·아픔 ${watch.length} 이 ${Math.round(red.sinceMin ?? 0)}분 지속 — ${watch.slice(0, 4).map(v => v.id).join(', ')} · 주인 카드·✋ 사다리 진행 중 · 확인: eln loop agent ${env.card.id} status`;
        const id = deps.post(`fleet-audit:red:${target}`, env.card.supervisor, line, 'request');
        let tg = false;
        try { tg = await deps.notify(line, `fleet-audit:red:${target}`); } catch { tg = false; }
        if (id === false && !tg) return { ok: false, line: 'OP 우편·텔레그램 둘 다 실패' };
        mem.redNotified = target; writeAuditMemory(home, mem);
        return { ok: true, line: `OP ${id === false ? '실패' : id === null ? '이미' : cardLabel(id)} · 텔레그램 ${tg ? '보냄' : '못 보냄'}`, ...(id !== false && id !== null ? { ref: postedMsgRef(id) } : {}) };
      },
    },
  };
  return { observe, plan, actions };
}

/** AUD-SUP-REPRESENTATIVE: wrap an incident mail port — a notice delivered to the SUP card's reader (OP) is also an agenda row of
 *  the next «SUP 한 장» (the 체계 회의 안건 절). The mail itself is unchanged (the COS door's agenda lane decides where it lands). */
export function withSupAgenda(mail: (key: string, to: string, body: string) => number | null, sup: Pick<SupDeps, 'policy' | 'seatState'>, now: () => Date): (key: string, to: string, body: string) => number | null {
  return (key, to, body) => {
    const id = mail(key, to, body);
    if (id !== null) {
      try { const sp = sup.policy(); if (sp && to === sp.cardTo) appendSupAgenda(supPaths(sup.seatState(), sp, '').agenda, { at: now().toISOString(), key, to, id, line: body }); }
      catch { /* the mail went · the page misses one row */ }
    }
    return id;
  };
}

// ── live doors (the existing ones — no CLI spawn, no logs.db) ───────────────────────────────────────────────────────
export function liveFleetAuditDeps(env: BodyEnv): FleetAuditDeps {
  const stateRoot = env.stateRoot;
  let refusalCache: { at: number; map: Map<string, { since: string; detail: string }> } | null = null;
  const lintRefusalsAt = (now: Date): Map<string, { since: string; detail: string }> => {
    if (refusalCache?.at === now.getTime()) return refusalCache.map;
    let map = new Map<string, { since: string; detail: string }>();
    try {
      const { policy } = (require('../../kit/incident/index.js') as typeof import('../../kit/incident/index.js')).loadIncidentPolicy();
      if (policy) map = (require('./agent-lint-gate.js') as typeof import('./agent-lint-gate.js')).openLintRefusals({ stateRoot, policy, domain: policy.domain });
    } catch { /* unreadable ledger = nothing known */ }
    refusalCache = { at: now.getTime(), map };
    return map;
  };
  const registry = <T>(fn: (reg: typeof import('../../loops/trigger-registry.js'), db: ReturnType<typeof import('../../loops/trigger-registry.js').openTriggerRegistry>) => T): T => {
    const reg = require('../../loops/trigger-registry.js') as typeof import('../../loops/trigger-registry.js');
    const db = reg.openTriggerRegistry(stateRoot);
    try { return fn(reg, db); } finally { db.close(); }
  };
  let listedOf: (id: string) => import('./agent-yaml.js').CompiledAgent | null = () => null;
  let addressOf: (id: string) => string = id => id.toUpperCase();
  return {
    members() {
      try {
        const { cardsRoot, loadCard } = require('../card.js') as typeof import('../card.js');
        const { lintSupervisor } = require('./supervisor.js') as typeof import('./supervisor.js');
        const { supervisorSeat } = require('./agent-yaml.js') as typeof import('./agent-yaml.js');
        const root = cardsRoot();
        const defs = new Map<string, { l0: string | null; trigger: string | null; cadence: number | null; v3: import('./agent-yaml.js').CompiledAgent | null; address?: string | null }>();
        const def = (id: string) => {
          if (defs.has(id)) return defs.get(id)!;
          let card: import('../card.js').AgentCard | null = null; try { card = loadCard(id, root); } catch { card = null; }
          const r = lintSupervisor(id, root);
          const hb = r.compiled?.policies.heartbeat_every_min;
          const d = r.ok && r.compiled
            ? { l0: supervisorSeat(r.compiled.supervisor, card?.supervisor ?? env.card.supervisor, {}, r.compiled.address), trigger: r.compiled.wake.registeredAs, cadence: typeof hb === 'number' ? hb : card?.heartbeatEveryMin ?? null, v3: card ? null : r.compiled }
            : { l0: card?.supervisor ?? null, trigger: null, cadence: card?.heartbeatEveryMin ?? null, v3: null };
          defs.set(id, { ...d, address: r.compiled?.address ?? null }); return defs.get(id)!;
        };
        let live: Set<string> | null = null; let retired: Set<string> | null = null;
        let bodies: import('../../loops/trigger-registry.js').TriggerRow[] = [];
        try { registry((reg, db) => { bodies = reg.listLiveTriggers(db); live = new Set(bodies.map(r => r.graphId)); retired = reg.retiredTriggerIds(db); }); } catch { live = null; retired = null; }
        listedOf = id => defs.get(id)?.v3 ?? null;
        addressOf = id => defs.get(id)?.address ?? id.toUpperCase();
        const members = (require('../../kit/fleet-audit/index.js') as typeof import('../../kit/fleet-audit/index.js')).fleetMembers({
          defsRoot: root, stateRoot, self: env.card.id, fallbackL0: env.card.supervisor,
          l0Of: id => def(id).l0, triggerOf: id => def(id).trigger, cadenceOf: id => def(id).cadence, liveTriggers: live, retiredTriggers: retired,
        });
        const seen = new Set(members.map(m => m.id));
        for (const trigger of bodies) {
          try {
            const body = (require('./graph-body.js') as typeof import('./graph-body.js')).readGraphBody(trigger.graphId);
            const id = body.card.id;
            if (id === env.card.id || seen.has(id)) continue;
            seen.add(id); defs.set(id, { l0: body.card.supervisor, trigger: trigger.graphId, cadence: body.card.heartbeatEveryMin ?? null, v3: null, address: body.card.address });
            members.push({ id, l0: body.card.supervisor, trigger: trigger.graphId, cadenceMin: body.card.heartbeatEveryMin ?? null });
          } catch { /* not a body graph */ }
        }
        return members;
      } catch { return null; }
    },
    reading(m, now, windowMin) {
      const r0 = readFleetReading(stateRoot, m, now, windowMin);
      // AGENT-LINT-REFUSED-SILENT: an open `agent-yaml-refused:<id>` incident = the declared body is not running → «틱 정지»
      const refusal = r0 ? lintRefusalsAt(now).get(m.id) : undefined;
      const r = r0 && refusal ? { ...r0, lintRefused: refusal.detail } : r0;
      const v3 = listedOf(m.id);
      if (!r) return r;
      let listed = r;
      if (v3) try {
        const l = (require('./listed.js') as typeof import('./listed.js')).listedRow(v3, stateRoot, env.card.supervisor);
        listed = withListed(r, { lastTickAt: l.lastTickAt, kpiOk: l.kpiOk, kpisRead: l.kpis.length });
      } catch { /* retain the reading */ }
      return (require('../../kit/fleet-audit/world-kpi.js') as typeof import('../../kit/fleet-audit/world-kpi.js')).liveWorldKpi(listed, addressOf(m.id), stateRoot);
    },
    repairGoal(organ, evidence, now) {
      const cause = `auditor organ ${organ} ineffective KPI`;
      const { repairPrefix } = require('../../kit/director-catch/surgery.js') as typeof import('../../kit/director-catch/surgery.js');
      const { listChecklist } = require('../../release-loop/checklist.js') as typeof import('../../release-loop/checklist.js');
      const { liveWorkingVersion } = require('../../release-loop/working-version.js') as typeof import('../../release-loop/working-version.js');
      const prefix = repairPrefix(cause);
      const existing = listChecklist(liveWorkingVersion().version).items.some(i => i.id.startsWith(prefix) && (i.status === 'yellow' || i.status === 'red'));
      const { liveRepairGoal } = require('../../kit/director-catch/surgery-live.js') as typeof import('../../kit/director-catch/surgery-live.js');
      liveRepairGoal(stateRoot, env.card.address)(cause, evidence, now);
      return existing ? 'already-open' : 'opened';
    },
    scopedRecovery(organ, target, evidence, now) {
      const { recordFailure } = require('../../kit/failure-inbox/index.js') as typeof import('../../kit/failure-inbox/index.js');
      return recordFailure(`auditor organ ${organ} ineffective KPI below target ${target}`, {
        kind: 'loop', ref: organ, signature: `ineffective-kpi:${organ}`, evidence, by: env.card.address,
      }, stateRoot, now.getTime());
    },
    simPassRates: () => readElanSimPassRates(stateRoot),
    worldPrimaryKpi(m, now, windowMin) {
      const { loadLiaisonMap, SITUATION_FILE } = require('../../kit/liaison/index.js') as typeof import('../../kit/liaison/index.js');
      const { situationDir } = require('../../kit/liaison/live.js') as typeof import('../../kit/liaison/live.js');
      const { resolveOrganAlias } = require('../organ-id.js') as typeof import('../organ-id.js');
      const { valueAt } = require('./listed.js') as typeof import('./listed.js');
      const { organTargetInForce } = require('../../kit/op-phase/live.js') as typeof import('../../kit/op-phase/live.js');
      const { standingThroughputTarget } = require('./agent-yaml.js') as typeof import('./agent-yaml.js');
      const map = loadLiaisonMap();
      if (!map) return null;
      const addr = addressOf(m.id);
      const owner = resolveOrganAlias(addr);
      const primary = map.actors.get(owner)?.primaryKpi ?? map.actors.get(addr)?.primaryKpi;
      if (!primary) return null;
      const stage = map.kpiTree.stages.find(st => st.kpi === primary && (st.owner === owner || !st.owner)) ?? map.kpiTree.stages.find(st => st.kpi === primary);
      if (!stage || !stage.measure || !stage.want) return null;
      let s: Record<string, unknown> | null = null;
      try { s = JSON.parse(readFileSync(join(situationDir(stateRoot), SITUATION_FILE), 'utf8')) as Record<string, unknown>; } catch { return null; }
      if (!s || typeof s.at !== 'string') return null;
      const atMs = Date.parse(s.at);
      if (!Number.isFinite(atMs) || atMs > now.getTime() + 60_000 || now.getTime() - atMs > Math.max(windowMin, 60) * 60_000) return null;
      const value = valueAt(s, stage.measure);
      if (typeof value !== 'number' || !Number.isFinite(value)) return null;
      const dir = 'at_least' in stage.want ? 'at_least' : 'at_most';
      const ref = 'at_least' in stage.want ? stage.want.at_least : stage.want.at_most;
      let target: number | null = typeof ref === 'number' ? ref : null;
      if (target === null && typeof ref === 'string') {
        const tm = /^\$targets\.([a-z0-9_]+)$/u.exec(ref);
        if (tm) {
          const key = tm[1]!;
          const inForce = organTargetInForce(addr, key, {}, stateRoot, now.getTime());
          const boardTarget = (s.targets as Record<string, unknown> | undefined)?.[key];
          target = inForce ?? (typeof boardTarget === 'number' ? boardTarget : standingThroughputTarget(key));
        }
      }
      if (typeof target !== 'number' || !Number.isFinite(target)) return null;
      return { ok: dir === 'at_least' ? value >= target : value <= target, value, target, direction: dir === 'at_least' ? 'higher' as const : 'lower' as const };
    },
    // SUP-AUDIT-KPI-REPLACE: one read per source per tick (msg store · journals · trigger fires) — a source that fails is «모름»
    accountability(members, now, ap, windowMin) {
      const out = new Map<string, AccountabilityFacts>();
      const nowMs = now.getTime();
      let unanswered: Map<string, number> | null = null;
      let mail: { sender: string; recipient: string; body: string }[] | null = null; let overdueBy: Map<string, number> | null = null;
      try {
        const { MsgStore } = require('../../msg/msg-store.js') as typeof import('../../msg/msg-store.js');
        const store = new MsgStore(join(stateRoot, 'msg', 'messages.db'), { readOnly: true, now: () => now });
        try {
          try { unanswered = unansweredMailByRecipient(store.db, now, ap, ap.opProxy.windowH); } catch { /* reply obligations unreadable */ }
          const senders = ap.opProxy.senders;
          mail = store.db.query(`SELECT sender, recipient, body FROM msg_messages WHERE sender IN (${senders.map(() => '?').join(',')}) AND created_at >= ? AND created_at < ? AND body LIKE ?`)
            .all(...senders, new Date(nowMs - ap.opProxy.windowH * 3_600_000).toISOString(), now.toISOString(), `%${ap.opProxy.marker}%`) as { sender: string; recipient: string; body: string }[];
          const pm = require('../../kit/mail-door/prescription-mail.js') as typeof import('../../kit/mail-door/prescription-mail.js');
          const rx = pm.readPrescriptionMailPolicy();
          if (rx) {
            overdueBy = new Map();
            for (const a of pm.overdueAsks(store.db, { ...rx, overdue: { ...rx.overdue, rowsPerTickMax: 100_000 } }, now)) overdueBy.set(a.to.toUpperCase(), (overdueBy.get(a.to.toUpperCase()) ?? 0) + 1);
          }
        } finally { store.close(); }
      } catch { /* mail unreadable → proxy · overdue «모름» */ }
      let unconsumed: Map<string, number> | null = null;
      try {
        const { prescriptionQueue } = require('../../kit/homeostasis/live.js') as typeof import('../../kit/homeostasis/live.js');
        const { readQueue } = require('../../kit/homeostasis/ledger.js') as typeof import('../../kit/homeostasis/ledger.js');
        const queue = prescriptionQueue();
        if (queue) {
          const result = readQueue(queue, stateRoot, stateRoot, nowMs);
          if (result.why === 'ok') {
            unconsumed = new Map();
            for (const row of result.open) {
              if (typeof row.agent !== 'string') continue;
              const id = row.agent.toLowerCase();
              unconsumed.set(id, (unconsumed.get(id) ?? 0) + 1);
            }
          }
        }
      } catch { /* prescription queue unreadable → «모름» */ }
      const fires = new Map<string, string[]>(); let firesOk = false;
      try {
        registry((_reg, db) => {
          const q = db.query('SELECT status FROM graph_trigger_fires WHERE graph_id = ? AND window >= ? AND window < ?');
          for (const m of members) if (m.trigger) fires.set(m.trigger, (q.all(m.trigger, new Date(nowMs - windowMin * 60_000).toISOString(), now.toISOString()) as { status: string }[]).map(r => r.status));
        });
        firesOk = true;
      } catch { /* registry unreadable → tick run «모름» */ }
      for (const m of members) {
        const addr = addressOf(m.id);
        let eff: number | null = null;
        try { eff = effectRatio(readJournal(agentHome(stateRoot, m.id), nowMs - windowMin * 60_000, nowMs), ap); } catch { eff = null; }
        out.set(m.id, {
          opProxy: mail ? opProxyCount(mail, addr, ap) : null,
          effectRatio: eff,
          tickRun: firesOk && m.trigger ? tickRunRatio(fires.get(m.trigger) ?? [], ap) : null,
          overdue: overdueBy ? overdueBy.get(addr) ?? 0 : null,
          unansweredMail: unanswered ? unanswered.get(addr.toUpperCase()) ?? 0 : null,
          prescriptionsUnconsumed: unconsumed ? unconsumed.get(m.id.toLowerCase()) ?? 0 : null,
        });
      }
      return out;
    },
    raiseFailures(now, ap, windowMin) {
      try { return raiseFailures(readFileSync(join(stateRoot, ap.outcomeRaiseFailure.ledger), 'utf8'), now.getTime() - windowMin * 60_000, now.getTime() + 1); }
      catch (e) { return (e as NodeJS.ErrnoException).code === 'ENOENT' ? { n: 0, last: null } : null; }
    },
    refire(trigger, reason, now) {
      try {
        const r = registry((reg, db) => reg.requestFire(db, trigger, now, reason));
        return r ? { ok: true, line: `레지스트리에 ${trigger} 실행 요청 (창 ${r.window.slice(11, 16)}Z · 다음 레지스트리 틱)` } : { ok: false, line: `${trigger}: 레지스트리가 받지 않음(없음 · retired · 이 분 창에 이미 있음)` };
      } catch (e) { return { ok: false, line: `${trigger}: 레지스트리 열기 실패 — ${e instanceof Error ? e.message.slice(0, 120) : String(e)}` }; }
    },
    answerInbox(now, verdicts) {
      const { MsgStore } = require('../../msg/msg-store.js') as typeof import('../../msg/msg-store.js');
      const store = new MsgStore(join(stateRoot, 'msg', 'messages.db'), { now: () => now });
      try { return answerAuditOwnerInbox({ store, address: env.card.address, now, verdicts }); }
      finally { store.close(); }
    },
    independent: now => readOutcomes(stateRoot, now, outcomePolicy(), () =>
      (require('../../kit/resource-facts/index.js') as typeof import('../../kit/resource-facts/index.js')).resourceFacts().hosts),
    answered(marker, owner) {
      try {
        const { MsgStore } = require('../../msg/msg-store.js') as typeof import('../../msg/msg-store.js');
        const store = new MsgStore(join(stateRoot, 'msg', 'messages.db'), { readOnly: true });
        try { return !!store.db.query('SELECT 1 FROM msg_messages r JOIN msg_messages q ON r.reply_to=q.id WHERE r.sender=? AND instr(q.body,?)>0 LIMIT 1').get(owner, marker); }
        finally { store.close(); }
      } catch { return false; }
    },
    post: (key, to, body, kind) => (require('../live.js') as typeof import('../live.js')).livePostResult(stateRoot, env.card, env.card.id)(key, to, body, kind),
    bus(key, body, now) {
      try {
        const { busPost } = require('../../op-context-bus/bus.js') as typeof import('../../op-context-bus/bus.js');
        const { BUS_HQ_SPACE } = require('../../op-context-bus/spaces.js') as typeof import('../../op-context-bus/spaces.js');
        const r = busPost(stateRoot, { type: 'status', from: env.card.address, body, key }, { space: BUS_HQ_SPACE, now: now.getTime() });
        return r.kind === 'posted' ? 'posted' : 'duplicate';
      } catch { return 'failed'; }
    },
    owners(now, windowH) {
      const o = require('../../kit/supervisor-index/owners.js') as typeof import('../../kit/supervisor-index/owners.js');
      const { cardsRoot } = require('../card.js') as typeof import('../card.js');
      return o.ownersLine(o.accountability(join(cardsRoot(), '..', '..')), o.detectActRatio(stateRoot, now, windowH));
    },
    async outcomes(now) {
      const k = require('../../kit/outcome-check/index.js') as typeof import('../../kit/outcome-check/index.js');
      const { liveOutcomePorts } = require('../../kit/outcome-check/live.js') as typeof import('../../kit/outcome-check/live.js');
      const { liveIncidentIo, msgStoreMail } = require('../../kit/incident/live.js') as typeof import('../../kit/incident/live.js');
      const { contracts, error } = k.loadOutcomeContracts();
      // AUD-SUP-REPRESENTATIVE: an incident notice to the SUP card's reader (OP) is also an agenda row of the next «SUP 한 장»
      const io = liveIncidentIo(stateRoot, withSupAgenda(msgStoreMail(env.card.address), { policy: readSupReportPolicy, seatState: seatStateRoot }, () => new Date()));
      if (!contracts || !io) return `결과 계약 꺼짐 — ${error ?? 'incident policy unreadable'}`;
      const chk = await k.checkDoorOutcomes(io, contracts, now, liveOutcomePorts(stateRoot));
      return `${k.outcomeLine(k.outcomeStats(stateRoot, contracts, now))} · 이번 틱 충족 ${chk.met.length} · 재시도 ${chk.retry.length} · 사건 ${chk.incidents.length} · 상향 ${chk.climbed.climbed.length + chk.climbed.carded.length}`;
    },
    sup: {
      policy: () => readSupReportPolicy(),
      seatState: () => seatStateRoot(),
      outcomes(sp, sinceMs, untilMs) {
        const k = require('../../kit/outcome-check/index.js') as typeof import('../../kit/outcome-check/index.js');
        const { readReadbacks } = require('../../kit/incident/index.js') as typeof import('../../kit/incident/index.js');
        const { contracts } = k.loadOutcomeContracts();
        const line = k.outcomeLine(k.outcomeStats(stateRoot, contracts, new Date(untilMs)));
        return { line, failedBy: supFailedBy(sp, readReadbacks(stateRoot), sinceMs, untilMs) };
      },
      overlaps(sp) {
        const o = require('../../kit/supervisor-index/owners.js') as typeof import('../../kit/supervisor-index/owners.js');
        const { cardsRoot } = require('../card.js') as typeof import('../card.js');
        return supOverlaps(sp, o.accountability(join(cardsRoot(), '..', '..')).kpis);
      },
      write(file, text) { try { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); return true; } catch { return false; } },
    },
    async notify(line) {
      const [{ sendTelegramReport }, { getUserConfig }] = await Promise.all([import('../../telegram-report.js'), import('../../user-config.js')]);
      return sendTelegramReport(getUserConfig(), line, { markdown: false, kind: 'op-report' });
    },
  };
}
