import { budget, createPhaseClock, tickHasTime, tickTimeoutMs, withOwnTickBudget, withTickBudget, TickBudgetExpired, type TickBudget } from '../kit/tick-clock/index.js';
import { createAsker } from '../kit/tick-clock/ask.js';
import { loadObserveShare } from '../kit/loop-tick-budget/index.js';
import { cardLabel, postedMsgRef } from './posted-ref.js';
// LOOP-AGENT v2 generic shell — the runtime: body tick (L1) ⊕ voice turn ⊕ L0 escalation ⊕ heartbeat ⊕ audit ⊕ self-learning.
//
// 세 얼굴:
//   관측 = every tick observes its subject through the body (`observe` → KPI value ⊕ subjects ⊕ facts ⊕ outcome patterns),
//          writes a `tick` case and last-tick.json, and beats `loop:<id>` into the watchers ledger (watchers-check sees it).
//   판단 근거 = the card: KPI target (with the policy overlay) · rights.actions (closed set) · cooldown · max_per_tick ·
//          recall (knowhow ⊕ lessons ⊕ recent cases) handed to the body's `plan` and to every voice turn.
//   수복과 인계 = the body runs at most max_per_tick reversible actions inside its rights (each one a case with its undo line);
//          a KPI breach is spoken once in the agent's channel (port `speak`) and, if it lasts escalate_after_min, carded once
//          to the L0; a repeated outcome pattern (3×) becomes a candidate lesson the L0 can approve/reject (silence = promote).
// The voice is an LLM turn only when spoken to: soul ⊕ card ⊕ policy ⊕ KPI/state ⊕ recall ⊕ thread → {reply, actions[]};
// actions are the body's own rights (`act`) or the shell's closed commands — never shell, never a widened right.
import { effectiveCard, kpiLine, kpiOk, policySeats, applyPolicyChange, type AgentCard } from './card.js';
import { effectiveVoicePerHourMax, type SuperTurnsPolicy } from './voice-turns-budget.js';
import { breachStep } from '../kit/kpi/index.js';
import { pv, withPolicies } from './policy-context.js';
import { appendJournal, backfillTodayFromCases, emitWindowRollups, journalBrief, readJournal, type JournalRow } from './journal.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { appendRetro, beginSmart, failureCause, fileSmartStore, humanMemory, readRetros, retro, retroDue, retroLine, shellIntent, shellPlan, type ActionRow, type RetroEntry, type ShellPlan, type SmartConfig } from './v3/smart.js';
import type { AgentSoul } from './v3/agent-yaml.js';
import { classifyVoiceReply, openingSentence } from './voice-refusal.js';
import { incidentReadStats, raise as raiseIncident, readback as incidentReadback, tick as incidentTick, type IncidentIo, type Readback } from '../kit/incident/index.js';
import { errorLine } from '../kit/incident/read-failure.js';
import { importanceBatches, loadMailImportance, noteVoiceSeen, type ImportanceVerdict } from '../kit/mail-importance/index.js';
import { checkAgentOutcomes, contractFor, expectOutcome, loadOutcomeContracts } from '../kit/outcome-check/index.js';
import { escalationOwner, loadDecisionRouting, ownersPrimer, routeDecisionLive } from '../kit/decision-routing/index.js';
import { afterOutcomeWriteHook, type ElanMemoryWriteHookResult, type ElanOutcomeEvent } from '../kit/elan-memory/index.js';
import { AGENT_LEVELS, addCandidate, addLesson, decideLesson, maintainLessons, notePattern, readPendingVoiceDigest, recall, seatCommonRecall, type AgentLevel, type AgentMemory, type AgentState, type Recall, type VoiceDigestEntry } from './memory.js';

import type { Subject, Observation, PlannedAction, ActionResult, BodyCtx, ActionDef, AgentBody, VoiceLlm, AgentPorts, TickReport, V2TickHookOption, ActSteps } from './runtime-types.js';
export type { Subject, Observation, PlannedAction, ActionResult, BodyCtx, ActionDef, AgentBody, VoiceLlm, AgentPorts, TickReport, V2TickHookOption, ActSteps } from './runtime-types.js';

export const beatName = (id: string): string => `loop:${id}`;
import { noteSubject } from './runtime-subject.js';
export { SUBJECT_LOST_TICKS } from './runtime-subject.js';
/** SUPERVISOR-JOURNAL-DEFECTS (11-27 journal: end-zombie-pregate failed 21× and open-cell 29× on the same targets, a row every
 *  tick): this many failures in a row on one `${action}:${target}` parks it — no retry, one card to the L0 — and the parked
 *  target is tried once more after PARK_RETRY_H (a world that changed gets its chance; a failure re-parks without a new card). */
export const PARK_AFTER_FAILS = 3; // 출처: SUPERVISOR-REVIVE-1127 «같은 원인 3회» = 교훈 후보 문턱(notePattern)과 같은 수
export const PARK_RETRY_H = 24; // 출처: SUPERVISOR-REVIVE-1127 일일 점검 주기(lesson decay·cells_per_day 와 같은 하루 창)
const PARK_KEEP_DAYS = 7; // 출처: notePattern 주간 창(일주일 3회) — 그보다 오래된 연속 실패 기록은 지운다

function nowCard(card: AgentCard, mem: AgentMemory, superTurnsPolicy?: SuperTurnsPolicy): AgentCard {
  const eff = effectiveCard(card, mem.policy());
  const voiceModel = (eff.voice as { readonly model?: string | null }).model ?? null;
  const perHourMax = effectiveVoicePerHourMax(eff.id, eff.voice.perHourMax, {
    address: eff.address,
    voiceModel,
    ...(superTurnsPolicy ? { policy: superTurnsPolicy } : {}),
  });
  return perHourMax === eff.voice.perHourMax ? eff : { ...eff, voice: { ...eff.voice, perHourMax } };
}
/** Observed effective hourly voice turn ceiling for a loop agent card (policy overlay × uses.yaml super_turns_factor). */
export function effectiveAgentVoicePerHourMax(card: AgentCard, mem?: AgentMemory, superTurnsPolicy?: SuperTurnsPolicy): number {
  const base = mem ? effectiveCard(card, mem.policy()) : card;
  const voiceModel = (base.voice as { readonly model?: string | null }).model ?? null;
  return effectiveVoicePerHourMax(base.id, base.voice.perHourMax, {
    address: base.address,
    voiceModel,
    ...(superTurnsPolicy ? { policy: superTurnsPolicy } : {}),
  });
}
/** The level in force: level.json when an L0/HQ set one, else the card's start_level. */
export function levelOf(card: AgentCard, mem: AgentMemory): { level: AgentLevel; by: string; at: string; reason: string } {
  const l = mem.level();
  return l.by === 'default' ? { level: card.startLevel, by: 'card', at: '-', reason: `start_level ${card.startLevel}` } : l;
}

/** True while `${action}:${target}` is parked by its failure streak (before the PARK_RETRY_H re-check). */
export function isParked(state: AgentState, key: string, now: Date): boolean {
  const at = state.failStreak?.[key]?.parkedAt;
  return !!at && now.getTime() - Date.parse(at) < PARK_RETRY_H * 3_600_000;
}

function parkedOrPendingReason(state: AgentState, key: string, now: Date): string | null {
  if (isParked(state, key, now)) {
    const streak = state.failStreak![key]!;
    return `${key}: ${streak.n}번 연속 실패로 멈춤(${streak.parkedAt!.slice(5, 16)}Z · ${PARK_RETRY_H}h 뒤 한 번 다시)`;
  }
  const unchecked = state.uncheckedActions?.[key];
  if (unchecked?.parkedAt && now.getTime() - Date.parse(unchecked.parkedAt) < PARK_RETRY_H * 3_600_000) {
    return `${key}: unchanged after ${unchecked.times.length} successes`;
  }
  if (unchecked?.pendingAt) return `${key}: awaiting readable subject observation`;
  return null;
}

// Subject summaries are the body's observable state; age is deliberately excluded as it advances on its own.
function subjectSnapshot(obs: Observation, target: string): string | null {
  if (obs.partial || obs.unreadable) return null;
  const subject = obs.subjects.find(s => s.id === target);
  return subject ? JSON.stringify([subject.kind, subject.summary]) : null;
}

function settleUnchecked(card: AgentCard, ports: AgentPorts, state: AgentState, obs: Observation, at: string): void {
  for (const [key, entry] of Object.entries(state.uncheckedActions ?? {})) {
    if (!entry.pendingAt || entry.pendingAt === at) continue;
    const snapshot = subjectSnapshot(obs, entry.target);
    if (snapshot === null) continue;
    if (snapshot !== entry.snapshot) { delete state.uncheckedActions![key]; continue; }
    entry.times.push(entry.pendingAt);
    delete entry.pendingAt;
    if (entry.times.length >= PARK_AFTER_FAILS) {
      entry.parkedAt = at;
      ports.post(`act-unchanged:${card.id}:${key}:${entry.times[0]}`, card.supervisor,
        `[${card.name}] ${entry.action} · ${entry.target}: ok but unchanged after ${entry.times.join(', ')}; paused for ${PARK_RETRY_H}h.`, 'request');
      ports.memory.appendCase({ at, kind: 'act-parked', subject: key, why: `ok but unchanged: ${entry.times.join(', ')}`, decidedBy: card.address, supervisedBy: card.supervisor });
    }
  }
}

/** Run one action through the rights gate (closed set ⊕ policy-narrowed ⊕ cooldown) and record it. */
export async function runAction(card: AgentCard, body: AgentBody, ports: AgentPorts, ctx: BodyCtx, obs: Observation, pa: PlannedAction, by: string, opts: { ignoreCooldown?: boolean } = {}): Promise<{ status: 'acted' | 'refused' | 'failed' | 'cooldown' | 'parked' | 'held' | 'deferred'; line: string; ref?: string; readback?: ActionResult['readback']; journal?: JournalRow }> {
  const mem = ports.memory; const at = ctx.now.toISOString();
  const def = body.actions[pa.action];
  if (!def || !card.rights.actions.includes(pa.action)) {
    const line = `${pa.action}: 권한 밖 행동 — 허용: ${card.rights.actions.join(', ') || '없음'}`;
    mem.appendCase({ at, kind: 'act-refused', subject: `${pa.action}:${pa.target}`, why: `${line} · ${pa.why}`, decidedBy: by, supervisedBy: card.supervisor });
    return { status: 'refused', line, journal: journalRow(card, at, 'refused', pa, line, by, obs, null) };
  }
  const key = `${pa.action}:${pa.target}`;
  // SUPERVISORS-EXECUTE-NOT-PROPOSE: an act the agent runs itself (agent.yaml authority.executes) waits under an active HOLD
  // over its target — journaled «held», retried next tick (no cooldown taken). An unreadable ledger holds too (fail-closed).
  if (card.authority?.respectHold && card.authority.executes.includes(pa.action)) {
    let hold: string | null;
    try { hold = ports.holdOn?.(pa.target, ctx.now) ?? null; } catch (e) { hold = `hold ledger unreadable (${e instanceof Error ? e.message : String(e)})`.slice(0, 120); }
    if (hold) {
      const line = `${key}: HOLD ${hold} — 실행 안 함(풀리면 다음 틱)`;
      mem.appendCase({ at, kind: 'act-held', subject: key, why: `${line} · ${pa.why}`, decidedBy: by, supervisedBy: card.supervisor });
      return { status: 'held', line, journal: journalRow(card, at, 'refused', pa, line, by, obs, null) };
    }
  }
  const last = ctx.state.acted[key];
  const override = def.cooldownMin?.(pa.target, ctx);
  const cooldownMin = override !== undefined && Number.isFinite(override) && override >= 0 ? override : card.rights.cooldownMin;
  if (!opts.ignoreCooldown && last && ctx.now.getTime() - Date.parse(last) < cooldownMin * 60_000)
    return { status: 'cooldown', line: `${key}: ${cooldownMin}분 쿨다운 안 (마지막 ${last.slice(11, 16)}Z)` };
  const streaks = (ctx.state.failStreak ??= {});
  // Readback retries may bypass cooldown, but must never bypass the failure circuit breaker.
  if (isParked(ctx.state, key, ctx.now))
    return { status: 'parked', line: parkedOrPendingReason(ctx.state, key, ctx.now)! };
  const unchecked = ctx.state.uncheckedActions?.[key];
  if (unchecked?.parkedAt) {
    const reason = parkedOrPendingReason(ctx.state, key, ctx.now);
    if (reason) return { status: 'parked', line: reason };
    delete ctx.state.uncheckedActions![key];
  } else if (unchecked?.pendingAt) {
    return { status: 'deferred', line: parkedOrPendingReason(ctx.state, key, ctx.now)! };
  }
  let r: ActionResult;
  try { r = await def.run(pa.target, { ...ctx, obs, by }); }
  catch (e) {
    r = e instanceof TickBudgetExpired ? { ok: false, deferred: true, line: `${key}: ${e.message}` }
      : { ok: false, line: `${key} 실패 — ${e instanceof Error ? e.message : String(e)}` };
  }
  if (r.deferred) {
    mem.appendCase({ at, kind: 'act-deferred', subject: key, why: `${r.line} · 이유: ${pa.why}`, decidedBy: by, supervisedBy: card.supervisor });
    return { status: 'deferred', line: r.line };
  }
  ctx.state.acted[key] = at;
  const awaitingVerify = r.ok && Boolean(ports.incidents && (r.readback || hasContract(pa.action)));
  if (r.ok && !awaitingVerify) {
    delete streaks[key];
    // Actions with an independent check retain their existing verification path, even if the port is absent.
    if (!r.readback && !hasContract(pa.action)) {
      const snapshot = subjectSnapshot(obs, pa.target);
      if (snapshot !== null) {
        const entries = (ctx.state.uncheckedActions ??= {});
        const previous = entries[key];
        entries[key] = { action: pa.action, target: pa.target, snapshot, pendingAt: at, times: previous?.times ?? [] };
      }
    }
  }
  else if (!r.ok) {
    if (ctx.state.uncheckedActions) delete ctx.state.uncheckedActions[key];
    const cur = streaks[key]; const n = (cur?.n ?? 0) + 1; const since = cur?.since ?? at;
    streaks[key] = { n, since, last: r.line.slice(0, 200), ...(n >= PARK_AFTER_FAILS ? { parkedAt: at } : {}) };
    if (n >= PARK_AFTER_FAILS && !cur?.parkedAt) {
      // DECISION-TIERS-COORDINATOR-OWN (대표 12-02): an action failing in a row is a run failure (RUN-DOCTOR) — not the L0's decision
      const parkTo = routeDecisionLive({ kind: 'act-parked', from: card.address, fallback: card.supervisor }).to;
      const id = ports.post(`act-parked:${card.id}:${key}:${since}`, parkTo,
        `[${card.name} → ${parkTo === card.supervisor ? `L0 ${parkTo}` : parkTo}] ${key} 가 ${n}번 연속 실패 — 같은 대상 재시도를 멈춘다(${PARK_RETRY_H}h 뒤 한 번 다시) · 마지막: ${r.line.slice(0, 200)} · 판단: @loop:${card.id} 또는 eln loop agent ${card.id} status`, 'request');
      mem.appendCase({ at, kind: 'act-parked', subject: key, why: `${n}번 연속 실패 — ${r.line.slice(0, 160)}`, ...(id !== null ? { refs: [postedMsgRef(id)] } : {}), decidedBy: by, supervisedBy: card.supervisor });
    }
  }
  mem.appendCase({ at, kind: r.ok ? 'act' : 'act-failed', subject: key, why: `${r.line} · 이유: ${pa.why}`, ...(r.ref ? { refs: [r.ref] } : {}),
    decidedBy: by, supervisedBy: card.supervisor, ...(r.undo ? { extra: { undo: r.undo } } : {}) });
  // self-learning: the outcome of an action is a pattern too (`act:<action>:fail` 3× → «this action keeps failing» candidate)
  if (!r.ok && notePattern(ctx.state, `act:${pa.action}:fail`, ctx.now.getTime()))
    addCandidate(mem, `act:${pa.action}:fail`, `${pa.action} 이 일주일에 3번 실패했다 (마지막: ${r.line.slice(0, 160)}) — 같은 대상에 반복하기 전에 원인을 먼저 본다.`, ctx.now);
  return { status: r.ok ? 'acted' : 'failed', line: r.line, ...(r.ref ? { ref: r.ref } : {}), ...(r.ok && r.readback ? { readback: r.readback } : {}), journal: journalRow(card, at, r.ok ? 'acted' : 'failed', pa, r.line, by, obs, r) };
}

/** SUPERVISOR-CORRECTION-JOURNAL: one journal row for one decided correction (before = what the body saw of the target). */
function journalRow(card: AgentCard, at: string, status: JournalRow['status'], pa: PlannedAction, line: string, by: string, obs: Observation, r: ActionResult | null): JournalRow {
  const seen = obs.subjects.find(s => s.id === pa.target || s.id.endsWith(`:${pa.target}`) || pa.target.endsWith(`:${s.id}`));
  const expected = (r?.expectedImprovement ?? (r?.readback ? `${r.readback.action}:${r.readback.target ?? pa.target}` : pa.why)).trim();
  return { v: 1, at, agent: card.id, status, action: pa.action, target: pa.target, what: line.slice(0, 300), why: pa.why.slice(0, 300),
    before: r?.before ?? (seen ? `${seen.kind} · ${seen.summary}`.slice(0, 200) : null), after: status === 'acted' ? (r?.after ?? line).slice(0, 200) : null,
    ...(expected ? { expectedImprovement: expected.slice(0, 300) } : {}),
    evidence: [`case:${card.id}@${at}`, ...(r?.ref ? [r.ref] : [])], undo: r?.undo ?? null, source: by === card.address ? 'tick' : 'voice', by,
    ...(status === 'acted' ? {} : { reason: line.slice(0, 300) }) };
}

/** DETECT-TO-ACTION: « · 대기 N(쿨다운 a:b 12:04Z…)» — a waiting action says why, so a flat KPI with «행동 0» reads as
 *  «my next step is due at …», never as an unexplained refusal. */
export function deferredLine(deferred: readonly string[]): string {
  if (!deferred.length) return '';
  const cool = deferred.filter(d => d.includes('쿨다운')).length;
  return ` · 대기 ${deferred.length}(${cool ? `쿨다운 ${cool}` : ''}${cool && deferred.length > cool ? ' · ' : ''}${deferred.length > cool ? `멈춤 ${deferred.length - cool}` : ''} — ${deferred[0]!.slice(0, 120)})`;
}

import { DEFAULT_TICK_GRAPH, type TickGraph, type TickStep, type StepOutcome } from './runtime-tick-graph.js';
export { DEFAULT_TICK_GRAPH, TICK_STEPS } from './runtime-tick-graph.js';
export type { TickGraph, TickStep, StepOutcome } from './runtime-tick-graph.js';

/** LOOP-AGENT-V3-SMART-2: what the shell runs from the agent.yaml hook nodes (reflect · plan · learn-knowhow · retro) — data only,
 *  the same code for every supervisor. Absent = the v2 tick exactly (SUP-V3-EQUIV). */
export interface ShellSmart { readonly cfg: SmartConfig }

interface TickRun {
  readonly card: AgentCard; readonly body: AgentBody; readonly ports: AgentPorts; readonly now: Date; readonly at: string;
  readonly lvl: AgentLevel; readonly state: AgentState; ctx: BodyCtx | null;
  readonly smart: ShellSmart | null; planOut: ShellPlan | null; smartRows: ActionRow[]; learned: { created: string[]; promoted: string[] } | null; retro: RetroEntry | null;
  readonly budget: TickBudget<string[]> | null;
  readonly budgetDeferred: Set<string>;
  /** tick_act_reserve_sec: the time promised to the planned actions, whatever observe or the ledger pass spent. */
  readonly actReserveMs: number;
  judged: boolean;
  planHadWork: boolean;
  obs: Observation | null; ok: boolean | null; err: string | null; subjectLost: boolean;
  /** ORGAN-TARGET-FROM-PHASE-LEDGER r1e: the flow KPI line when it missed its target in force (ports.flowKpi) · null = met / unmeasured / no port. */
  flowMiss: string | null;
  /** the flow port answered «unmeasured» (ok null) — the ladder then claims no recovery on the control KPI alone. */
  flowUnmeasured: boolean;
  plan: PlannedAction[]; actionSlotsUsed: number; acted: string[]; refused: string[]; failed: string[]; candidates: string[]; promoted: string[]; journal: JournalRow[];
  breach: TickReport['breach']; escalated: boolean; walked: string[];
  /** DETECT-TO-ACTION: why each planned action waits (cooldown · parked) — the 11-27 journals counted these as «거절». */
  deferred: string[];
  readback: TickReport['readback'] | null;
  /** DSP-ACT-HOT-PATH: the act step's own wall clock (the tick's) · its sections land in last-tick budget.actSteps. */
  readonly clock: () => number;
  actSteps: ActSteps | null;
  v2?: V2TickHookOption | null;
  v2MemoryWrite?: ElanMemoryWriteHookResult | null;
  late?: readonly string[];
}

/** The incident ladder's verdict (ORGAN-TARGET r1e): a flow KPI that missed its target in force is a breach whatever the control
 *  KPI says · an unmeasured flow KPI never turns a held control KPI into «recovered» (null = the ladder holds where it is) · no
 *  flow port = the control KPI alone. */
function ladderOk(r: TickRun): boolean | null {
  if (r.flowMiss !== null) return false;
  if (r.flowUnmeasured && r.ok === true) return null;
  return r.ok;
}

function provisionalKpi(r: TickRun): boolean {
  return !r.judged && (r.budget !== null || r.budgetDeferred.has('observe'));
}

function tickKpiLine(r: TickRun, value: number | null): string {
  const line = r.obs?.kpiBreach ?? kpiLine(r.card.kpi, value);
  return provisionalKpi(r) ? `잠정(partial) · ${line}` : line;
}


function startActSteps(r: TickRun) {
  const sec = (ms: number): number => Math.round(ms / 100) / 10;
  const acc = { closedLoop: 0, raiseObserved: 0, plan: 0, actions: 0 };
  const reads0 = incidentReadStats();
  let slow: { key: string; ms: number } | null = null;
  const timeSync = <T>(name: keyof typeof acc, fn: () => T): T => { const t0 = r.clock(); try { return fn(); } finally { acc[name] += r.clock() - t0; } };
  return {
    timeSync,
    async time<T>(name: keyof typeof acc, fn: () => Promise<T>): Promise<T> { const t0 = r.clock(); try { return await fn(); } finally { acc[name] += r.clock() - t0; } },
    async action<T>(key: string, fn: () => Promise<T>): Promise<T> {
      const t0 = r.clock();
      try { return await fn(); } finally { const ms = r.clock() - t0; acc.actions += ms; if (!slow || ms > slow.ms) slow = { key, ms }; }
    },
    finish(): void {
      const reads = incidentReadStats();
      const done = slow as { key: string; ms: number } | null;
      r.actSteps = { closedLoop: sec(acc.closedLoop), raiseObserved: sec(acc.raiseObserved), plan: sec(acc.plan), actions: sec(acc.actions),
        incidentReads: reads.n - reads0.n, incidentReadSec: sec(reads.ms - reads0.ms), ...(done ? { slowestAction: `${done.key} ${sec(done.ms)}s` } : {}) };
    },
  };
}

const STEP: Readonly<Record<TickStep, (r: TickRun) => Promise<StepOutcome>>> = {
  async observe(r) {
    const { card, ports, now, at, state } = r; const mem = ports.memory;
    if (r.lvl === 'off') return 'off';
    // first journal start: today's earlier act* cases become journal rows once — before this tick adds its own
    try { backfillTodayFromCases(mem.root, card.id, now); } catch { /* fail-soft */ }
    const rc = recall(mem, `${card.goal} ${card.subject} ${card.kpi.name}`, now, { budget: 3_000, mark: false, recentKnowhow: card.id === 'train-manager' });
    const asker = createAsker(join(mem.root, 'asked'), now, loadObserveShare().lastAnswerMaxMs);
    r.late = asker.late;
    r.ctx = { now, card, state, recall: rc, level: r.lvl, ask: asker.ask };
    try { r.obs = await r.body.observe(r.ctx); }
    catch (e) {
      if (e instanceof TickBudgetExpired) {
        r.budgetDeferred.add('observe');
        r.ctx = null; // an interrupted observation did not construct a plan snapshot
        r.obs = { partial: true, kpi: null, subjects: [], facts: [e.message] };
        return 'unknown';
      }
      r.err = errorLine(e); // LOOP-READ-INCIDENT ⓓ: message first line ⊕ code location — never «?»
      mem.appendCase({ at, kind: 'observe-error', subject: card.subject || card.id, why: r.err, decidedBy: card.address, supervisedBy: card.supervisor });
      r.subjectLost = noteSubject(card, ports, state, false, at, `observe error: ${r.err}`);
      return 'error';
    }
    if (r.obs.partial) {
      r.budgetDeferred.add('observe');
      return 'unknown';
    }
    settleUnchecked(card, ports, state, r.obs, at);
    r.ok = r.obs.kpiBreach ? false : kpiOk(card.kpi, r.obs.kpi);
    // ORGAN-TARGET-FROM-PHASE-LEDGER r1e: the flow verdict is read BEFORE act ⊕ judge, so a missed flow KPI (lands 8 /h against 30)
    // keeps the breach open and cards the L0 in this tick — never a «recovered» because the control KPI held. Fail-open.
    try { const flow = ports.flowKpi?.(); r.flowMiss = flow?.ok === false ? flow.line : null; r.flowUnmeasured = flow?.ok === null; } catch { r.flowMiss = null; r.flowUnmeasured = false; }
    r.subjectLost = noteSubject(card, ports, state, !r.obs.unreadable && (r.obs.kpi !== null || r.obs.subjects.length > 0), at,
      r.obs.unreadable ?? (r.obs.facts.slice(0, 3).join(' · ') || 'KPI unknown · no subject seen'));
    return r.ok === false ? 'breach' : r.ok === true ? 'ok' : 'unknown';
  },
  async act(r) {
    const { card, ports, now, at, state } = r; const mem = ports.memory; const obs = r.obs; const ctx = r.ctx;
    if (!obs || !ctx) return 'ok';
    // DSP-ACT-HOT-PATH (12-15 20:14 · act 294.5 s · every planned action budget-deferred): each section of the act step is timed
    // so last-tick names WHERE the act went (closed loop · raised incidents · plan · actions) instead of one number.
    const steps = startActSteps(r);
    // Refresh observed incident details before the closed-loop clock can send a reminder.
    if (ports.incidents && r.lvl !== 'shadow') steps.timeSync('raiseObserved', () => raiseObserved(r, obs));
    if (ports.incidents && r.lvl !== 'shadow' && tickHasTime()) await steps.time('closedLoop', () => closedLoop(r, obs, ctx));
    // A planned action outside the card's rights (not granted yet · narrowed by policy) is recorded as «planned», not refused —
    // once per target per cooldown — so a body can carry an action its L0 has not switched on.
    const planned = steps.timeSync('plan', () => r.lvl === 'shadow' ? [] : r.smart ? smartPlan(r, r.body.plan(obs, ctx)) : r.body.plan(obs, ctx));
    if (planned.length) r.planHadWork = true;
    const handoff = r.lvl !== 'shadow' && !planned.length ? r.body.planHandoff?.(ctx) : null;
    if (handoff) r.planHadWork = true;
    if (handoff) {
      try {
        const id = ports.post(`${card.id}:${handoff.key}:${at.slice(0, 10)}`, card.supervisor, handoff.detail, 'request');
        if (id !== null) {
          r.escalated = true;
          mem.appendCase({ at, kind: 'escalate', subject: handoff.key, why: handoff.detail, refs: [postedMsgRef(id)], decidedBy: card.address, supervisedBy: card.supervisor });
        }
      } catch (error) {
        mem.appendCase({ at, kind: 'escalate', subject: handoff.key, why: `Warning: owner card delivery failed (${String(error)})`, decidedBy: card.address, supervisedBy: card.supervisor });
      }
    }
    for (const pa of planned.filter(p => !card.rights.actions.includes(p.action))) {
      const key = `planned:${pa.action}:${pa.target}`; const last = state.acted[key];
      if (last && now.getTime() - Date.parse(last) < card.rights.cooldownMin * 60_000) continue;
      state.acted[key] = at;
      mem.appendCase({ at, kind: 'planned', subject: `${pa.action}:${pa.target}`, why: `권한 꺼짐(카드 rights.actions 밖) — ${pa.why}`, decidedBy: card.address, supervisedBy: card.supervisor });
    }
    // a parked target does not take a slot of max_per_tick from the targets that can still move (SUPERVISOR-JOURNAL-DEFECTS)
    const carried = new Set(r.budget?.resumeFrom() ?? []);
    const keyOf = (p: PlannedAction) => JSON.stringify([p.action, p.target]);
    const queue = carried.size ? [...planned.filter(p => carried.has(keyOf(p))), ...planned.filter(p => !carried.has(keyOf(p)))] : planned;
    r.plan = queue.filter(p => {
      if (!card.rights.actions.includes(p.action)) return false;
      const key = `${p.action}:${p.target}`;
      const gateReason = parkedOrPendingReason(state, key, now);
      if (gateReason) { r.deferred.push(gateReason); return false; }
      // Cooldowns are waits, not attempts: scan past them before reserving the limited action window.
      const def = r.body.actions[p.action];
      const last = state.acted[`${p.action}:${p.target}`];
      const override = def?.cooldownMin?.(p.target, ctx);
      const minutes = override !== undefined && Number.isFinite(override) && override >= 0 ? override : card.rights.cooldownMin;
      if (def && last && now.getTime() - Date.parse(last) < minutes * 60_000) {
        r.deferred.push(`${p.action}:${p.target}: ${minutes}분 쿨다운 안 (마지막 ${last.slice(11, 16)}Z)`);
        return false;
      }
      if (r.body.slotLimitedActions?.has(p.action)) return true;
      if (r.actionSlotsUsed >= card.rights.maxPerTick) return false;
      // Reserve slots across every act-node visit, even if an attempt is deferred.
      r.actionSlotsUsed += 1;
      return true;
    });
    if (r.lvl === 'shadow') for (const pa of r.body.plan(obs, ctx).slice(0, card.rights.maxPerTick))
      mem.appendCase({ at, kind: 'planned', subject: `${pa.action}:${pa.target}`, why: `shadow — ${pa.why}`, decidedBy: card.address, supervisedBy: card.supervisor });
    // a failure streak older than the pattern window is forgotten (its target is long gone or long fixed)
    for (const [k, v] of Object.entries(state.failStreak ?? {})) if (now.getTime() - Date.parse(v.since) > PARK_KEEP_DAYS * 86_400_000) delete state.failStreak![k];
    const pending: string[] = [];
    // RUN-DOCTOR-RULES-ACT-WHEN-LATE (12-22: 26 h with 0 actions): observe took 93 s and the ledger pass 90 s of a 120 s tick, so every
    // rule-planned action was deferred and the judge turn got the 4 s left over. The act reserve now starts at the first action.
    // It is a floor, not a second allowance: the step ends when the later of the two clocks does (the tick's own share, or the reserve
    // counted from the first action). What did not start by then waits for the next tick.
    let own: TickBudget | null = null;
    const act = <T>(run: () => T): T => {
      if (!r.actReserveMs || !r.budget) return run();
      own ??= budget('act', { act: r.actReserveMs / 1000 }, { clock: r.clock }); // not-policy: unit conversion
      return tickTimeoutMs(Infinity) >= own.remainingMs() ? run() : withOwnTickBudget(own, run);
    };
    for (const pa of r.plan) {
      if (!act(tickHasTime)) {
        r.budgetDeferred.add('act');
        pending.push(keyOf(pa));
        continue;
      }
      const res = await steps.action(`${pa.action}:${pa.target}`, () => act(() => runAction(card, r.body, ports, ctx, obs, pa, card.address)));
      if (res.status === 'deferred' && r.budget) {
        r.budgetDeferred.add('act');
        pending.push(keyOf(pa));
      }
      if (res.status === 'acted' && ports.incidents) {
        // the body's own receipt (mail seen) AND the result contract (assign → claimed · claim-for → the hand's turn) when
        // contracts.yaml names one and the body's receipt is a different one — a seen mail is not a claimed cell
        // (VOICE-BUDGET-NOT-ACTIONS ② · 대표 11-30 09:5x); a body that already reads back the act itself keeps its one row
        if (res.readback) { expectReadback(ports.incidents, card, pa, res.readback, res.ref, now); if (res.readback.action !== pa.action && hasContract(pa.action)) expectContract(ports.incidents, card, pa, res.ref, now); }
        else expectContract(ports.incidents, card, pa, res.ref, now);
      }
      if (res.status === 'cooldown' || res.status === 'parked' || res.status === 'held' || res.status === 'deferred') r.deferred.push(res.line); // the line names the key and why («a:b: 60분 쿨다운 안 (마지막 21:28Z)»)
      else (res.status === 'acted' ? r.acted : res.status === 'failed' ? r.failed : r.refused).push(`${pa.action}:${pa.target}`);
      // v3 (LOOP-AGENT-V3-SMART-2): every decided action is an outcome row the reflection reads — a failure carries its cause
      if (r.smart && (res.status === 'acted' || res.status === 'failed')) r.smartRows.push({ at, intent: shellIntent(obs.subjects.find(x => x.id === pa.target)?.kind), action: pa.action, to: 'self', key: `${pa.action}:${pa.target}:${at}`,
        outcome: res.status === 'acted' ? 'acted' : 'unacted', resolvedAt: at, ...(res.status === 'failed' ? { cause: failureCause(res.line, pa.target) } : {}) });
      if (res.journal) r.journal.push(res.journal); // a cooldown skip carries no journal row — it is not a correction
    }
    r.budget?.checkpoint(pending);
    steps.finish();
    return 'ok';
  },
  async learn(r) {
    const { card, ports, now, state } = r; const mem = ports.memory;
    for (const p of r.obs?.patterns ?? []) if (notePattern(state, p.key, now.getTime())) {
      const l = addCandidate(mem, p.key, p.lesson, now);
      if (l) {
        r.candidates.push(l.id);
        ports.post(`lesson-candidate:${card.id}:${l.id}`, card.supervisor,
          `[${card.name} · 교훈 후보 ${l.id}] ${l.text} — 같은 꼴 3회(${p.key}). 이의 없으면 12시간 뒤 승격 · 승인/거절: @loop:${card.id} 에 «${l.id} 승인|거절» 또는 eln loop agent ${card.id} lesson approve|reject ${l.id} --by ${card.supervisor}`, 'info');
      }
    }
    r.promoted = maintainLessons(mem, now).promoted.map(l => l.id);
    if (r.smart) smartLearn(r);
    return 'ok';
  },
  async judge(r) {
    const { card, ports, now, at, state } = r; const mem = ports.memory; const obs = r.obs;
    if (!obs || obs.partial || r.budgetDeferred.has('observe')) return 'ok';
    // KPI breach — speak once in the channel; card the L0 once if it lasts
    r.judged = true;
    const breachWhy = (obs.kpiBreach ?? r.flowMiss ?? kpiLine(card.kpi, obs.kpi)) + (obs.kpiDetail ? ` · ${obs.kpiDetail}` : '');
    const step = breachStep({ ok: state.kpiOk, since: state.breachSince }, ladderOk(r), at);
    r.breach = step.event; state.breachSince = step.next.since;
    // A new explicit cause can surface mid-incident. Preserve the escalation clock across it and unknown ticks.
    const announceCause = r.breach === 'ongoing' && obs.kpiBreach && !state.kpiBreachAnnounced;
    if (r.breach !== null) state.kpiBreachAnnounced = r.breach !== 'recovered' && (!!obs.kpiBreach || (r.breach === 'ongoing' && !!state.kpiBreachAnnounced));
    if (r.breach === 'new' || announceCause) {
      mem.appendCase({ at, kind: 'kpi-breach', subject: card.kpi.name, why: breachWhy, decidedBy: card.address, supervisedBy: card.supervisor });
      ports.speak?.(`⚠️ [${card.name}] ${breachWhy} · 대상 ${obs.subjects.length} · 행동 ${r.acted.length ? r.acted.join(', ') : '없음'}`);
    }
    if (r.breach === 'ongoing') {
      const since = step.next.since ?? at;
      if ((step.breachMin ?? 0) >= card.escalateAfterMin) {
        const id = ports.post(`kpi-breach:${card.id}:${since}`, card.supervisor,
          `[${card.name} → L0 ${card.supervisor}] KPI 위반 ${Math.round((now.getTime() - Date.parse(since)) / 60_000)}분 — ${breachWhy} · 대상 ${obs.subjects.slice(0, 5).map(s => s.id).join(', ') || '없음'} · 내 행동으로 안 닫힌다 · 판단: @loop:${card.id} 또는 eln loop agent ${card.id} status`, 'request');
        if (id !== null) { r.escalated = true; mem.appendCase({ at, kind: 'escalate', subject: card.kpi.name, why: `L0 ${card.supervisor} 카드 ${cardLabel(id)}`, refs: [postedMsgRef(id)], decidedBy: card.address, supervisedBy: card.supervisor }); }
      }
    } else if (r.breach === 'recovered') {
      mem.appendCase({ at, kind: 'kpi-recovered', subject: card.kpi.name, why: breachWhy, decidedBy: card.address, supervisedBy: card.supervisor });
      ports.speak?.(`✅ [${card.name}] 회복 — ${breachWhy}`);
    }
    // ELAN-V2: invoke `v2.memory.write_hook` (or report non-compliance) once outcome & breach status are known.
    if (r.v2) {
      if (r.v2.hasV2Block && ladderOk(r) === false && r.acted.length > 0) {
        const firstAct = r.acted[0]!;
        const sep = firstAct.indexOf(':');
        const action = sep >= 0 ? firstAct.slice(0, sep) : firstAct;
        const target = sep >= 0 ? firstAct.slice(sep + 1) : card.id;
        state.lastBreachAct = {
          action,
          target,
          at,
          ...(obs.incidents?.[0]?.key ? { incidentKey: obs.incidents[0].key } : {}),
        };
      }
      const hookEvents: ElanOutcomeEvent[] = [];
      for (const closed of obs.closedIncidents ?? []) {
        hookEvents.push({
          incidentKey: closed.key,
          action: closed.action,
          target: closed.target,
          closed: true,
          outcome: 'healed',
          at,
          ...(closed.note ? { note: closed.note } : {}),
        });
      }
      if (r.breach === 'recovered') {
        const firstAct = r.acted[0];
        const sep = firstAct ? firstAct.indexOf(':') : -1;
        const action = firstAct ? (sep >= 0 ? firstAct.slice(0, sep) : firstAct) : state.lastBreachAct?.action ?? 'recover';
        const target = firstAct ? (sep >= 0 ? firstAct.slice(sep + 1) : card.id) : state.lastBreachAct?.target ?? card.id;
        hookEvents.push({
          incidentKey: state.lastBreachAct?.incidentKey ?? `breach:${card.kpi.name}`,
          action,
          target,
          closed: true,
          outcome: 'healed',
          at,
          ...(state.lastBreachAct ? { mttrMin: Math.max(0, Math.round((now.getTime() - Date.parse(state.lastBreachAct.at)) / 60_000)) } : {}),
        });
        delete state.lastBreachAct;
      }
      if ((r.readback?.met ?? 0) > 0 && !hookEvents.length) {
        const firstAct = r.acted[0];
        const sep = firstAct ? firstAct.indexOf(':') : -1;
        hookEvents.push({
          incidentKey: `readback:${card.id}`,
          action: firstAct ? (sep >= 0 ? firstAct.slice(0, sep) : firstAct) : state.lastBreachAct?.action ?? 'recover',
          target: firstAct ? (sep >= 0 ? firstAct.slice(sep + 1) : card.id) : state.lastBreachAct?.target ?? card.id,
          closed: true,
          outcome: 'healed',
          at,
        });
      }
      if (!r.v2.hasV2Block || hookEvents.length > 0 || !r.v2.writeHook) {
        r.v2MemoryWrite = afterOutcomeWriteHook({
          agentId: card.id,
          address: card.address,
          supervisor: card.supervisor,
          memory: mem,
          hasV2Block: r.v2.hasV2Block,
          writeHook: r.v2.writeHook,
          events: hookEvents,
          now,
          onNonCompliant: r.v2.onNonCompliant,
        });
      }
    }
    return 'ok';
  },
  async finish(r) {
    const { card, ports, at, state } = r; const mem = ports.memory;
    if (r.lvl === 'off') { ports.beat({ name: beatName(card.id), saw: 0, everyMin: card.heartbeatEveryMin, err: 'level off' }); return 'ok'; }
    if (r.err !== null) {
      state.lastTickAt = at; state.ticks += 1; mem.writeState(state);
      ports.beat({ name: beatName(card.id), saw: 0, everyMin: card.heartbeatEveryMin, err: r.err });
      return 'ok';
    }
    const obs = r.obs!;
    if (!provisionalKpi(r)) {
      const ok = ladderOk(r);
      if (ok !== null) state.kpiOk = ok;
      state.lastKpi = obs.kpi; state.kpiHistory.push({ at, v: obs.kpi });
    }
    state.lastTickAt = at; state.ticks += 1;
    mem.writeState(state);
    // SUPERVISOR-CORRECTION-JOURNAL — one line per correction ⊕ the rollup of windows that ended (OP digest ⊕ ws:supervisors)
    try { appendJournal(mem.root, r.journal); } catch { /* fail-soft: the cases row keeps it */ }
    if (ports.rollup) { try { emitWindowRollups(mem.root, card.id, r.now, ports.rollup); } catch { /* fail-soft */ } }
    // A measured breach without an eligible action must preserve what was observed, not silently look like an idle tick.
    // Failed/refused attempts and partial ticks stay visible as failures, not as explained inactivity.
    const reasonLimit = r.card.policies?.no_action_reason_max_chars;
    if (reasonLimit !== undefined && (!Number.isSafeInteger(reasonLimit) || reasonLimit < 1)) throw new Error('no_action_reason_max_chars must be a positive integer');
    const fullReason = r.judged && ladderOk(r) === false && r.lvl !== 'shadow' && !r.budgetDeferred.size && !r.acted.length && !r.failed.length && !r.refused.length && (!r.plan.length || r.deferred.length > 0)
      ? `${r.plan.length ? 'All planned actions deferred' : 'No eligible action planned'}; ${[...r.deferred, ...obs.subjects.map(s => s.summary), ...obs.facts].filter(Boolean).join(' · ') || 'no actionable subject observed'}` : null;
    const noActionReason = fullReason && reasonLimit !== undefined && fullReason.length > reasonLimit
      ? `${fullReason.slice(0, reasonLimit)}… [truncated]` : fullReason;
    mem.appendCase({ at, kind: 'tick', subject: card.kpi.name, why: `${tickKpiLine(r, obs.kpi)} · 대상 ${obs.subjects.length} · 행동 ${r.acted.length}/${r.plan.length}${r.refused.length ? ` · 거절 ${r.refused.length}` : ''}${r.failed.length ? ` · 실패 ${r.failed.length}` : ''}${deferredLine(r.deferred)}${noActionReason ? ` · no action: ${noActionReason}` : ''}`,
      decidedBy: card.address, supervisedBy: card.supervisor, extra: { level: r.lvl, ...(noActionReason ? { noActionReason } : {}), ...(r.budgetDeferred.size ? { partial: true, deferred: [...r.budgetDeferred] } : {}), ...(r.walked.join('>') !== 'observe>act>learn>judge>finish' ? { walked: r.walked } : {}) } });
    ports.beat({ name: beatName(card.id), saw: obs.subjects.length, everyMin: card.heartbeatEveryMin, last: at });
    // A completed healthy monitoring pass is work even when no repair is needed. Never certify unknown,
    // partial, shadow, failed, refused or deferred work as a successful monitoring pass.
    if (r.judged && ladderOk(r) === true && obs.kpi !== null && Number.isFinite(obs.kpi) && !obs.partial && !obs.unreadable && !r.late?.length && r.lvl !== 'shadow'
      && !r.budgetDeferred.size && !r.planHadWork && !r.plan.length && !r.acted.length && !r.failed.length && !r.refused.length && !r.deferred.length) {
      mem.appendCase({ at, kind: 'monitor', subject: card.kpi.name, why: `Healthy monitoring pass: ${tickKpiLine(r, obs.kpi)} · ${obs.facts.join(' · ')}`,
        decidedBy: card.address, supervisedBy: card.supervisor });
    }
    if (r.smart?.cfg.retro && tickHasTime()) smartRetro(r);
    return 'ok';
  },
};

// ── closed loop (LOOP-AGENT-V3-CLOSED-LOOP · 대표 11-29 10:3x readback) ────────────────────────────────────────────────

/** Register the receipt an acted action expects (kit/incident readback · one per action · target · ref). */
function expectReadback(io: IncidentIo, card: AgentCard, pa: PlannedAction, rb: NonNullable<ActionResult['readback']>, ref: string | undefined, now: Date): void {
  try {
    incidentReadback(io, { action: rb.action, target: rb.target ?? pa.target, by: card.address, act: pa.action, actTarget: pa.target, ref: rb.ref ?? ref ?? `${pa.action}:${pa.target}@${now.toISOString()}`,
      ...(rb.owner ? { owner: rb.owner } : {}), ...(rb.severity ? { severity: rb.severity } : {}), ...(rb.deadlineMin ? { deadlineMin: rb.deadlineMin } : {}) }, now);
  } catch { /* fail-soft: the action happened; a missing readback is visible as «no readback row» */ }
}

const hasContract = (action: string): boolean => { try { return contractFor(loadOutcomeContracts().contracts, action) !== null; } catch { return false; } };

/** The incidents the body named this tick (Observation.incidents) → kit/incident raise (merged while unresolved · no
 *  second mail). Generic: the body names the fault and its owner; the shell only carries it to the one ledger. */
function raiseObserved(r: TickRun, obs: Observation): void {
  const { card, ports, now } = r;
  for (const inc of obs.incidents ?? []) {
    try {
      const res = raiseIncident(ports.incidents!, { key: inc.key, owner: inc.owner, by: card.address, detail: inc.detail, ...(inc.severity ? { severity: inc.severity } : {}), ...(inc.refs ? { refs: inc.refs } : {}) }, now);
      if (res.outcome === 'opened') ports.memory.appendCase({ at: r.at, kind: 'incident', subject: inc.key, why: inc.detail.slice(0, 300), refs: [`incident:${inc.key}`], decidedBy: card.address, supervisedBy: card.supervisor });
    } catch { /* fail-open: a broken ledger never stops the tick */ }
  }
}

/** OUTCOME-CHECK-ONE: an acted action whose body named no readback gets its contract (kit/outcome-check contracts.yaml) —
 *  «sent» is never «done» by default. No contract → one uncontracted row (the auditor's fact line), never silent. */
function expectContract(io: IncidentIo, card: AgentCard, pa: PlannedAction, ref: string | undefined, now: Date): void {
  try {
    const { contracts } = loadOutcomeContracts();
    if (contracts?.selfEvident.includes(pa.action)) return; // declared: the act's own return is its result (report · undo steps)
    // no act/actTarget: the readback retry only extends the deadline once — the body's own ladder (claim-for · its next
    // tick) is the heal, never a second identical act the contract invented
    expectOutcome(io, contracts, { action: pa.action, target: pa.target, by: card.address, ...(ref ? { ref } : {}) }, now);
  } catch { /* fail-soft: the action happened; the missing row is visible as «no readback row» */ }
}

/** Walk this agent's pending readbacks (met → closed · past deadline → one retry of the same action → incident) and climb
 *  the clocks of the incidents this agent raised or joined. No body probe = every receipt is unknown (never «met»). */
async function closedLoop(r: TickRun, obs: Observation, ctx: BodyCtx): Promise<void> {
  const { card, ports, now } = r; const io = ports.incidents!;
  try {
    const probe = (rb: Readback): boolean | null => (r.body.readback ? r.body.readback(rb, { ...ctx, obs }) : null);
    // contract rows (rb.expect) by the generic probe · body-declared rows by the body's own
    const chk = await checkAgentOutcomes(io, card.address, now, ports.outcomes ?? null, probe, rb => !r.body.skipReadback?.(rb));
    const retried: string[] = [];
    for (const rb of chk.retry) {
      if (!rb.act) continue;
      const res = await runAction(card, r.body, ports, ctx, obs, { action: rb.act, target: rb.actTarget ?? rb.target, why: `readback retry ${rb.attempt} — ${rb.why ?? ''}` }, card.address, { ignoreCooldown: true });
      retried.push(`${rb.act}:${rb.target}:${res.status}`);
      if (res.journal) r.journal.push(res.journal);
    }
    const climbed = incidentTick(io, now, { only: i => i.meta.detectors.includes(card.address) });
    r.readback = { met: chk.met.length, retried, failed: chk.failed.map(f => f.id), waiting: chk.waiting, climbed: [...climbed.climbed, ...climbed.carded] };
    for (const m of chk.met) {
      const key = `${m.act ?? m.action}:${m.actTarget ?? m.target}`;
      if (ctx.state.failStreak?.[key]) delete ctx.state.failStreak[key];
      r.journal.push({
        v: 1, at: r.at, agent: card.id, status: 'acted', action: m.act ?? m.action, target: m.actTarget ?? m.target,
        what: `verified met: ${m.action}:${m.target}`, why: m.why ?? `readback ${m.id} verified`,
        before: null, after: 'met', expectedImprovement: `${m.action}:${m.target}`, verification: 'met',
        evidence: [`readback:${m.id}`, ...(m.ref ? [m.ref] : [])], undo: null, source: 'tick', by: card.address,
      });
    }
    for (const f of chk.failed) {
      const vStatus = f.unmeasured ? 'unmeasured' : 'no-effect';
      r.journal.push({
        v: 1, at: r.at, agent: card.id, status: 'failed', action: f.act ?? f.action, target: f.actTarget ?? f.target,
        what: `verified ${vStatus}: ${f.action}:${f.target}`, why: f.why ?? `readback ${f.id} ${vStatus}`,
        before: null, after: vStatus, expectedImprovement: `${f.action}:${f.target}`, verification: vStatus,
        evidence: [`readback:${f.id}`, ...(f.ref ? [f.ref] : [])], undo: null, source: 'tick', by: card.address,
        reason: `${vStatus}: ${f.why ?? f.action}`,
      });
      if (!f.unmeasured) {
        const key = `${f.act ?? f.action}:${f.actTarget ?? f.target}`;
        const streaks = (ctx.state.failStreak ??= {});
        const cur = streaks[key]; const n = (cur?.n ?? 0) + 1; const since = cur?.since ?? r.at;
        const lastLine = `verified no-effect: ${f.action}:${f.target}${f.why ? ` (${f.why})` : ''}`.slice(0, 200);
        streaks[key] = { n, since, last: lastLine, ...(n >= PARK_AFTER_FAILS ? { parkedAt: r.at } : {}) };
        if (n >= PARK_AFTER_FAILS && !cur?.parkedAt) {
          const parkTo = routeDecisionLive({ kind: 'act-parked', from: card.address, fallback: card.supervisor }).to;
          const id = ports.post(`act-parked:${card.id}:${key}:${since}`, parkTo,
            `[${card.name} → ${parkTo === card.supervisor ? `L0 ${parkTo}` : parkTo}] ${key} 가 ${n}번 연속 효과 없음 — 같은 대상 재시도를 멈춘다(${PARK_RETRY_H}h 뒤 한 번 다시) · 마지막: ${lastLine} · 판단: @loop:${card.id} 또는 eln loop agent ${card.id} status`, 'request');
          ports.memory.appendCase({ at: r.at, kind: 'act-parked', subject: key, why: `${n}번 연속 효과 없음 — ${lastLine.slice(0, 160)}`, ...(id !== null ? { refs: [postedMsgRef(id)] } : {}), decidedBy: card.address, supervisedBy: card.supervisor });
        }
      }
      ports.memory.appendCase({ at: r.at, kind: 'readback-failed', subject: `${f.action}:${f.target}`, why: f.why ?? 'no readback', refs: [`incident:${f.unmeasured ? 'unmeasured' : 'readback'}:${f.id}`], decidedBy: card.address, supervisedBy: card.supervisor });
    }
  } catch { /* fail-open: a broken ledger never stops the tick */ }
}

// ── v3 hooks on the shell (LOOP-AGENT-V3-SMART-2) — every one fail-open: a broken store never stops the tick ─────────────

/** plan: the body's plan rewritten by what the agent learned (knowhow ⊕ lesson ⊕ agent.yaml fallback) and refused by its soul. */
function smartPlan(r: TickRun, planned: readonly PlannedAction[]): PlannedAction[] {
  try {
    const mem = r.ports.memory; const store = fileSmartStore(mem.root); const subjects = r.obs?.subjects ?? [];
    const blocks = mem.knowhow().text.split(/^(?=##\s+K-)/mu);
    const knowhowId = (marker: string): string | null => /^##\s+(K-[A-Z0-9-]+-\d+)/u.exec(blocks.find(b => b.includes(marker)) ?? '')?.[1] ?? null;
    let learnedText = ''; try { learnedText = readFileSync(join(mem.root, 'knowhow', 'learned.md'), 'utf8'); } catch { /* none yet */ }
    const sp = shellPlan({ cfg: r.smart!.cfg, lessons: store.lessons(), knowhowId,
      planned: planned.map(p => ({ ...p, kind: shellIntent(subjects.find(x => x.id === p.target)?.kind) })),
      human: humanMemory({ learnedText, lessons: mem.lessons(), self: r.card.address }),
      failedOn: (a, t) => (r.state.failStreak?.[`${a}:${t}`]?.n ?? 0) > 0 || r.body.canSubstitute?.(a, t, r.ctx!) === false });
    r.planOut = sp;
    for (const l of sp.lines) if (l.from || l.refused) mem.appendCase({ at: r.at, kind: 'plan', subject: `${l.from ?? l.action}:${l.target}`, why: `${l.refused ? 'refused' : `→ ${l.action}`} · ${l.why}`.slice(0, 400), refs: [...l.cites].slice(0, 4), decidedBy: r.card.address, supervisedBy: r.card.supervisor });
    return sp.lines.filter(l => !l.refused).map(l => ({ action: l.action, target: l.target, why: l.why }));
  } catch { return [...planned]; }
}

/** reflect ⊕ learn-knowhow: this tick's outcome rows → «same action failed N in a row» → one lesson with the cause → one knowhow line. */
function smartLearn(r: TickRun): void {
  try {
    const mem = r.ports.memory; const store = fileSmartStore(mem.root); const cfg = r.smart!.cfg;
    if (r.smartRows.length) store.writeActions([...store.actions(), ...r.smartRows]);
    const s = beginSmart({ cfg, store, now: r.now, l0: r.card.supervisor, readings: [{ name: r.card.kpi.name, value: r.obs?.kpi ?? null }],
      knowhow: cfg.learn ? { text: () => mem.knowhow().text, add: (item, by, now) => mem.addKnowhow(item, by, now) } : null });
    s.save();
    r.learned = { created: s.learned.created, promoted: s.learned.promoted };
    for (const k of s.learned.promoted) mem.appendCase({ at: r.at, kind: 'knowhow-learned', subject: k, why: s.lessons.find(l => l.promoted === k)?.text.slice(0, 300) ?? k, decidedBy: r.card.address, supervisedBy: r.card.supervisor });
  } catch { /* fail-open */ }
}

/** retro: every retro_every_h — journal ⊕ KPI window → what worked · what failed and why · one change to try. */
function smartRetro(r: TickRun): void {
  try {
    const store = fileSmartStore(r.ports.memory.root); const st = store.state();
    const due = retroDue(r.smart!.cfg, st, r.now);
    if (due) { r.retro = writeRetro({ memory: r.ports.memory, card: r.card, actions: r.smart!.cfg.actions, now: r.now, windowH: r.smart!.cfg.retroEveryH }); st.lastRetroAt = r.at; }
    store.writeState(st);
  } catch { /* fail-open */ }
}

/** One retro entry over the last `windowH` hours of this agent (the tick hook and `eln loop agent <id> retro` both call this). */
export function writeRetro(i: { memory: AgentMemory; card: Pick<AgentCard, 'id' | 'kpi' | 'address' | 'supervisor'>; actions: SmartConfig['actions']; now: Date; windowH: number }): RetroEntry {
  const mem = i.memory; const nowMs = i.now.getTime();
  let rows: JournalRow[] = []; try { rows = readJournal(mem.root, nowMs - i.windowH * 3_600_000, nowMs + 1); } catch { rows = []; }
  const e = retro({ agent: i.card.id, now: i.now, windowH: i.windowH, rows, kpi: { name: i.card.kpi.name, target: i.card.kpi.target, dir: i.card.kpi.dir },
    kpiHistory: mem.readState().kpiHistory, lessons: fileSmartStore(mem.root).lessons(), actions: i.actions });
  appendRetro(mem.root, e);
  mem.appendCase({ at: e.at, kind: 'retro', subject: `${i.windowH}h`, why: retroLine(e).slice(0, 600), refs: [...e.evidence], decidedBy: i.card.address, supervisedBy: i.card.supervisor });
  return e;
}

/** One wake of the body (the trigger runs this). `opts.graph` = the agent.yaml body · `opts.policies` = its resolved policies. */
/** JUDGE-SCALE-OUT-WIRE (D6): a body node kind run by the caller (e.g. loop-scale-out.dispatch) — absent = a pass-through gate, so
 *  sims and tests that do not inject it never touch live stores. A throw = `fail` (the walk goes on to the terminal). */
export type TickNodeRunner = (agentId: string) => Promise<StepOutcome>;

export async function tickAgent(baseCard: AgentCard, body: AgentBody, ports: AgentPorts, now = new Date(), opts: { graph?: TickGraph; policies?: Readonly<Record<string, number>>; smart?: ShellSmart | null; nodeRunners?: Readonly<Record<string, TickNodeRunner>>; v2?: V2TickHookOption | null; clockMs?: () => number } = {}): Promise<TickReport> {
  return withPolicies(opts.policies ?? baseCard.policies, async () => {
    if (ports.writeFrozen?.()) {
      return { id: baseCard.id, at: now.toISOString(), level: levelOf(baseCard, ports.memory).level,
        subjects: 0, planned: 0, acted: [], refused: [], failed: [], kpi: null, kpiOk: null,
        kpiLine: kpiLine(baseCard.kpi, null), breach: null, escalated: false, candidates: [], promoted: [],
        error: 'HQ write freeze is active' };
    }
    const mem = ports.memory; const card = nowCard(baseCard, mem); const at = now.toISOString();
    const policies = opts.policies ?? baseCard.policies ?? {};
    const clock = opts.clockMs ?? Date.now;
    const phases = createPhaseClock(clock);
    const state = mem.readState();
    const checkpointKey = 'tick-budget:actions';
    const wall = policies.tick_wall_budget_sec === undefined ? null : budget<string[]>('tick_wall_budget_sec', policies, {
      clock,
      load: () => state.marks?.[checkpointKey]?.split('\n'),
      save: keys => {
        if (keys.length) (state.marks ??= {})[checkpointKey] = keys.join('\n');
        else if (state.marks) delete state.marks[checkpointKey];
      },
    });
    const finishReserveMs = (policies.tick_finish_reserve_sec ?? 0) * 1000; // not-policy: unit conversion
    const actReserveMs = (policies.tick_act_reserve_sec ?? 0) * 1000; // not-policy: unit conversion
    const maintenanceReserveMs = (policies.tick_maintenance_reserve_sec ?? 0) * 1000; // not-policy: unit conversion
    const r: TickRun = { card, body, ports, now, at, lvl: levelOf(card, mem).level, state, budget: wall, budgetDeferred: new Set(), actReserveMs, judged: false, planHadWork: false, ctx: null, obs: null, ok: null, flowMiss: null, flowUnmeasured: false, err: null, subjectLost: false,
      plan: [], actionSlotsUsed: 0, acted: [], refused: [], failed: [], candidates: [], promoted: [], journal: [], breach: null, escalated: false, walked: [], deferred: [],
      smart: opts.smart ?? null, planOut: null, smartRows: [], learned: null, retro: null, readback: null, clock, actSteps: null, v2: opts.v2 ?? null, v2MemoryWrite: null };
    const g = opts.graph ?? DEFAULT_TICK_GRAPH;
    const visits = new Map<string, number>();
    let node = g.entry;
    for (let hops = 0; hops < 50 && !g.terminal.includes(node); hops++) {
      const n = g.nodes.find(x => x.node_id === node);
      if (!n) break;
      const v = (visits.get(node) ?? 0) + 1; visits.set(node, v);
      if (v > (n.max_visits ?? 1)) break;
      const hook = n.kind ? opts.nodeRunners?.[n.kind] : undefined;
      const execute = async (): Promise<StepOutcome> => hook
        ? (r.lvl === 'off' ? 'ok' : await hook(card.id).catch((): StepOutcome => 'error'))
        : n.step === 'gate' ? 'ok' : STEP[n.step](r);
      const reserve = n.step === 'finish' ? 0 : finishReserveMs
        + (n.step === 'observe' || n.step === 'act' ? maintenanceReserveMs : 0)
        // the act step's share is off the table before the look begins (loop-tick-budget.yaml act_share)
        + (n.step === 'observe' ? Math.max(actReserveMs, (wall?.remainingMs() ?? 0) * loadObserveShare().actShare) : 0);
      const slice = wall?.slice(Infinity, reserve);
      const required = n.step === 'observe' || n.step === 'act' || n.step === 'finish';
      let out: StepOutcome;
      if (slice && !required && !slice.hasTime()) {
        r.budgetDeferred.add(n.node_id);
        out = 'ok';
      } else {
        out = await phases.time(n.node_id, () => slice ? withTickBudget(slice, execute) : execute());
      }
      if (n.step !== 'gate') r.walked.push(n.step);
      const next = g.edges.find(e => e.from === node)?.map[out];
      if (!next) break;
      node = next;
    }
    if (r.ctx && r.obs) {
      try { await body.onTickEnd?.(r.ctx, r.acted); } catch { /* accountability must not interrupt the tick */ }
    }
    const base = { ...r.obs?.cardCounts, id: card.id, at, level: r.lvl, candidates: r.candidates, promoted: r.promoted };
    if (r.lvl === 'off') return { ...base, subjects: 0, planned: 0, acted: [], refused: [], failed: [], kpi: null, kpiOk: null, kpiLine: kpiLine(card.kpi, null), breach: null, escalated: false };
    if (r.err !== null) return { ...base, subjects: 0, planned: 0, acted: [], refused: [], failed: [], kpi: null, kpiOk: null, kpiLine: kpiLine(card.kpi, null), breach: null, escalated: false, error: r.err, ...(r.subjectLost ? { subjectLost: true } : {}) };
    const kpi = r.obs?.kpi ?? null;
    const starved = card.id === 'run-doctor' && r.plan.length > 0 && !r.acted.length && r.budgetDeferred.has('act');
    const line = starved ? 'RED: act budget exhausted before any planned repair ran' : tickKpiLine(r, kpi);
    return { ...base, ...(r.obs?.phaseMs ? { phaseMs: { ...r.obs.phaseMs } } : {}), ...(r.budgetDeferred.size ? { partial: true as const } : {}), ...(r.late?.length ? { late: r.late } : {}), ...(wall ? { budget: { phases: phases.phases(), deferred: [...r.budgetDeferred], ...(r.actSteps ? { actSteps: r.actSteps } : {}) } } : {}), kpi, kpiOk: starved ? false : provisionalKpi(r) ? null : r.ok, kpiLine: r.obs?.summary ? `${line} · ${r.obs.summary}` : line, subjects: r.obs?.subjects.length ?? 0, planned: r.plan.length, acted: r.acted, refused: r.refused, failed: r.failed, ...(r.deferred.length ? { deferred: r.deferred } : {}),
      breach: r.breach, escalated: r.escalated, ...(r.subjectLost ? { subjectLost: true } : {}),
      ...(r.planOut ? { plan: r.planOut } : {}), ...(r.learned && (r.learned.created.length || r.learned.promoted.length) ? { learned: r.learned } : {}), ...(r.retro ? { retro: retroLine(r.retro) } : {}), ...(r.readback ? { readback: r.readback } : {}),
      ...(r.v2MemoryWrite ? { v2MemoryWrite: r.v2MemoryWrite } : {}) };
  });
}

// ── voice ───────────────────────────────────────────────────────────────────────────────────────────────────────────
export interface VoiceMessage { readonly id: number | string; readonly from: string; readonly body: string; readonly at: string; readonly channel: string; readonly thread?: string;
  /** MAIL-CAPS-IMPORTANCE: the mail's canonical kind / intent · ledger priority · refs (dedupKey:/causeRef:) · the body without the
   *  context the inbox pass appends (the dedupe key reads this). Absent = immediate (a person at the terminal · els · ✋). */
  readonly kind?: string | null; readonly priority?: number | null; readonly refs?: readonly string[]; readonly rawBody?: string }
/** `withheld` (DSP-VOICE-REFUSAL-LOOP): the voice refused its own role on every model asked — the reply is NOT mailed (the own-inbox
 *  door acks the mail instead) and incident `voice-refused:<agent>` (owner TC) carries it. */
export interface VoiceResult { readonly msg: VoiceMessage; readonly folded: boolean; readonly reply: string; readonly refs: string[]; readonly actions: string[]; readonly model: string | null; readonly escalated: boolean; readonly withheld?: boolean; readonly retryable?: boolean }

export type VoiceCmd =
  | { cmd: 'write'; path: string; content: string; why?: string }
  | { cmd: 'act'; action: string; target: string; why?: string }
  | { cmd: 'escalate'; why: string; to?: string }
  | { cmd: 'set-level'; to: string; why?: string }
  | { cmd: 'set-policy'; key: string; value: unknown; why?: string }
  | { cmd: 'lesson'; text: string }
  | { cmd: 'lesson-decide'; id: string; approve: boolean };

/** COORDINATOR-RIGHTS-PROFILE: the agent's declared rights profile (agent.yaml `rights:`) · null = none / unreadable (closed set). */
function profileOf(card: AgentCard): import('../kit/agent-rights/profile.js').EffectiveRights | null {
  try { return (require('../kit/agent-rights/profile.js') as typeof import('../kit/agent-rights/profile.js')).agentRightsFor(card.id); } catch { return null; }
}

export function voiceRights(card: AgentCard, body: AgentBody, profile: import('../kit/agent-rights/profile.js').EffectiveRights | null = null): string {
  if (profile) {
    const { profilePrompt } = require('../kit/agent-rights/profile.js') as typeof import('../kit/agent-rights/profile.js');
    return [voiceRightsClosed(card, body).replace(/ · 셸 실행 · 권한 넓히기\.$/u, ' · 프로필 밖 명령 · 권한 넓히기.'), profilePrompt(profile)].join('\n');
  }
  return voiceRightsClosed(card, body);
}
function voiceRightsClosed(card: AgentCard, body: AgentBody): string {
  const acts = card.rights.actions.map(a => `  - {"cmd":"act","action":"${a}","target":"<대상 id>","why":"…"} — ${body.actions[a]?.describe ?? '(몸에 없음)'}`).join('\n');
  return [`할 수 있는 명령(이 JSON 만 · 다른 것은 실행되지 않는다):`, acts,
    `  - {"cmd":"escalate","why":"…"} — 권한 밖·판단 필요 → L0 ${card.supervisor} · 조율자 몫이면 "to":"<주인>" (${ownersPrimer(loadDecisionRouting()) || '결정 라우팅 표'}) · L0 는 조직·KPI·연락·국면·예산 초과만`,
    `  - {"cmd":"set-level","to":"live|L1|shadow|off"} · {"cmd":"set-policy","key":"<kpi.target|wake.max_wait_min|rights.max_per_tick|rights.cooldown_min|voice.per_hour_max|escalate_after_min|rights.disable|rights.enable|focus>","value":…} · {"cmd":"lesson","text":"…"} · {"cmd":"lesson-decide","id":"L-n","approve":true|false} — 보낸 이가 ${[...policySeats(card)].join('·')} 일 때만(그 밖이면 거절된다)`,
    `하지 않는 것: ${card.rights.neverAuto.join(' · ') || '권한 밖 행동'} · 셸 실행 · 권한 넓히기.`,
    ...(body.rights ? [body.rights.text] : [])].join('\n');
}

/** LOOP-AGENT-V3-SMART-2: the agent.yaml soul block as prompt text (purpose · values · do_not · voice · serves). */
export const soulBlockText = (s: AgentSoul): string => ['## 영혼 (agent.yaml soul)', `목적: ${s.purpose}`, s.values.length ? `가치: ${s.values.join(' · ')}` : '',
  s.doNot.length ? `하지 않는 것: ${s.doNot.join(' · ')}` : '', s.voice ? `말투: ${s.voice}` : '', s.serves.length ? `섬기는 이: ${s.serves.join(' · ')}` : ''].filter(Boolean).join('\n');

export function buildPrompt(card: AgentCard, body: AgentBody, msg: VoiceMessage, obs: Observation | null, state: AgentState, level: AgentLevel, rc: Recall, thread: readonly { from: string; text: string; reply: string }[], journal = '', extra: { soul?: AgentSoul | null; retro?: string; situation?: string; digest?: string; primer?: string; profile?: import('../kit/agent-rights/profile.js').EffectiveRights | null } = {}): { system: string; user: string } {
  const soul = [`# ${card.name} (${card.id} · 주소 ${card.address} · @loop:${card.id})`, card.role && `역할: ${card.role}`, card.temperament && `기질: ${card.temperament}`,
    card.values.length ? `가치:\n${card.values.map((v, i) => `${i + 1}. ${v}`).join('\n')}` : '', card.soulText, extra.soul ? soulBlockText(extra.soul) : ''].filter(Boolean).join('\n');
  const system = [soul,
    '## 목표 카드', `대상: ${card.subject || '-'}\n목표: ${card.goal || '-'}\nKPI: ${card.kpi.name} ${card.kpi.dir === 'at_most' ? '≤' : '≥'} ${card.kpi.target}${card.kpi.unit ? ` ${card.kpi.unit}` : ''}\n완료 조건: ${card.doneWhen.join(' · ') || '-'}\nL0 감독: ${card.supervisor}${card.focus ? `\n지금 초점(정책): ${card.focus}` : ''}`,
    '## 권한', voiceRights(card, body, extra.profile ?? null),
    // SITUATION-AWARE: the fixed head (shared knowhow ⊕ board row definitions) — byte-identical across turns (cached)
    extra.primer ?? '',
    '## 답 형식', `오직 JSON 한 덩어리: {"reply":"<한국어 · ${card.name}로서 · 증거 id(대상·case·msg) 포함 · 6줄 이하>","actions":[<위 명령 0개 이상>]}. «왜 KPI 가 떨어졌나·지금 뭘 하나·뭐가 막나» 에는 아래 사실·사건으로 답한다. «오늘 뭘 했나·뭘 고쳤나» 에는 아래 «교정 일지»의 숫자(행동·실패·거절)와 항목을 그대로 쓴다 — 일지에 없는 교정을 지어내지 않는다. «회고·뭘 배웠나» 에는 아래 «최근 회고»를 그대로 인용한다. 모르면 모른다고 한다.`,
  ].filter(Boolean).join('\n\n');
  const user = [
    `## 지금 (${state.lastTickAt ?? '-'} 마지막 틱 · 수준 ${level})`,
    obs ? `${kpiLine(card.kpi, obs.kpi)}\n대상 ${obs.subjects.length}: ${obs.subjects.slice(0, 10).map(s => `${s.id}(${s.kind}${s.ageMin !== undefined ? ` ${Math.round(s.ageMin)}분` : ''} · ${s.summary.slice(0, 80)})`).join(' · ') || '없음'}${obs.facts.length ? `\n사실: ${obs.facts.slice(0, 8).join(' · ')}` : ''}` : `KPI 마지막 ${state.lastKpi ?? '?'} (관측 실패)`,
    `KPI 이력(최근): ${state.kpiHistory.slice(-8).map(h => `${h.at.slice(11, 16)}=${h.v ?? '?'}`).join(' ') || '-'}${state.breachSince ? ` · 위반 시작 ${state.breachSince.slice(5, 16)}` : ''}`,
    journal ? `## 교정 일지 (eln loop agent journal ${card.id})\n${journal}` : '',
    extra.retro ? `## 최근 회고 (eln loop agent ${card.id} retro)\n${extra.retro}` : '',
    rc.text,
    thread.length ? `## 이 대화의 앞 turn\n${thread.map(t => `${t.from}: ${t.text.slice(0, 300)}\n→ ${t.reply.slice(0, 300)}`).join('\n')}` : '',
    `## 받은 말 (${msg.channel} #${msg.id} · 보낸 이 ${msg.from})\n${msg.body.slice(0, 2_000)}`,
    // MAIL-CAPS-IMPORTANCE: the low-priority info batched since the last immediate turn (every body)
    extra.digest ?? '',
    // LIAISON-MAP (C) ⊕ SITUATION-AWARE: the shared situation — the prompt's LAST part (it changes; the head stays cached)
    extra.situation ? (extra.situation.startsWith('## ') ? extra.situation : `## 연방 상황 (모두가 같은 숫자 · eln fed snapshot ⊕ pulse)\n${extra.situation}`) : '',
  ].filter(Boolean).join('\n\n');
  return { system, user };
}

export function parseVoice(text: string): { reply: string; actions: VoiceCmd[]; invalidReply?: true; unreadableWrites?: number } {
  const m = /\{[\s\S]*\}/u.exec(text);
  if (m) {
    try {
      const j = JSON.parse(m[0]) as { reply?: unknown; actions?: unknown };
      const isAction = (a: unknown): a is VoiceCmd => !!a && typeof a === 'object' && typeof (a as { cmd?: unknown }).cmd === 'string';
      const actions = Array.isArray(j.actions) ? j.actions.filter(isAction) : [];
      if (isAction(j.actions) && j.actions.cmd === 'write') return { reply: '', actions: [j.actions], invalidReply: true };
      if (typeof j.reply === 'string') return { reply: j.reply.trim(), actions };
      const writes = actions.filter((action) => action.cmd === 'write');
      if (writes.length) return { reply: '', actions: writes, invalidReply: true };
    } catch { /* fall through */ }
  }
  // Recognize write tokens in a broken action array without interpreting or executing it.
  // Consume other JSON strings as a unit so quoted examples cannot count as actions.
  let depth = 0;
  let actionDepth = 0;
  let unreadableWrites = 0;
  const tokens = /("(?:[^"\\]|\\[\s\S])*")\s*:\s*("(?:[^"\\]|\\[\s\S])*"|[\[{])|"(?:[^"\\]|\\[\s\S])*"|[{}\[\]]/gu;
  for (const [token, key, value] of text.matchAll(tokens)) {
    if (!depth) {
      try {
        if ((value === '[' || value === '{') && key && JSON.parse(key) === 'actions') {
          depth = 1;
          actionDepth = value === '[' ? 2 : 1;
        }
      } catch { /* damaged property */ }
    } else if (value === '[' || value === '{' || token === '[' || token === '{') {
      depth++;
    } else if (token === ']' || token === '}') {
      depth--;
    } else if (depth === actionDepth && key && value) {
      try {
        if (JSON.parse(key) === 'cmd' && JSON.parse(value) === 'write') unreadableWrites++;
      } catch { /* damaged property */ }
    }
  }
  if (unreadableWrites) return { reply: '', actions: [], unreadableWrites };
  return { reply: text.trim(), actions: [] };
}

/** Channel action token (#40331 contract /^[A-Za-z0-9._:=-]{1,120}$/). */
export const actionToken = (verb: string, arg = ''): string => `${verb}${arg ? `:${arg}` : ''}`.replace(/[^A-Za-z0-9._:=-]/gu, '_').slice(0, 120);

export interface VoiceDeps { readonly card: AgentCard; readonly body: AgentBody; readonly ports: AgentPorts; readonly now?: Date; readonly policies?: Readonly<Record<string, number>>; /** agent.yaml soul block (LOOP-AGENT-V3-SMART-2) */ readonly soul?: AgentSoul | null;
  /** LIAISON-MAP (C): the shared situation lines (default: <snapshots>/situation.json via kit/liaison) — a seam for sims. */
  readonly situation?: string;
  /** SITUATION-AWARE: the fixed head (shared knowhow ⊕ board definitions) — a seam for sims. */
  readonly primer?: string;
  /** LOOP-VOICE-SUPER-TURNS: optional uses.yaml loop-voice super_turns_factor override (seam for sims). */
  readonly superTurnsPolicy?: SuperTurnsPolicy }

/** LIAISON-MAP (B): the incident key `msg` asks / answers about when `address` owns or subscribes to its kind (null = none · map unreadable). */
export function subscribedIncidentAnswer(address: string, msg: Pick<VoiceMessage, 'body' | 'thread'>): string | null {
  try {
    const k = require('../kit/liaison/index.js') as typeof import('../kit/liaison/index.js');
    const map = k.loadLiaisonMap();
    return map ? k.subscribedIncidentIn(map, address, `${msg.body}\n${msg.thread ?? ''}`) : null;
  } catch { return null; }
}
/** LIAISON-MAP (C) ⊕ SITUATION-AWARE: the stable situation tail for this agent (board ⊕ weakest → owner ⊕ «너의 영역») · '' = unread. */
function liveSituation(address: string): string {
  try {
    const a = require('../kit/liaison/agent-situation.js') as typeof import('../kit/liaison/agent-situation.js');
    return a.situationSection(a.liveAgentSituationTail(address));
  } catch { return ''; }
}
/** SITUATION-AWARE: the fixed head (shared knowhow ⊕ board definitions) · '' = unread. */
function livePrimer(): string {
  try { return (require('../kit/liaison/agent-situation.js') as typeof import('../kit/liaison/agent-situation.js')).situationPrimer(); } catch { return ''; }
}

/** Deterministic reply when the voice cannot think (no LLM · over budget · L1 · LLM error): the facts, and where to go. */
export function foldedReply(card: AgentCard, obs: Observation | null, state: AgentState, why: string, journal = '', knowhow: readonly string[] = [], retroText = ''): string {
  // SUPERVISOR-CORRECTION-JOURNAL: without an LLM the voice still answers «what did you do» — from its own journal.
  return [`[${card.name} · 목소리 접힘: ${why}]${card.role ? ` ${card.role.slice(0, 80)}` : ''}`, journal, obs ? kpiLine(card.kpi, obs.kpi) : `KPI 마지막 ${state.lastKpi ?? '?'}`,
    obs ? `대상 ${obs.subjects.length}: ${obs.subjects.slice(0, 5).map(s => s.id).join(', ') || '없음'}` : '', state.breachSince ? `위반 시작 ${state.breachSince.slice(5, 16)}` : '',
    knowhow.length ? `노하우: ${knowhow.slice(0, 2).map(k => k.replace(/^##\s+/u, '').slice(0, 80)).join(' · ')}` : '',
    retroText ? `최근 ${retroText.slice(0, 400)}` : '',
    `판단·결정이 필요하면 L0 ${card.supervisor} 에 직접.`].filter(Boolean).join('\n');
}

/** The voice budget window (voice.per_hour_max counts turns inside it). */
const VOICE_WINDOW_MS = 3_600_000; // not-policy: the unit of voice.per_hour_max (one hour)
/** VOICE-BUDGET-NOT-ACTIONS: is `from` a seat this agent acted on inside the voice window? Acted targets name the seat as the
 *  whole target (wake HAND-03) or its `@` part (assign CELL@HAND-03) — the same shape every body's actions use. */
export function isActionAnswer(state: AgentState, from: string, now: Date): boolean {
  const seat = from.trim().toUpperCase();
  if (!seat) return false;
  return Object.entries(state.acted).some(([key, at]) => {
    if (key.startsWith('planned:') || now.getTime() - Date.parse(at) >= VOICE_WINDOW_MS) return false;
    const t = key.slice(key.indexOf(':') + 1).toUpperCase();
    return t === seat || t.endsWith(`@${seat}`);
  });
}
/** A folded action answer is a result-contract failure (the hand asked and nobody could act), never a silent fold — one
 *  incident per agent · merged while unresolved (kit/incident), owned by the agent, its L0 the coordinator. */
function foldedActionIncident(deps: VoiceDeps, msg: VoiceMessage, why: string, now: Date): void {
  const io = deps.ports.incidents; if (!io) return;
  try {
    raiseIncident(io, { key: `voice-action-folded:${deps.card.id}`, owner: deps.card.address, coordinator: deps.card.supervisor, by: deps.card.address,
      detail: `${deps.card.name}: ${msg.from} 의 행동 답(${msg.channel}#${msg.id})을 처리하지 못하고 접음 — ${why}`, refs: [`${msg.channel}:${msg.id}`] }, now);
  } catch { /* fail-soft: the folded reply still goes out */ }
}

/** DSP-VOICE-REFUSAL-LOOP: every model asked refused the agent's role — ONE incident per agent (merged while unresolved), owned by TC
 *  (the prompt / the route is a tech fault), the agent's L0 coordinating. No incident port → nothing (the withheld turn is still in
 *  cases.jsonl as kind voice-refused). */
function voiceRefusedIncident(deps: VoiceDeps, msg: VoiceMessage, models: readonly string[], now: Date): void {
  const io = deps.ports.incidents; if (!io) return;
  try {
    raiseIncident(io, { key: `voice-refused:${deps.card.id}`, owner: 'TC', coordinator: deps.card.supervisor, by: deps.card.address,
      detail: `${deps.card.name}: 목소리가 자기 역할 지시를 «주입»으로 거절 (${models.join(' → ')}) — ${msg.from} ${msg.channel}#${msg.id} 답 보류 · 프롬프트·모델 사슬 점검`, refs: [`${msg.channel}:${msg.id}`] }, now);
  } catch { /* fail-soft: the case row is the fact */ }
}

/** MAIL-CAPS-IMPORTANCE: one voice message's lane from the shared rule (kit/mail-importance) — records the dedupe key, and a batched
 *  body in `state.voiceDigest`. A ✋ (channel hand) and a non-mail channel (els · terminal) are immediate. */
export function voiceLane(state: AgentState, msg: VoiceMessage, answer: boolean, now: Date): ImportanceVerdict & { readonly record?: () => void } {
  const policy = loadMailImportance();
  const nowMs = now.getTime();
  const hand = msg.channel === 'hand';
  const incident = (msg.refs ?? []).some(r => r.startsWith('incident:'));
  const batch = importanceBatches({ kind: msg.kind ?? null, priority: msg.priority ?? null, answer, hand, incident }, policy);
  // dedupe / batch only the mail lane — a ✋ (the ladder owns its identity) · a person on els / the terminal is always heard
  if (hand || msg.channel !== 'mail') return { verdict: 'immediate' };
  const n = noteVoiceSeen(state.voiceSeen, msg.from, msg.rawBody ?? msg.body, msg.refs, nowMs, policy);
  state.voiceSeen = n.seen;
  if (n.duplicate) return { verdict: 'duplicate', firstAt: n.duplicate.firstAt };
  // recorded only once handled (an LLM answer · a kept digest body) — a folded turn is never «already answered»
  const record = (): void => { state.voiceSeen = [...(state.voiceSeen ?? []), n.entry]; };
  if (batch) {
    record();
    state.voiceDigest = [...(state.voiceDigest ?? []), { at: now.toISOString(), from: msg.from, ref: `${msg.channel}:${msg.id}`, body: (msg.rawBody ?? msg.body).slice(0, 2_000) }];
    return { verdict: 'batched' };
  }
  return { verdict: 'immediate', record };
}
/** The batched bodies as one prompt block (every body, in order). Pure. */
export function voiceDigestBlock(digest: readonly VoiceDigestEntry[]): string {
  return [`## 묶음 — 다음 턴으로 미룬 저우선 info ${digest.length}통 (본문 그대로)`,
    ...digest.map((d, i) => `— ${i + 1}/${digest.length} · ${d.at.slice(11, 16)}Z · ${d.from} · ${d.ref}\n${d.body.slice(0, 600)}`)].join('\n');
}

export async function voiceAgent(deps: VoiceDeps, msg: VoiceMessage): Promise<VoiceResult> {
  return withPolicies(deps.policies ?? deps.card.policies, () => voiceAgentTurn(deps, msg));
}
async function voiceAgentTurn(deps: VoiceDeps, msg: VoiceMessage): Promise<VoiceResult> {
  const { body, ports } = deps; const mem = ports.memory; const now = deps.now ?? new Date();
  const card = nowCard(deps.card, mem, deps.superTurnsPolicy); const at = now.toISOString();
  const lvl = levelOf(card, mem);
  const threadKey = msg.thread ?? msg.channel;
  const finish = (r: Omit<VoiceResult, 'msg'>): VoiceResult => {
    const refs = [`${msg.channel}:${msg.id}`, ...r.refs];
    const reply = `${r.reply}\n— 근거: ${refs.join(' ')} · ${card.name}(${card.address} · L0 ${card.supervisor})`;
    mem.appendCase({ at, kind: 'voice', subject: `${msg.channel}#${msg.id}`, why: reply.slice(0, 400), refs, decidedBy: card.address, supervisedBy: card.supervisor,
      extra: { from: msg.from, folded: r.folded, model: r.model, escalated: r.escalated, actions: r.actions, voicePerHourMax: card.voice.perHourMax, ...(r.withheld ? { withheld: true } : {}) } });
    mem.appendThread(threadKey, { at, from: msg.from, text: msg.body.slice(0, 1_000), reply: r.reply.slice(0, 1_000), ...(r.withheld ? { refused: true } : {}), ...(r.folded ? { folded: true } : {}) });
    return { msg, ...r, refs, reply };
  };
  if (lvl.level === 'off' || lvl.level === 'shadow')
    return finish({ folded: true, reply: `[${card.name} · ${lvl.level} (by ${lvl.by} ${lvl.at})] 지금은 판단도 행동도 하지 않는다 — L0 ${card.supervisor} 에 직접.`, refs: [], actions: [], model: null, escalated: false });
  const state = mem.readState();
  // LOOP-TAB-PARITY ⑥: the seats' shared memory (_common · crown cards) the message names — the loop reads what tabs remember
  const rc = recall(mem, msg.body, now, { common: seatCommonRecall(msg.body) });
  const ctx: BodyCtx = { now, card, state, recall: rc, level: lvl.level };
  let obs: Observation | null = null;
  try { obs = await body.observe(ctx); } catch { obs = null; }
  let journal = '';
  try { backfillTodayFromCases(mem.root, card.id, now); journal = journalBrief(mem.root, card.id, now).text; } catch { journal = ''; }
  let retroText = '';
  try { const last = readRetros(mem.root, 1)[0]; retroText = last ? retroLine(last) : ''; } catch { retroText = ''; }
  const llm = ports.llm ?? null;
  // VOICE-BUDGET-NOT-ACTIONS (대표 11-30 09:4x) ⊕ LIAISON-MAP (B): an action answer / a subscribed incident is the action conversation.
  const answer = isActionAnswer(state, msg.from, now) || subscribedIncidentAnswer(card.address, msg) !== null;
  // MAIL-CAPS-IMPORTANCE (대표 12-01 07:0x · graphs/policies/mail-importance.yaml): importance, not a count («목소리 접힘: 예산 초과(6/h)»
  // folded DSP · guardian · judge-butler answers and the ✋ climbs). immediate = P0·P1 · request/decision/alert/question/consult · ✋ ·
  // incident · answer → an LLM turn however many came this hour · duplicate (same dedupe key in the window) → refused with the
  // original's time · batched = info/status at normal priority → kept (body) for the next immediate turn. Nothing dropped.
  const lane = voiceLane(state, msg, answer, now);
  const voiceOff = card.voice.perHourMax <= 0; // per_hour_max 0 = this agent has no LLM voice (agent.yaml) — not a count
  if (lane.verdict === 'duplicate' && lvl.level === 'live') {
    mem.writeState(state);
    return finish({ folded: true, reply: `[${card.name} · 중복] 같은 내용을 ${new Date(lane.firstAt).toISOString().slice(11, 16)}Z 에 이미 받았다 — 그 답·처리가 유효하다. 새 사실이면 내용을 바꿔 다시.`, refs: [], actions: [actionToken('duplicate', String(msg.id))], model: null, escalated: false });
  }
  if (lane.verdict === 'batched' && lvl.level === 'live' && llm && !voiceOff) {
    mem.writeState(state);
    const pendingCount = (state.voiceDigestOverflow?.count ?? 0) + (state.voiceDigest?.length ?? 0);
    return finish({ folded: false, reply: `[${card.name} · 묶음] 받았다 — 저우선 ${String(msg.kind ?? 'info')} 라 다음 목소리 턴에 본문 그대로 함께 읽는다(대기 ${pendingCount || 1}통). 급하면 P1 또는 question/request 로.`, refs: [], actions: [actionToken('batched', String(msg.id))], model: null, escalated: false });
  }
  if (llm && lvl.level === 'live' && !voiceOff) {
    // metric only (voice turns per hour) — never a gate
    state.voiceTurns = state.voiceTurns.filter(t => now.getTime() - t < VOICE_WINDOW_MS);
    state.voiceTurns.push(now.getTime());
  }
  const why = lvl.level !== 'live' ? `수준 ${lvl.level}` : !llm ? 'LLM 없음' : voiceOff ? '목소리 없음(voice.per_hour_max 0)' : null;
  if (why) {
    mem.writeState(state);
    if (answer) foldedActionIncident(deps, msg, why, now);
    return finish({ folded: true, ...(answer && msg.channel === 'mail' ? { retryable: true } : {}), reply: foldedReply(card, obs, state, why, journal, rc.knowhow, retroText), refs: [], actions: [], model: null, escalated: false });
  }
  // the batched info bodies (durable overflow ledger + inline state.json, in arrival order) ride this immediate turn — cleared only after the LLM answered
  const digest = readPendingVoiceDigest(mem, state);
  const profile = ports.profile ? profileOf(card) : null;
  const prompt = buildPrompt(card, body, msg, obs, state, lvl.level, rc, mem.thread(threadKey, 6), journal, { profile, soul: deps.soul ?? null, retro: retroText, situation: deps.situation ?? liveSituation(card.address), primer: deps.primer ?? livePrimer(), ...(digest.length ? { digest: voiceDigestBlock(digest) } : {}) });
  let out: { text: string; model: string };
  try {
    try { out = await llm!.complete(prompt.system, prompt.user); if (!out.text.trim()) throw new Error('empty answer'); }
    catch (e) {
      // Action replies must not be lost to a transient brain failure. Retry only before any actions execute.
      // Action answers cannot be lost to one transient brain failure. Retry the same turn once;
      // the brain's own routing/cooldown selects an available provider.
      if (!answer) throw e;
      out = await llm!.complete(prompt.system, prompt.user);
      if (!out.text.trim()) throw new Error('empty answer');
    }
  }
  catch (e) {
    mem.writeState(state);
    const why2 = `LLM 오류 ${(e instanceof Error ? e.message : String(e)).slice(0, 60)}`;
    if (answer) foldedActionIncident(deps, msg, why2, now);
    return finish({ folded: true, ...(answer && msg.channel === 'mail' ? { retryable: true } : {}), reply: foldedReply(card, obs, state, why2, journal, rc.knowhow, retroText), refs: [], actions: [], model: null, escalated: false });
  }
  // DSP-VOICE-REFUSAL-LOOP (0.4.5 P0): a reply that refuses the agent's own role is not an answer — never mailed. One retry on the
  // next model of the chain (the refusing model excluded) · refused again (or no other model) → incident voice-refused:<agent>
  // (owner TC · the L0 coordinates) and the turn is withheld (thread-marked refused → never replayed as precedent).
  if (classifyVoiceReply(out.text) === 'refusal') {
    const refusedBy: string[] = [out.model];
    mem.appendCase({ at, kind: 'voice-refused', subject: `${msg.channel}#${msg.id}`, why: `${out.model} 역할 지시 거절 → 다음 모델로 1회 재시도`, refs: [`${msg.channel}:${msg.id}`], decidedBy: card.address, supervisedBy: card.supervisor, extra: { from: msg.from, model: out.model, retry: false, head: openingSentence(out.text) } });
    let retry: { text: string; model: string } | null = null;
    try { retry = await llm!.complete(prompt.system, prompt.user, { exclude: refusedBy }); if (!retry.text.trim()) retry = null; } catch { retry = null; }
    if (retry && classifyVoiceReply(retry.text) !== 'refusal') out = retry;
    else {
      if (retry) {
        refusedBy.push(retry.model);
        mem.appendCase({ at, kind: 'voice-refused', subject: `${msg.channel}#${msg.id}`, why: `${retry.model} 도 역할 지시 거절 → 답 보류 · 사건 voice-refused:${card.id}`, refs: [`${msg.channel}:${msg.id}`], decidedBy: card.address, supervisedBy: card.supervisor, extra: { from: msg.from, model: retry.model, retry: true, head: openingSentence(retry.text) } });
      }
      mem.writeState(state);
      voiceRefusedIncident(deps, msg, refusedBy, now);
      return finish({ folded: true, withheld: true, reply: `[${card.name} · 목소리 거절 보류] ${refusedBy.join(' → ')} 가 역할 지시를 거절 — 답을 보내지 않고 사건 voice-refused:${card.id}(TC) 로 올림`, refs: [`incident:voice-refused:${card.id}`], actions: [actionToken('voice-refused', refusedBy.join('>'))], model: null, escalated: true });
    }
  }
  const parsed = parseVoice(out.text);
  if (digest.length) { state.voiceDigest = []; delete state.voiceDigestOverflow; }
  if (lane.verdict === 'immediate') lane.record?.();
  const lines: string[] = []; const refs: string[] = []; const tokens: string[] = []; let escalated = false;
  const from = msg.from.trim().toUpperCase(); const mayPolicy = policySeats(card).has(from);
  // DECISION-TIERS-COORDINATOR-OWN (대표 12-02): the voice may name the decision's owner («to» = an owner of decision-routing.yaml ·
  // 기술 막힘 → TC · 배정 → DSP …) — the card goes there, not to the L0 · unknown / absent / itself → the L0 as before.
  const escalate = (why2: string, toAsked?: unknown): void => {
    const to = escalationOwner(loadDecisionRouting(), toAsked, card.address) ?? card.supervisor;
    const label = to === card.supervisor ? `L0 ${to}` : to;
    const id = ports.post(`voice-esc:${card.id}:${msg.channel}:${msg.id}`, to, `[${card.name} → ${label}] ${msg.from} ${msg.channel}#${msg.id}: ${why2.slice(0, 300)}`, 'request');
    lines.push(`→ ${label}${id !== null ? ` ${cardLabel(id)}` : ' (이미 올림)'}`); if (id !== null) refs.push(postedMsgRef(id)); tokens.push(actionToken('escalate', to)); escalated = true;
  };
  // A proposed write is incomplete until the rights runner confirms it.
  // This includes writes that fall beyond the per-reply action limit.
  const pendingWrites = new Map<number, Extract<VoiceCmd, { cmd: 'write' }>>();
  for (const [index, action] of parsed.actions.entries()) {
    if (action.cmd === 'write') pendingWrites.set(index, action);
  }
  const executableActions = parsed.invalidReply ? [] : parsed.actions.slice(0, 6);
  for (const [index, a] of executableActions.entries()) {
    switch (a.cmd) {
      case 'act': {
        if (!obs) { lines.push(`${a.action}: 관측 실패라 행동하지 않는다`); tokens.push(actionToken('act-refused', a.action)); break; }
        const r = await runAction(card, body, ports, ctx, obs, { action: String(a.action ?? ''), target: String(a.target ?? ''), why: `voice ${msg.from} #${msg.id}${a.why ? ` · ${a.why}` : ''}` }, `${card.address}<-${from}`);
        if (r.journal) { try { appendJournal(mem.root, [r.journal]); } catch { /* fail-soft */ } }
        lines.push(r.line); if (r.ref) refs.push(r.ref); tokens.push(actionToken(r.status === 'acted' ? 'act' : `act-${r.status}`, `${a.action}:${a.target}`)); break;
      }
      case 'escalate': escalate(String(a.why ?? '판단 요청'), a.to); break;
      case 'set-level': {
        const to = String(a.to ?? '');
        if (!mayPolicy) { lines.push(`수준 변경 거절 — ${from} 는 L0·HQ 가 아니다`); tokens.push(actionToken('set-level-refused', to)); break; }
        if (!(AGENT_LEVELS as readonly string[]).includes(to)) { lines.push(`없는 수준 ${to}`); break; }
        mem.setLevel(to as AgentLevel, from, a.why ?? `voice ${msg.channel}#${msg.id}`, now); lines.push(`수준 → ${to} (${from})`); tokens.push(actionToken('set-level', to)); break;
      }
      case 'set-policy': {
        if (!mayPolicy) { lines.push(`정책 변경 거절 — ${from} 는 L0·HQ 가 아니다`); tokens.push(actionToken('set-policy-refused', String(a.key))); break; }
        const r = applyPolicyChange(deps.card, mem.policy(), String(a.key ?? ''), a.value);
        if (!r.ok) { lines.push(`정책 거절 — ${r.why}`); tokens.push(actionToken('set-policy-refused', String(a.key))); break; }
        mem.writePolicy(r.policy);
        mem.appendCase({ at, kind: 'policy', subject: String(a.key), why: `${JSON.stringify(a.value)} · ${a.why ?? ''} · voice ${msg.channel}#${msg.id}`, decidedBy: from, supervisedBy: card.supervisor });
        lines.push(`정책 ${a.key} = ${JSON.stringify(a.value)} (${from})`); tokens.push(actionToken('set-policy', String(a.key))); break;
      }
      case 'lesson': {
        if (!mayPolicy) { lines.push(`교훈 기록 거절 — ${from} 는 L0·HQ 가 아니다`); break; }
        const l = addLesson(mem, String(a.text ?? ''), `voice:${msg.channel}`, from, now);
        mem.appendCase({ at, kind: 'lesson', subject: l.id, why: l.text, decidedBy: from, supervisedBy: card.supervisor });
        lines.push(`교훈 ${l.id} 기록`); tokens.push(actionToken('lesson', l.id)); break;
      }
      case 'lesson-decide': {
        if (!mayPolicy) { lines.push(`교훈 결정 거절 — ${from} 는 L0·HQ 가 아니다`); break; }
        const l = decideLesson(mem, String(a.id ?? ''), a.approve === true, from, now);
        if (!l) { lines.push(`${a.id}: 후보 교훈 아님`); break; }
        mem.appendCase({ at, kind: 'lesson', subject: l.id, why: `${l.status} by ${from}`, decidedBy: from, supervisedBy: card.supervisor });
        lines.push(`교훈 ${l.id} → ${l.status}`); tokens.push(actionToken(a.approve ? 'lesson-approve' : 'lesson-reject', l.id)); break;
      }
      default: {
        // COORDINATOR-RIGHTS-PROFILE: a command the agent's rights profile allows runs (argv · backup · ledger); a deny-list row → one L0 card
        if (profile && ports.profile) {
          const { runProfileCommand } = require('../kit/agent-rights/profile.js') as typeof import('../kit/agent-rights/profile.js');
          const cmd = String((a as { cmd?: unknown }).cmd);
          const profilePorts = ports.profile;
          const tablePorts = profile.tables.length
            ? {
                record(kind: string, subject: string, why: string) {
                  mem.appendCase({ at, kind, subject, why: `${why} · voice ${msg.channel}#${msg.id}`, decidedBy: `${card.address}<-${from}`, supervisedBy: card.supervisor });
                  return `case:${card.id}:${at}`;
                },
                receipt() { return false; },
                mail(to: string, body: string, kind: string): number | null {
                  const posted = ports.post(`voice-right:${card.id}:${msg.channel}:${msg.id}:${to}:${cmd}`, to, body, kind === 'info' ? 'info' : 'request');
                  return typeof posted === 'number' ? posted : null;
                },
                eln(argv: readonly string[]) {
                  const full = ['eln', ...argv];
                  const t0 = Date.now();
                  let r: { rc: number | null; out: string };
                  try { r = profilePorts.exec(full, profile.profile.timeoutSec * 1000); }
                  catch (e) { r = { rc: null, out: e instanceof Error ? e.message : String(e) }; }
                  const rowAt = (profilePorts.now?.() ?? now).toISOString();
                  try {
                    profilePorts.ledger(
                      { at: rowAt, agent: card.address, by: from, profile: profile.profile.id, unit: `table:${cmd}`, argv: full, rc: r.rc, ms: Date.now() - t0, why: `${msg.channel}#${msg.id}`, backup: null, undo: null, out: (r.out ?? '').slice(-profile.profile.outputMax), ref: `rights:${card.address}:${rowAt}` },
                      profile.profile.ledger,
                    );
                  } catch { /* ledger write is fail-soft */ }
                  return { ok: r.rc === 0, out: r.out ?? '' };
                },
                guard(name: string, value: string): boolean {
                  if (!profilePorts.guard) return false;
                  const verdict = profilePorts.guard(name, value);
                  return typeof verdict === 'boolean' ? verdict : verdict.deny;
                },
              }
            : undefined;
          let d: Awaited<ReturnType<typeof runProfileCommand>> = null;
          try { d = await runProfileCommand(profile, a as unknown as Record<string, unknown>, profilePorts, { agent: card.address, by: from, why: `${msg.channel}#${msg.id}` }, tablePorts); } catch { d = null; }
          if (d) {
            if (d.status === 'done') pendingWrites.delete(index);
            lines.push(d.line); refs.push(...d.refs);
            if (d.status === 'denied') {
              // DENY-TO-DECIDER: ONE card to the deny category's decider (OP · CROWN rows) ⊕ the L0 as I when it is not the decider
              const { denyCards } = require('../kit/agent-rights/profile.js') as typeof import('../kit/agent-rights/profile.js');
              tokens.push(actionToken('denied', d.id));
              for (const c of denyCards(d, card.supervisor)) {
                const head = c.kind === 'request' ? `[${card.name} · 거부 목록 → 결정 ${c.to}]` : `[${card.name} · 참조(I) — 결정자에게 올림]`;
                const id = ports.post(`voice-deny:${card.id}:${msg.channel}:${msg.id}:${c.to}`, c.to, `${head} ${msg.from} ${msg.channel}#${msg.id}: 거부 목록 ${d.id} — ${d.why} · 요청 ${JSON.stringify(a).slice(0, 160)}`, c.kind);
                if (id !== null) { lines.push(`→ ${c.kind === 'request' ? '결정' : '참조'} ${c.to} ${cardLabel(id)}`); refs.push(postedMsgRef(id)); } // a repeat in the same mail = the same card
                if (c.kind === 'request') { tokens.push(actionToken('escalate', c.to)); escalated = true; }
              }
            }
            else {
              const argv0 = (a as { argv?: unknown }).argv;
              tokens.push(d.status === 'done' ? actionToken(cmd, cmd === 'run' && Array.isArray(argv0) ? String(argv0[0] ?? '') : '') : actionToken('refused', cmd));
              if (d.status === 'done' && d.notices?.length) {
                for (const n of d.notices) {
                  const id = ports.post(`voice-warn:${card.id}:${msg.channel}:${msg.id}:${n.to}`, n.to, `[${card.name} · ${n.title}] ${msg.from} ${msg.channel}#${msg.id}: ${n.detail}`, 'info');
                  if (id !== null) { lines.push(`→ 경고 ${n.to} ${cardLabel(id)}`); refs.push(postedMsgRef(id)); }
                  tokens.push(actionToken('warn', n.to));
                }
              }
            }
            break;
          }
        }
        // BRD-LOOP-AGENT: a command of the body's declared rights table runs through its ports (deny row = the body's L0 card)
        let bd: Awaited<ReturnType<NonNullable<AgentBody['rights']>['run']>> = null;
        try { bd = body.rights ? await body.rights.run(a as unknown as Record<string, unknown>, from) : null; } catch { bd = null; }
        if (bd) {
          const cmd = String((a as { cmd?: unknown }).cmd);
          if (bd.status === 'done') pendingWrites.delete(index);
          lines.push(bd.line); refs.push(...bd.refs);
          tokens.push(actionToken(bd.status === 'done' ? cmd : bd.status, cmd)); if (bd.status === 'denied') escalated = true;
          mem.appendCase({ at, kind: bd.status === 'done' ? 'act' : `act-${bd.status}`, subject: cmd, why: `${bd.line.slice(0, 300)} · voice ${msg.channel}#${msg.id}`, decidedBy: `${card.address}<-${from}`, supervisedBy: card.supervisor });
          break;
        }
        lines.push(`권한 밖 명령 ${String((a as { cmd?: unknown }).cmd).slice(0, 20)} 실행 안 함`); tokens.push(actionToken('refused', String((a as { cmd?: unknown }).cmd)));
        escalate(`권한 밖 명령 요청 ${JSON.stringify(a).slice(0, 120)}`);
      }
    }
  }
  let reply = parsed.reply || '(빈 답)';
  const unexecutedWrites = pendingWrites.size + (parsed.unreadableWrites ?? 0);
  if (unexecutedWrites) {
    const paths = [...pendingWrites.values()].slice(0, 6).map((action) =>
      typeof action.path === 'string' && action.path ? JSON.stringify(action.path.slice(0, 80)) : '(missing path)');
    reply = `Write actions not executed: ${unexecutedWrites}.${paths.length ? ` ${paths.join(', ')}` : ''}`;
    tokens.unshift(actionToken('unexecuted', `write:${unexecutedWrites}`));
  }
  mem.writeState(state);
  return finish({ folded: false, reply: [reply, ...(lines.length ? [`— 행동: ${lines.join(' · ')}`] : [])].join('\n'), refs, actions: tokens, model: out.model, escalated });
}
