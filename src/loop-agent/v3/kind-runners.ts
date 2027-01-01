import { tickHasTime as hasTickTime } from '../../kit/tick-clock/index.js';
// JUDGE-BUTLER-V3-LISTED — the shared v3 door `eln loop agent <id> tick` for an agent whose body is one node kind (agent.yaml
// body.entry_node). A kind binds an EXISTING body (node-kinds.ts names it · this table runs it); the bespoke CLI door stays an
// alias of the same runner (`eln loop butler tick` = `eln loop agent judge-butler tick`), so no caller changes behaviour.
//
// 세 얼굴: 관측 = the body's own tick report → <stateRoot>/loop-agents/<id>/last-tick.json (the trigger's goal file) ⊕ the
//   heartbeat / 판단 근거 = the body (unchanged) / 수복과 인계 = a kind without a runner refuses with its own door named · a
//   failed tick beats with err (watchers-check · the registry's goal deadline → exception card to the trigger owner).
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { debug } from '../../debug/log.js';
import { spawnElanous } from '../../instance/spawn-elanous.js';
import { readLoopThreads, type ThreadStat } from '../../kit/loop-threads/index.js';
import { cardsDir } from '../../judge-butler/cards.js';
import type { AgentKpi, AgentNode } from './agent-yaml.js';
import { effectiveKpi } from './listed.js';
import { kpiOk } from '../../kit/kpi/index.js';
import { ownTickKpiLine } from './tick-kpi.js';
import { refusalCarryLine, type RefusalCacheStats } from '../../kit/judge-refusal-cache/index.js';
import type { LandTickReport } from './land-graph-kind.js';
import { liveRiskReportRespond } from '../../kit/risk-phase/live.js';
import type { ChecklistHistory } from '../../release-loop/checklist.js';

/** `acted` (ELAN-BRAIN-RESULT-WIRING) = this node did its declared action this run (not only «ran») · absent = not reported (never counted as an act). */
/** `picked` (r1c) = this node's result for each brain pick it was handed (`action:target` → ok · line) — the ONLY source of a pick's
 *  outcome: a node's ordinary run (e.g. a routine dispatch) never counts as the brain's pick having worked. */
export interface KindRunResult { readonly summary: unknown; readonly text: string; readonly outcome?: string; readonly acted?: boolean; readonly picked?: Readonly<Record<string, { readonly ok: boolean; readonly line: string }>> }
/** `picks` = the resident brain's queued (action, target) picks the walk consumes this tick (taken once by the shared door ·
 *  absent = a direct door call · the runner may take its own). */
export type KindRunner = (o: { scalePorts?: import('./scale-dispatch.js').ScaleDispatchPorts; stateRoot: string; agentId?: string; nowMs?: number;
  /** ELAN-GAP-JUDGE-BUTLER: the body node being run (its target_selection) — absent = a direct door call */
  node?: Pick<AgentNode, 'node_id' | 'targetSelection'>; picks?: readonly { readonly action: string; readonly target: string; readonly why?: string; readonly at?: string }[] }) => Promise<KindRunResult>;

/** KPI-FLOW-NOT-STOCK-GREENS: `greens_per_hour` is ONE number on every surface — the count of yellow→green
 * transitions in the release-checklist history within the last hour (the flow `countGreenTransitions` reads),
 * not the stock of distinct still-green signed cells (a re-signed already-green cell counts 0). An unreadable
 * board is a quiet 0 — the KPI slot is numeric; unreadability rides the butler's own heartbeat/cases line, not this number. */
export function butlerGreensLastHour(version: string | null, nowMs: number, read: (version: string) => Readonly<unknown[]> = (v): Readonly<unknown[]> => {
  const { listChecklist } = require('../../release-loop/checklist.js') as typeof import('../../release-loop/checklist.js');
  try { return listChecklist(v).history; } catch { return []; }
}): number {
  if (version === null) return 0;
  const { countGreenTransitions } = require('../../loops/greens-flow.js') as typeof import('../../loops/greens-flow.js');
  let history: readonly unknown[];
  try { history = read(version); } catch { return 0; }
  return countGreenTransitions(history as readonly ChecklistHistory[], nowMs);
}

/** Distinct cells the butler signed within the last hour that are still green — kept as its own stock signal
 * (butler-cli status line), separate from the flow KPI above. */
export function greensInWindow(cases: ReadonlyArray<{ at: string; kind: string; subject: string }>, reversed: Readonly<Record<string, unknown>>, nowMs: number, windowMs: number): number {
  const { filterInWindow } = require('../../kit/kpi/index.js') as typeof import('../../kit/kpi/index.js');
  return new Set(filterInWindow(cases, c => c.at, nowMs, windowMs).filter(c => c.kind === 'sign' && !reversed[c.subject]).map(c => c.subject)).size;
}

/** LOOP-AGENT-V3-SMART live wiring for the butler: agent.yaml hooks · L0 by duty «veto» · outcome = the proposal mail acked/done ·
 *  router = the coordinator LLM (judgment node only for a toss-up) · knowhow = the butler's v2 pack. Absent / refused → null. */
async function butlerSmart(ctx: { store: import('../../msg/msg-store.js').MsgStore; stateRoot: string }, llm: import('../../judge-butler/voice.js').VoiceLlm | null): Promise<import('../../judge-butler/smart.js').ButlerSmartInput | null> {
  try {
    const { loadButlerSmart } = await import('../../judge-butler/smart.js');
    const { cfg } = loadButlerSmart();
    if (!cfg) return null;
    const { fileAgentMemory } = await import('../memory.js');
    const l0 = (await import('../../kit/judge-standards/index.js')).standardsL0(); // JUD-LOOP-STANDARDS: judge-standards.yaml ladder.l0 (OP)
    const shell = fileAgentMemory(ctx.stateRoot, 'judge-butler', l0);
    return {
      cfg, l0, router: llm,
      mailOutcome: row => {
        const id = Number(row.ref?.startsWith('msg:') ? row.ref.slice(4) : NaN);
        if (!Number.isFinite(id)) return null;
        const st = ctx.store.messageStatus(row.to, id);
        return st === 'acked' || st === 'done' ? true : null; // unread / delivered = the HOLD state decides
      },
      knowhow: { text: () => shell.knowhow().text, add: (item, by, at) => shell.addKnowhow(item, by, at) },
    };
  } catch { return null; }
}

/** JUDGE-BUTLER-PRESIGN-TIME (review #43868): the tick's outside world — the clock ⊕ agent.yaml ⊕ board / mail / LLM / heartbeat I/O.
 *  Live = liveJudgeButlerIo(); a scene swaps only these boundaries and runs the SAME runner (judgeButlerTickWith) end to end. */
export interface JudgeButlerTickIo {
  nowMs(): number;
  /** The tick process's start — the trigger's sub-thread cap counts from here. */
  processStartMs(): number;
  /** agent.yaml policies before the view is built (collect · wall · tail · sign share · brain turn). */
  early(): Record<string, number>;
  compiled(): NonNullable<ReturnType<typeof import('./agent-yaml.js')['lintAgentDir']>['compiled']> | null;
  lock(home: string, staleMs?: number): ReturnType<typeof import('../../kit/tick-lock/index.js')['acquireTickLock']>;
  liveContext(now: Date, opts: import('../../judge-butler/live.js').LiveContextOpts, parallel?: number): import('../../judge-butler/live.js').LiveContext | Promise<import('../../judge-butler/live.js').LiveContext>;
  cards(): Awaited<ReturnType<typeof import('../../judge-butler/cards.js')['loadCards']>>;
  voiceLlm(): import('../../judge-butler/voice.js').VoiceLlm | null;
  phaseBegin(base: Record<string, number>, stateRoot: string): ReturnType<typeof import('../../kit/op-phase/live.js')['phaseTickBegin']> | null;
  recovery(stateRoot: string): ReturnType<typeof import('../../kit/op-phase/live.js')['liveRecoveryHold']> | null;
  smart(ctx: import('../../judge-butler/live.js').LiveContext, llm: import('../../judge-butler/voice.js').VoiceLlm | null): Promise<import('../../judge-butler/smart.js').ButlerSmartInput | null>;
  inboxPass: typeof import('../own-inbox-pass.js')['liveOwnInboxPass'];
  beat(input: import('../../kit/heartbeat/index.js').BeatInput): void;
  liveWaitCells(ctx: import('../../judge-butler/live.js').LiveContext): Promise<number | null>;
  journalRollup(): Promise<unknown>;
  checklistHistory?(version: string): readonly unknown[];
  l0(): string;
}

export async function liveJudgeButlerIo(): Promise<JudgeButlerTickIo> {
  const live = await import('../../judge-butler/live.js');
  const { loadCards } = await import('../../judge-butler/cards.js');
  const { lintAgentDir } = await import('./agent-yaml.js');
  const { beatSafe } = await import('../../kit/heartbeat/index.js');
  const { acquireTickLock, TICK_LOCK_STALE_MS } = await import('../../kit/tick-lock/index.js');
  const opPhase = await import('../../kit/op-phase/live.js');
  const { liveOwnInboxPass } = await import('../own-inbox-pass.js');
  const { standardsL0 } = await import('../../kit/judge-standards/index.js'); // JUD-LOOP-STANDARDS: the ladder's L0, not a judge tab
  const compiled = () => { const d = cardsDir(); return lintAgentDir(d, { triggersDir: join(d, '..', '..', 'triggers') }).compiled ?? null; };
  const phaseOff = process.env.ELANOUS_PHASE_OFF === '1';
  return {
    nowMs: () => Date.now(),
    processStartMs: () => Date.now() - Math.round(process.uptime() * 1000), // JUDGE-TICK-COMPLETE: the wall clock the trigger's cap counts
    early: () => { try { return (compiled()?.policies ?? {}) as Record<string, number>; } catch { return {}; } },
    compiled: () => compiled(),
    lock: (home, staleMs) => acquireTickLock(home, new Date(), { staleMs: Math.max(staleMs ?? 0, TICK_LOCK_STALE_MS) }),
    liveContext: (now, opts, parallel) => live.liveContext(now, opts, parallel ?? 1),
    cards: () => loadCards(),
    voiceLlm: () => live.configuredVoiceLlm(),
    phaseBegin: (base, stateRoot) => phaseOff ? null : opPhase.phaseTickBegin('JUDGE-BUTLER', base, { stateRoot }),
    recovery: stateRoot => phaseOff ? null : opPhase.liveRecoveryHold(stateRoot),
    smart: (ctx, llm) => butlerSmart(ctx, llm),
    inboxPass: liveOwnInboxPass,
    beat: b => beatSafe(b),
    liveWaitCells: async ctx => {
      // PRINCIPLES-LINT KPI live_wait_cells (goal 0): open live-wait cells without a synthetic E4 proof or an exception row
      try {
        const { liveWaitCellCount } = await import('../../kit/principles-lint/live.js');
        return ctx.checklist ? liveWaitCellCount([...ctx.checklist.byId.values()]) : null;
      } catch { return null; /* observation */ }
    },
    journalRollup: async () => (await import('../live.js')).liveJournalRollup('judge-butler'), // SUPERVISOR-CORRECTION-JOURNAL
    l0: () => standardsL0(),
  };
}

/** judge-butler.tick — observe → judge vs done-when → act → verify → report, then voice turns for waiting mail (one tick at a time). */
const judgeButlerTick: KindRunner = async o => judgeButlerTickWith(await liveJudgeButlerIo())(o);

/** The tick runner over its I/O (live: liveJudgeButlerIo). Exported for the runner scene (src/loop-agent/v3/judge-butler-tick.sim.test.ts). */
/** JUDGE-SIGN-BUDGET-REFUSAL-CACHE E1: the butler's KPI line carries the carried-refusal count ⊕ the oldest carried age. */
const withRefusalCarry = (line: string | undefined, stats: RefusalCacheStats | undefined): string | undefined =>
  line === undefined ? line : `${line}${refusalCarryLine(stats)}`;

export function judgeButlerTickWith(io: JudgeButlerTickIo): KindRunner {
  return async ({ stateRoot, picks: walkPicks }) => {
  // JUDGE-TICK-NO-IDLE-GAP: a wake that waited for the lock starts its wall when it got it.
  const { tickWaitEndedMs } = await import('../../kit/tick-lock/locked-tick.js');
  const processStartMs = tickWaitEndedMs() ?? io.processStartMs();
  const { butlerHome, fileMemory, BUTLER_SEAT } = await import('../../judge-butler/memory.js');
  const { HOUR_MS } = await import('../../kit/kpi/index.js');
  const { withPolicies } = await import('../policy-context.js');
  // BUTLER-TICK-CADENCE: one tick at a time (trigger ⊕ manual/stopgap ticks used to race and refuse each other's signs).
  mkdirSync(butlerHome(stateRoot), { recursive: true });
  const early = io.early();
  const lock = io.lock(butlerHome(stateRoot), ((early.tick_wall_budget_sec ?? 0)
    + (early.tick_watchdog_grace_sec ?? 0) + (early.tick_finish_reserve_sec ?? 0)) * 1000);
  if (lock.held) return { acted: false, summary: { skipped: 'tick-running', pid: lock.pid, since: lock.at }, text: `judge-butler tick skipped — another tick is running (pid ${lock.pid} since ${lock.at})` };
  let stopWatchdog: (() => void) | undefined;
  try {
  // JUDGE-BUTLER-PRESIGN-TIME: per-phase wall clock (last-tick.json budget.phases) ⊕ the tick's wall numbers (src/kit/tick-clock)
  const { budget, createPhaseClock, timedPorts, collectHardBudgetSec, signDeadlineMs, tickRead, TickBudgetExpired, withTickBudget } = await import('../../kit/tick-clock/index.js');
  const { runPostSignSteps } = await import('../../kit/judge-round/post-sign.js');
  const clock = () => io.nowMs();
  const { lastFullRoundAt, trackTick, startTickWatchdog, writeTickRecord } = await import('../../kit/tick-clock/progress.js');
  const progress = early.tick_progress_interval_sec === undefined ? undefined
    : trackTick(butlerHome(stateRoot), processStartMs, early.tick_progress_interval_sec * 1000, clock);
  const deferred = new Set<string>();
  const collectEvidence: Record<string, unknown> = {};
  let collectSub: unknown;
  const checkpoint = (name: string, phases: Record<string, number>, sub?: unknown) =>
    progress?.mark(name, phases, sub, Object.keys(collectEvidence).length ? collectEvidence : undefined);
  const pc = createPhaseClock(clock, (name, phases) => {
    if (name.startsWith('port.')) {
      if (progress?.phase) checkpoint(progress.phase, phases, { port: name });
    } else checkpoint(name, phases);
  });
  /** Seconds of each part of collecting (collectEvidence.seconds): which one to shorten next is read here, not guessed. */
  let part: { name: string; at: number } | undefined;
  const collectPart = (name?: string) => {
    if (part?.name === name) return;
    if (part) {
      const seconds = (collectEvidence.seconds ??= {}) as Record<string, number>;
      seconds[part.name] = Math.round((seconds[part.name] ?? 0) * 10 + (clock() - part.at) / 100) / 10; // not-policy: one decimal
    }
    part = name ? { name, at: clock() } : undefined;
  };
  const mark = (name: string, sub?: unknown) => {
    collectPart(name.startsWith('collect.') ? name.slice('collect.'.length) : undefined);
    if (name === 'collect.prs') collectSub = sub;
    checkpoint(name, pc.phases(), sub);
  };
  const wallBudget = budget('tick_wall_budget_sec', early, { clock, startedMs: processStartMs });
  const finishReserveMs = (early.tick_finish_reserve_sec ?? 0) * 1000; // not-policy: unit conversion
  const reportReserveMs = (early.tick_report_reserve_sec ?? 0) * 1000; // not-policy: unit conversion
  const otherReserveMs = (early.tick_other_reserve_sec ?? 0) * 1000; // not-policy: unit conversion
  pc.add('boot', io.nowMs() - processStartMs);
  mark('boot');
  if (progress && Number.isFinite(wallBudget.remainingMs())) {
    stopWatchdog = startTickWatchdog({ file: progress.file, report: progress.report, prevKilled: progress.prevKilled, startedAt: processStartMs,
      deadlineMs: Date.now() + wallBudget.remainingMs()
        + ((early.tick_watchdog_grace_sec ?? 0) - (early.tick_watchdog_write_reserve_sec ?? 0)) * 1000 });
  }
  const canEnter = (name: string, remainingMs: number, minimumSec = 0) => {
    if (!progress || (remainingMs > 0 && remainingMs >= minimumSec * 1000)) return true;
    deferred.add(name);
    return false;
  };
  const diagnostics = () => (collectPart(), {
    ...(progress?.prevKilled ? { prevKilled: progress.prevKilled } : {}),
    ...(deferred.size ? { partial: true, deferred: [...deferred] } : {}),
    ...(Object.keys(collectEvidence).length ? { collectEvidence } : {}),
  });
  const wall = { processStartMs, wallSec: typeof early.tick_wall_budget_sec === 'number' ? early.tick_wall_budget_sec : null,
    tailSec: typeof early.tick_tail_reserve_sec === 'number' ? early.tick_tail_reserve_sec : 0,
    signMinSec: typeof early.tick_sign_min_sec === 'number' ? early.tick_sign_min_sec : 0 };
  // one voice turn ≈ brain_timeout_sec — also the room after collect before the body starts (setup · smart load)
  const turnSec = typeof early.brain_timeout_sec === 'number' && early.brain_timeout_sec > 0 ? early.brain_timeout_sec : 90;
  // CUT-ROUND-GOES-ON (12-28 21:28–22:18: two rounds in a row collected for 9 and 10 minutes, were cut while they planned, and asked for no scene run): the
  // rows a cut round collected are saved, so the next one collects only for a moment and goes on with its plan. A full collecting is due again after
  // collect_kept_min, however many rounds were cut.
  const kept = progress?.prevKilled?.collectedAt, keptAt = Date.parse(kept ?? '');
  const goesOn = !!kept && progress?.prevKilled?.phase.startsWith('collect') === false && io.nowMs() - keptAt < (early.collect_kept_min ?? 0) * 60_000; // not-policy: unit conversion
  const carryOnly = goesOn || progress?.prevKilled?.phase.startsWith('collect') === true;
  if (progress && early.collect_kept_min) collectEvidence.collectedAt = goesOn ? kept : new Date(io.nowMs()).toISOString();
  if (carryOnly) deferred.add('collect.fresh');
  const cutBudget = carryOnly ? (await import('../../kit/pr-facts/sign-cache.js')).loadPrFactsCachePolicy().cutCollectSec : 0;
  const collect = typeof early.collect_budget_sec === 'number' && typeof early.collect_hard_budget_sec === 'number' && typeof early.collect_carry_max_min === 'number'
    ? { budgetSec: carryOnly ? Math.min(cutBudget, early.collect_budget_sec) : early.collect_budget_sec, carryMaxMin: early.collect_carry_max_min,
      hardBudgetSec: collectHardBudgetSec(wall, io.nowMs(), { budgetSec: carryOnly ? Math.min(cutBudget, early.collect_budget_sec) : early.collect_budget_sec, hardBudgetSec: carryOnly ? Math.min(cutBudget, early.collect_hard_budget_sec) : early.collect_hard_budget_sec }, turnSec) } : undefined;
  const save = (summary: unknown, root = stateRoot, beforeCommit?: () => void) => {
    const home = butlerHome(root);
    mkdirSync(home, { recursive: true });
    writeTickRecord(join(home, 'last-tick.json'), summary, 'main', beforeCommit);
  };
  const finish = (summary: unknown, root = stateRoot) => {
    save(summary, root, () => {
      stopWatchdog?.();
      stopWatchdog = undefined;
    });
    progress?.clear();
  };
  const saveExpired = (phase: string) => {
    deferred.add(phase);
    const at = new Date(io.nowMs()).toISOString();
    const summary = { at, fullAt: lastFullRoundAt(join(butlerHome(stateRoot), 'last-tick.json'), processStartMs), ...diagnostics(), budget: { phases: pc.phases(), tickSec: Math.round((io.nowMs() - processStartMs) / 1000) } };
    finish(summary);
    io.beat({ name: 'judge-butler', saw: 0, everyMin: 10, last: at });
    return { summary, acted: false, text: `judge-butler partial · ${phase} deferred` };
  };
  const collectWork = wallBudget.slice(Infinity, finishReserveMs + reportReserveMs);
  if (!canEnter('collect', collectWork.remainingMs(), early.tick_collect_stage_min_sec)) return saveExpired('collect');
  let ctx: import('../../judge-butler/live.js').LiveContext;
  try {
    ctx = await pc.time('collect', () => withTickBudget(collectWork, () => io.liveContext(new Date(io.nowMs()), {
      collect, mark,
      ...(progress ? {
        admit: (name: string) => canEnter(name, collectWork.remainingMs(), early.tick_collect_stage_min_sec),
        observe: (name: string, row: unknown) => {
          collectEvidence[name] = row;
          checkpoint('collect.prs', pc.phases(), collectSub);
          if (name === 'collect' && (row as { deferred?: number }).deferred) deferred.add('collect.prs');
        },
      } : {}),
    }, early.pr_meta_parallel)));
  } catch (e) {
    if (e instanceof TickBudgetExpired) return saveExpired(progress?.phase ?? 'collect');
    io.beat({ name: 'judge-butler', saw: 0, everyMin: 10, err: e instanceof Error ? e.message : String(e) });
    throw e;
  }
  try {
    if (!canEnter('setup', collectWork.remainingMs(), early.tick_setup_min_sec)) return saveExpired('setup');
    mark('setup');
    const setupT0 = io.nowMs();
    const { wakeButler, voiceOnce } = await import('../../judge-butler/agent.js');
    const cards = io.cards();
    const voiceLlm = io.voiceLlm();
    const llm = voiceLlm && { complete: (system: string, user: string) =>
      pc.time('port.voice-llm', () => tickRead(Infinity, () => voiceLlm.complete(system, user))) };
    // SUPERVISORS-EXECUTE-NOT-PROPOSE: the tick runs under agent.yaml policies (its own-run caps read through pv())
    const compiled = io.compiled();
    const basePolicies = compiled?.policies ?? {};
    // OP-PHASE (구독 확장): the butler ticks with its phase knobs (desk_submit_per_tick · sign_every_min) and leaves one observed ⊕
    // capacity row · RECOVERY → the cause's cells / PRs are not signed this tick (view.recovery) · fail-open (base · no hold)
    const phase = io.phaseBegin(basePolicies as Record<string, number>, stateRoot);
    const { takePulseElanPicks } = await import('../../kit/elan-resident/pulse.js');
    const maxAgeMin = typeof basePolicies.elan_kpi_max_age_min === 'number' ? basePolicies.elan_kpi_max_age_min : 60;
    // ELAN-BRAIN-RESULT-WIRING: the shared door took the picks once for the whole walk — a direct door call takes its own
    const picked = walkPicks ?? takePulseElanPicks(stateRoot, 'judge-butler', io.nowMs(), maxAgeMin);
    const baseOrPhase = phase?.sub ? phase.policies : basePolicies;
    const policies = picked.some(p => p.action === 'yellow-green-sign') ? { ...baseOrPhase, sign_every_min: 0 } : baseOrPhase;
    // JUDGE-TICK-COMPLETE (12-07): the tick's wall clock starts with this process (collect included) — no new sign and no new voice
    // turn starts past the wall budget, so report · state · beat always run inside the trigger's sub-thread cap (1800 s)
    const work = wallBudget.slice(Infinity, finishReserveMs);
    const recovery = io.recovery(stateRoot);
    pc.add('setup', io.nowMs() - setupT0);
    const smartIn = !canEnter('smart-load', work.remainingMs() - reportReserveMs, early.tick_setup_min_sec) ? null : await pc.time('smart-load', () => withTickBudget(work, () => tickRead(turnSec * 1000, () => io.smart(ctx, llm))).catch(() => null));
    mark('setup');
    const l0 = io.l0();
    const { pendingOwnMail, readInboxCursor } = await import('../own-inbox.js');
    const { canonicalMessageAddress } = await import('../../msg/msg-address.js');
    const { readPrescriptionMailPolicy } = await import('../../kit/mail-door/prescription-mail.js');
    const requestPolicy = readPrescriptionMailPolicy();
    const inboxLimitMs = (early.tick_inbox_budget_sec ?? Infinity) * 1000;
    const earlyInboxStart = io.nowMs();
    const peekWork = progress ? work.slice(inboxLimitMs, reportReserveMs) : work;
    const butlerAddr = canonicalMessageAddress(BUTLER_SEAT);
    const firstMail = ctx.store && requestPolicy && canEnter('inbox.peek', peekWork.remainingMs(), early.tick_inbox_min_sec) && peekWork.hasTime()
      ? pc.time('inbox.peek', () => withTickBudget(peekWork, () => pendingOwnMail(ctx.store, butlerAddr, ctx.view.now.getTime(), 1, {
        addresses: [...new Set([butlerAddr, BUTLER_SEAT])],
        ...(progress ? { afterId: readInboxCursor(join(butlerHome(ctx.stateRoot), 'inbox-answer-after.cursor')) ?? 0 } : {}),
      })[0])) : undefined;
    const urgent = firstMail && requestPolicy?.requestDuty.senders.includes(firstMail.from.trim().toUpperCase()) && firstMail.deadlineAt && (firstMail.kind === 'request' || firstMail.intent === 'request');
    const roomBeforeBody = work.hasTime(turnSec * 1000);
    const inboxOpts = { foldMax: early.tick_inbox_fold_max, dbBusyMs: early.tick_inbox_db_busy_ms, phases: pc, answerAfterId: !!progress };
    const runVoice = (m: import('../runtime.js').VoiceMessage, frozenHands: number) =>
      withTickBudget(work.slice(turnSec * 1000), () => voiceOnce(
        { view: ctx.view, ports: ctx.ports, llm, cards, smart: smartIn },
        { id: m.id, from: m.from, body: m.body, at: m.at, channel: m.channel }, frozenHands));
    const earlyInbox = urgent && roomBeforeBody ? await pc.time('inbox', () => withTickBudget(work.slice(Math.min(turnSec * 1000, inboxLimitMs), reportReserveMs), () => withPolicies(policies, () => io.inboxPass('judge-butler', { stateRoot: ctx.stateRoot, now: ctx.view.now, max: 1, answerOnly: true, ...inboxOpts, fallback: { address: BUTLER_SEAT, l0 }, l0,
      acts: !['off', 'shadow'].includes(ctx.ports.memory.level().level),
      voice: m => runVoice(m, Object.keys(ctx.ports.memory.readState().frozenLast).length) })))) : null;
    // JUDGE-BUTLER-PRESIGN-TIME: the sign deadline is measured from the body start (≥ tick_sign_min_sec · never past the wall)
    const bodyStartMs = io.nowMs();
    const earlyInboxMs = bodyStartMs - earlyInboxStart;
    const workDeadlineMs = wall.wallSec === null ? null : bodyStartMs + Math.max(0, work.remainingMs() - reportReserveMs);
    const previousBody = progress?.prevKilled?.phase === 'body';
    const signEnd = signDeadlineMs(wall, bodyStartMs);
    const clippedSignEnd = previousBody && early.tick_recovery_sign_max_sec !== undefined
      ? Math.min(signEnd ?? Infinity, bodyStartMs + early.tick_recovery_sign_max_sec * 1000) : signEnd;
    const reportDeadlineMs = wall.wallSec === null ? null : bodyStartMs + work.remainingMs();
    const view = { ...ctx.view, recovery, workDeadlineMs, reportDeadlineMs, progress: (step: string, seconds: number, carried: boolean) =>
      checkpoint(`after-sign.${step}`, pc.phases(), { step, seconds, carried }),
      signDeadlineMs: clippedSignEnd === null || workDeadlineMs === null ? clippedSignEnd : Math.min(clippedSignEnd, workDeadlineMs - otherReserveMs),
      ...(previousBody && early.tick_recovery_sign_max_sec !== undefined ? { signRecovery: { windowMs: early.tick_recovery_sign_max_sec * 1000, latestMs: workDeadlineMs === null ? null : workDeadlineMs - otherReserveMs } } : {}) };
    const bodyPorts = timedPorts(ctx.ports, pc, ['sign', 'freshFacts', 'readCell', 'runEvidence', 'runSimScene', 'judgeCriterion', 'decomposeCriterion', 'expireHolds', 'post']);
    // LOOP-TAB-PARITY step 2: the butler's own mail goes through the SAME pass as every loop agent (own-inbox-pass.ts — bus read ·
    // delivered → seen · questions first, newest first · one line ⊕ 근거 msg · bus decision/commitment · ✋ outcome · backlog fold),
    // not its private oldest-first inbox (11-30: 21 of 131 questions answered, 0 inside 15 min, 0 receipts). Same voice turn (voiceOnce).
    if (!canEnter('body', work.remainingMs() - reportReserveMs, early.tick_body_min_sec)) return saveExpired('body');
    const res = await pc.time('body', () => withTickBudget(work, () => withPolicies(policies, () => wakeButler({ view, ports: bodyPorts, inbox: null, llm, cards, smart: smartIn }))));
    checkpoint('body-sign-report', pc.phases(), { waits: res.tick.waits, signRound: res.tick.signRound });
    // JUDGE-ROUND-ENDS-ITSELF: the body owns a report before any tail door (mail, notes, calibration) is entered.
    // The final report is still written below; this checkpoint is the self-owned evidence if a tail door hangs.
    writeTickRecord(join(butlerHome(ctx.stateRoot), 'last-tick.json'), {
      ...res.tick, at: new Date(io.nowMs()).toISOString(), partial: true, outcome: 'body-complete',
      budget: { ...(res.tick.budget ?? {}), phases: pc.phases(), tickSec: Math.round((io.nowMs() - processStartMs) / 1000), measuredTo: 'body-complete' },
    }, 'body-complete');
    if (phase && canEnter('phase-finish', work.remainingMs(), early.tick_setup_min_sec)) {
      const phaseTail = await runPostSignSteps([{ name: 'phase-finish', run: () => pc.time('phase-finish', () => phase.finish()) }], work, {
        reserveMs: reportReserveMs,
        now: io.nowMs,
        progress: (step, seconds, carried) => checkpoint(`after-sign.${step}`, pc.phases(), { step, seconds, carried }),
      });
      if (phaseTail.carried.length) deferred.add('phase-finish');
    }
    // Mail shares one policy slice across both passes. A short remaining window still permits a clipped voice turn.
    const mailWork = work.slice(Math.max(0, inboxLimitMs - earlyInboxMs), progress ? reportReserveMs : 0);
    const inboxMax = early.tick_inbox_budget_sec === undefined
      ? Math.min(10, Math.floor(work.remainingMs() / 1000 / turnSec))
      : mailWork.hasTime() ? Math.max(0, (early.tick_inbox_reply_max ?? Infinity) - (earlyInbox?.read ? 1 : 0)) : 0;
    const mailTail = !canEnter('inbox', mailWork.remainingMs(), early.tick_inbox_min_sec) || inboxMax <= 0 ? null :
      await runPostSignSteps([{ name: 'mail', run: () => pc.time('inbox', () => withTickBudget(mailWork, () => withPolicies(policies, () => io.inboxPass('judge-butler', { stateRoot: ctx.stateRoot, now: ctx.view.now, max: inboxMax, ...inboxOpts, fallback: { address: BUTLER_SEAT, l0 }, l0,
        acts: !['off', 'shadow'].includes(ctx.ports.memory.level().level),
        voice: m => runVoice(m, res.tick.frozenHands) })))) }], mailWork, {
        reserveMs: reportReserveMs,
        now: io.nowMs,
        progress: (step, seconds, carried) => checkpoint(`after-sign.${step}`, pc.phases(), { step, seconds, carried }),
      });
    const inbox = mailTail?.values.get('mail') as Awaited<ReturnType<typeof io.inboxPass>> | undefined ?? earlyInbox;
    const tailAfterSign = mailTail ? {
      timings: { ...(res.tick.budget?.afterSign?.timings ?? {}), ...mailTail.timings },
      carried: [...(res.tick.budget?.afterSign?.carried ?? []), ...mailTail.carried],
    } : undefined;
    const mailDeferred = (early.tick_inbox_budget_sec !== undefined && inboxMax <= 0)
      || inbox?.deferred || inbox?.disposition?.deferred || inbox?.fold.deferred || earlyInbox?.deferred || earlyInbox?.fold.deferred;
    mark('tail');
    const tailT0 = io.nowMs();
    // heartbeat (watchers-check judges DEAD after 2× cadence): saw = yellow cells judged this tick
    io.beat({ name: 'judge-butler', saw: ctx.view.cells.filter(c => c.status === 'yellow').length, everyMin: 10, last: new Date(io.nowMs()).toISOString() });
    // JUDGE-BUTLER-V3-LISTED: the KPI values agent.yaml `kpis[].from` reads (greens/h = the same count `eln loop butler status` shows)
    const q = res.tick.queueKpi; // JUD-LOOP-SIGN: judge queue lanes ⊕ wait age (judge_queue_median_wait reads judgeQueueMedianWaitMin)
    const liveWaitCells = !canEnter('tail.kpi', work.remainingMs(), early.tick_setup_min_sec) ? null
      : await pc.time('tail.kpi', () => withTickBudget(work, () => tickRead(turnSec * 1000, () => io.liveWaitCells(ctx))).catch(() => null));
    const primary = compiled?.kpis[0] && effectiveKpi(compiled.kpis[0], policies);
    // KPI-FLOW-NOT-STOCK-GREENS: greens_per_hour is ONE number on every surface — yellow→green transitions in the
    // checklist history (the flow `countGreenTransitions` reads via butlerGreensLastHour), not the signed-cell stock.
    const kpi = { greensLastHour: butlerGreensLastHour(ctx.view.version, io.nowMs(), io.checklistHistory), frozenHands: res.tick.frozenHands, liveWaitCells,
      ...(q ? { judgeQueueMedianWaitMin: q.judgeQueueMedianWaitMin, humanWaitMaxMin: q.humanWaitMaxMin, queueButler: q.butler, queueJud: q.jud, queueEvidence: q.evidence } : {}),
      // JUDGE-SIGN-BUDGET-REFUSAL-CACHE E1: refusals carried on unchanged inputs ⊕ the oldest carried age (also on kpiLine)
      ...(res.tick.refusalCache ? { refusalCarried: res.tick.refusalCache.carried, refusalCarriedOldestMin: res.tick.refusalCache.oldestCarriedMin } : {}) };
    // JUDGE-BUTLER-PRESIGN-TIME: budget.phases (sec) ⊕ the sign window the body got (deadline − body start, ≥ 0) ⊕ the whole tick.
    // The report is written, the journal rolled up, then `tail` and `tickSec` are re-measured to that end point and the report
    // rewritten (budget.measuredTo) — post-processing time is counted, not cut off before it.
    // Scale dispatch follows the tick in the graph. Report the last completed dispatch, never charge it to the body.
    const decl = readLoopThreads('judge-butler', join(cardsDir(), '..'));
    let scale: { executed: number; queued: number; oldestQueueAgeMin: number | null } | undefined;
    try {
      const row = JSON.parse(readFileSync(join(butlerHome(ctx.stateRoot), 'last-scale.json'), 'utf8'));
      if (Number.isFinite(row.executed) && Number.isFinite(row.queued)) scale = row;
    } catch { /* no completed dispatch yet */ }
    const elapsed = pc.phases();
    const threads: ThreadStat[] = [];
    for (const { id, budgetSec } of decl?.threads ?? []) {
      if (id === 'classify') threads.push({ id, budgetSec, usedSec: elapsed.body ?? null, lagMin: q?.judgeQueueMedianWaitMin ?? null,
        done: res.tick.signed.length + res.tick.signRefused.length, deferred: res.tick.budget?.deferredSigns ?? 0 });
      if (id === 'voice') threads.push({ id, budgetSec, usedSec: elapsed.inbox ?? null, lagMin: null,
        done: (earlyInbox?.answered ?? 0) + (inbox === earlyInbox ? 0 : inbox?.answered ?? 0), deferred: mailDeferred ? 1 : 0 });
      if (id === 'calibrate' && scale) threads.push({ id, budgetSec, usedSec: null,
        lagMin: Number.isFinite(scale.oldestQueueAgeMin) ? scale.oldestQueueAgeMin : null, done: scale.executed, deferred: scale.queued });
    }
    const assemble = (measuredTo: 'pre-report' | 'journal-rollup') => {
      const phases = { 'port.readCell': 0, ...res.tick.budget?.phases, ...pc.phases(), tail: Math.round((io.nowMs() - tailT0) / 100) / 10 }; // ms → s, one decimal
      const bodyPhase = Object.entries(res.tick.budget?.phases ?? {})
        .sort((a, b) => b[1] - a[1])[0];
      const sources: Readonly<Record<string, string>> = {
        plan: 'src/judge-butler/body.ts:578',
        actions: 'src/judge-butler/body.ts:1070',
        report: 'src/judge-butler/body.ts:1293',
      };
      const slowestBodyPhase = bodyPhase ? { phase: bodyPhase[0], seconds: bodyPhase[1], source: sources[bodyPhase[0]] } : null;
      const budget = { ...(res.tick.budget ?? {}), ...(tailAfterSign ? { afterSign: tailAfterSign } : {}), phases, slowestBodyPhase,
        ...(ctx.checklist ? { readCellIndexHits: ctx.checklist.hits } : {}),
        ...(ctx.readCellParts ? { readCellParts: ctx.readCellParts } : {}),
        signWindowSec: view.signDeadlineMs != null ? Math.max(0, Math.round((view.signDeadlineMs - bodyStartMs) / 1000)) : null,
        ...(collect ? { collectHardSec: collect.hardBudgetSec } : {}), ...(inboxMax <= 0 ? { inboxSkipped: 'no-wall-room' } : {}),
        tickSec: Math.round((io.nowMs() - processStartMs) / 1000), measuredTo };
      return { ...res.tick, threads, ...(mailDeferred ? { partial: true } : {}), ...diagnostics(), budget, kpi,
        kpiOk: primary ? kpiOk(primary, kpi.greensLastHour) : null,
        kpiLine: withRefusalCarry(ownTickKpiLine(primary, butlerHome(ctx.stateRoot), { kpi }), res.tick.refusalCache), ...(res.smart ? { smart: res.smart } : {}), voice: res.voice.map(v => ({ msg: v.msg.id, from: v.msg.from, folded: v.folded, model: v.model, escalated: v.escalated })), ...(inbox ? { mailed: inbox.answered, inbox } : {}) };
    };
    if (!progress) save(assemble('pre-report'), ctx.stateRoot);
    const journalCanEnter = canEnter('journal-rollup', work.remainingMs(), early.tick_setup_min_sec);
    const journal = journalCanEnter && work.hasTime()
      ? await runPostSignSteps([{ name: 'journal-rollup', run: () => pc.time('journal-rollup', () => withTickBudget(work, () => tickRead(turnSec * 1000, () => io.journalRollup())).then(() => true, () => false)) }], work, {
        reserveMs: finishReserveMs,
        now: io.nowMs,
        progress: (step, seconds, carried) => checkpoint(`after-sign.${step}`, pc.phases(), { step, seconds, carried }),
      })
      : { values: new Map<string, unknown>(), carried: [] as readonly string[], timings: {} };
    const rolled = journal.values.get('journal-rollup') === true;
    if (journal.carried.length) deferred.add('journal-rollup');
    mark('report');
    const summary = assemble(rolled ? 'journal-rollup' : 'pre-report');
    finish(summary, ctx.stateRoot);
    const reasons = `${res.tick.undoRecords ? `\n  ${res.tick.undoRecords}` : ''}${res.tick.notSigned.slice(0, 12).map(x => `\n  not signed ${x.cell} — ${x.why.slice(0, 200)}`).join('')}`;
    const acted = res.tick.signed.length + res.tick.proposed.length + res.tick.expired.length + res.tick.freed.length > 0;
    // r1c: the sign pick's own result — signing ran with sign_every_min 0 because of it · 0 signed = the pick did not work
    const signPicks = picked.filter(p => p.action === 'yellow-green-sign');
    const pickedRes = signPicks.length ? Object.fromEntries(signPicks.map(p => [`${p.action}:${p.target}`, { ok: res.tick.signed.length > 0, line: `서명 ${res.tick.signed.length} · 거절 ${res.tick.signRefused.length}` }])) : undefined;
    return { summary, acted, ...(pickedRes ? { picked: pickedRes } : {}), text: `judge-butler ${res.tick.level} · signed ${res.tick.signed.length}${res.tick.signed.length ? ` (${res.tick.signed.slice(0, 8).join(',')})` : ''} · refused ${res.tick.signRefused.length} · not signed ${res.tick.notSigned.length} · HOLD expired ${res.tick.expired.length} · proposed ${res.tick.proposed.length} · ✋ answered ${res.tick.answered.length} · → ${l0} ${res.tick.escalated.length}${q ? ` · queue butler ${q.butler}·JUD ${q.jud}·evidence ${q.evidence} (median wait ${q.judgeQueueMedianWaitMin}m) · woke ${res.tick.woke?.length ?? 0}` : ''} · freed ${res.tick.freed.length} · frozen ${res.tick.frozenHands} · voice ${inbox ? `${inbox.answered}/${inbox.read} · ✋ ${inbox.hands.resolved.length + inbox.hands.escalated.length}/${inbox.hands.open} · fold ${inbox.fold.seen}` : res.voice.length}${reasons}` };
  } catch (e) { if (e instanceof TickBudgetExpired) return saveExpired(progress?.phase ?? 'work'); io.beat({ name: 'judge-butler', saw: 0, everyMin: 10, err: e instanceof Error ? e.message : String(e) }); throw e; }
  finally { ctx.close(); }
  } finally { stopWatchdog?.(); lock.release(); }
  };
}

/**
 * LAND-STEWARD-TICK-RECORD: persist `<home>/last-tick.json` without disguising locked, skipped, failed,
 * or write-failed wakes as healthy completions.
 * - Completed: writes full report atomically (`at` matches `state.lastTickAt`, `outcome: 'completed'`).
 * - Skipped: preserves last valid report KPI/lanes (`reportAt`) and stamps `outcome: 'skipped'` + `lastSkipped` reason.
 * - Locked: never overwrites last valid report `at`/KPI; returns explicit `outcome: 'locked'` + reason.
 * - Failed / record-failed: never advances `at` over a previous valid report; records `lastFailed` with reason.
 * - Any write error surfaces `outcome: 'record-failed'` + `recordError` + `error` on the returned report.
 */
export function writeLandStewardTickFile(homeDir: string, r: LandTickReport, nowIso: string): LandTickReport {
  const p = join(homeDir, 'last-tick.json');
  const writeAtomic = (payload: Record<string, unknown>) => {
    mkdirSync(homeDir, { recursive: true });
    const tmp = `${p}.tmp.${process.pid}`;
    writeFileSync(tmp, JSON.stringify(payload));
    renameSync(tmp, p);
  };
  const readPrev = (): Record<string, unknown> | null => {
    try { return JSON.parse(readFileSync(p, 'utf8')) as Record<string, unknown>; } catch { return null; }
  };
  const recordFail = (e: unknown): LandTickReport => {
    const why = `last-tick-write-failed: ${e instanceof Error ? e.message : String(e)}`;
    const recordError = [r.recordError, why].filter(Boolean).join('; ');
    return { ...r, outcome: 'record-failed', recordError, error: r.error ?? recordError, reason: recordError };
  };

  if (r.locked) {
    return { ...r, outcome: 'locked', reason: r.reason ?? 'lock-held: another tick holds the lock' };
  }
  if (!r.error && !r.recordError) {
    try {
      const completed: LandTickReport = { ...r, outcome: 'completed' };
      writeAtomic(completed as unknown as Record<string, unknown>);
      return completed;
    } catch (e) {
      return recordFail(e);
    }
  }
  if (r.skipped) {
    try {
      const prev = readPrev();
      const prevValidAt = typeof prev?.reportAt === 'string' ? prev.reportAt : typeof prev?.at === 'string' && !prev.skipped && !prev.error ? prev.at : undefined;
      writeAtomic({
        ...(prev ?? r),
        at: nowIso,
        outcome: r.recordError ? 'record-failed' : 'skipped',
        skipped: r.skipped,
        reason: r.reason ?? r.error,
        ...(r.recordError ? { recordError: r.recordError } : {}),
        ...(prevValidAt ? { reportAt: prevValidAt } : {}),
        lastSkipped: { at: nowIso, why: r.error },
      });
      return r;
    } catch (e) {
      return recordFail(e);
    }
  }
  // Failed / refused / record-failed: preserve prior valid `at` and KPI, record explicit `lastFailed` reason.
  try {
    const prev = readPrev();
    const outcome = r.outcome ?? (r.recordError ? 'record-failed' : 'failed');
    const why = r.reason ?? r.error ?? r.recordError ?? 'tick failed';
    if (prev && !prev.error && typeof prev.at === 'string') {
      writeAtomic({ ...prev, lastFailed: { at: nowIso, outcome, why } });
    } else {
      writeAtomic({ ...(r as unknown as Record<string, unknown>), outcome, reason: why, lastFailed: { at: nowIso, outcome, why } });
    }
    return { ...r, outcome, reason: why };
  } catch (e) {
    return recordFail(e);
  }
}

/** `eln land review-waiver tick` beside the land tick: detached, so a land tick that is cut does not take the waiver with it. */
const startReviewWaiverTick = (stateRoot: string) => (): void => {
  spawnElanous(['land', 'review-waiver', 'tick', '--only-waiver'], { stateDir: stateRoot, detached: true, stdio: 'ignore' })
    .on('error', e => debug.log('land-graph', 'review-waiver-start-failed', { error: String(e) })).unref();
};

/** land-graph.tick — CODE-BODY-TO-KIND: one wake of the land-graph agent (`eln land steward tick` is the alias): body ⊕ kpi-voice ⊕
 *  the cell-link sweep, the report written as the trigger's goal file. */
const landGraphTick: KindRunner = async ({ stateRoot }) => {
  const { defaultLandDeps } = await import('../../cli/land-graph-cli.js');
  const { landGraphAgentTick } = await import('./land-graph-kind.js');
  const { fileMemory, loadCards, stewardHome, STEWARD_ID, STEWARD_SEAT, STEWARD_SUPERVISOR } = await import('../../land-steward/memory.js');
  const { channelPort, l0MailPort } = await import('../../land-steward/cli.js');
  const { runLiveCellSweep } = await import('../../land-graph/cell-link-worker.js');
  const d = { ...defaultLandDeps(), stateRoot };
  // LAND-REVIEW-WAIVER-DELEGATION (CEO 12-05 15:31) → REVIEW-WAIVER-OWN-TICK (CEO 12-06 10:5x): the waiver runs on its own short trigger
  // (graphs/triggers/review-waiver.yaml); this tick only reads its last result (a waiver it wrote is already in the ledger the
  // admission reads). While the own tick is stale it is started here in a process of its own (policy run.land_tick_fallback). Fail-open.
  let waiverLine = '';
  if (!d.dry) {
    try {
      const { landTickWaiverLine } = await import('../../land-graph/review-waiver-tick.js');
      waiverLine = await landTickWaiverLine(d.stateRoot, d.now(), startReviewWaiverTick(d.stateRoot));
    } catch (e) { waiverLine = `review-waiver: error ${String(e instanceof Error ? e.message : e).slice(0, 160)}`; }
  }
  const cellSweep = () => runLiveCellSweep(d.stateRoot, !!d.dry);
  const raw = await landGraphAgentTick(d, { memory: fileMemory(d.stateRoot), channel: channelPort(d.stateRoot), report: l0MailPort(), cellSweep }, loadCards(),
    { id: STEWARD_ID, address: STEWARD_SEAT, l0Fallback: STEWARD_SUPERVISOR });
  const r = writeLandStewardTickFile(stewardHome(d.stateRoot), raw, d.now().toISOString());
  if (!r.locked && !d.dry) await (await import('../live.js')).liveJournalRollup(STEWARD_ID); // SUPERVISOR-CORRECTION-JOURNAL
  const k = r.kpi;
  const text = r.locked ? `${STEWARD_ID}: another tick holds the lock` : [`${STEWARD_ID} ${r.level} · body ${r.mode} · ${r.skipped ? 'skipped (next tick retries)' : r.recordError ? `record-failed (${r.recordError})` : `landed ${r.landed.join(',') || '—'}`}${r.error && !r.recordError ? ` · ${r.error}` : ''}`,
    k ? `lands/h ${k.landsLastHour} · ready ${k.ready}/${k.judged} · finisher p50 ${k.needsFinisherWaitP50Min === null ? '—' : Math.round(k.needsFinisherWaitP50Min)}m · no-next ${k.refusalsWithoutNext.length}` : '',
    ...(r.cellLink ? [`cell-link ${r.cellLink.version ?? '—'} · merged ${r.cellLink.scanned} · ${Object.entries(r.cellLink.counts).map(([n, v]) => `${n} ${v}`).join(' · ') || 'nothing new'}${r.cellLink.error ? ` · ${r.cellLink.error}` : ''}`] : []),
    ...(waiverLine ? [waiverLine] : []), ...r.posted, ...(r.slots && r.slots.advise !== r.slots.slots ? [`slots: ${r.slots.why}`] : [])].filter(Boolean).join('\n');
  return { summary: r, text };
};

/** The declared scale target against the last queue snapshot, while in-flight leases stay recoverable · work = a dispatch has something to do. */
async function scaleNeed(stateRoot: string, agentId: string, nowMs: number): Promise<{ oldestMs: number; recovery: boolean; work: boolean }> {
  const { cardsRoot } = await import('../card.js');
  const { lintAgentDir } = await import('./agent-yaml.js');
  const { judgeQueueItems } = await import('./scale-dispatch.js');
  const root = cardsRoot();
  const agent = lintAgentDir(join(root, agentId), { triggersDir: join(root, '..', 'triggers') }).compiled;
  if (!agent?.scale) throw new Error(`${agentId}: missing scale policy`);
  const home = join(stateRoot, 'loop-agents', agentId);
  const read = (file: string): unknown => { try { return JSON.parse(readFileSync(join(home, file), 'utf8')); } catch { return null; } };
  const status = read('last-scale.json') as { capsules?: unknown; queued?: unknown } | null;
  const recovery = existsSync(join(home, 'scale-dispatch-pending')) || (typeof status?.capsules === 'number' && status.capsules > 0) || (typeof status?.queued === 'number' && status.queued > 0);
  const items = judgeQueueItems(read('last-tick.json'), nowMs, agent.scale.leaseTtlMin * 60_000);
  const oldestMs = items.reduce((age, item) => Math.max(age, nowMs - item.enqueuedAtMs), 0);
  return { oldestMs, recovery, work: recovery || oldestMs > agent.scale.queueAgeTargetMin * 60_000 };
}

const scaleOutReady: KindRunner = async ({ stateRoot, agentId, nowMs = Date.now() }) => {
  if (!agentId) throw new Error('loop-scale-out.ready needs the agent id');
  const { oldestMs, recovery, work } = await scaleNeed(stateRoot, agentId, nowMs);
  const { untoldScalePass } = await import('./scale-outside.js');
  const ready = work || untoldScalePass(join(stateRoot, 'loop-agents', agentId)) !== null;
  return { summary: { oldestMs, recovery }, text: ready ? 'scale ready' : 'scale waiting', outcome: ready ? 'ok' : 'wait' };
};

/** agent.yaml policy `scale_outside_tick: 1` → how long a started pass may take to come up (its lease TTL) · null = the runs stay in the tick. */
async function scaleOutsideTick(agentId: string): Promise<number | null> {
  const { cardsRoot } = await import('../card.js');
  const { lintAgentDir } = await import('./agent-yaml.js');
  const root = cardsRoot();
  const agent = lintAgentDir(join(root, agentId), { triggersDir: join(root, '..', 'triggers') }).compiled;
  return agent?.policies.scale_outside_tick === 1 && agent.scale ? agent.scale.leaseTtlMin * 60_000 : null;
}

/** loop-scale-out.dispatch — JUDGE-SCALE-OUT-WIRE: the agent's scale-out dispatch (src/loop-agent/v3/scale-dispatch.ts). */
export const scaleOutDispatchWith = (start: (agentId: string, stateRoot: string) => void): KindRunner => async ({ stateRoot, agentId, picks, nowMs = Date.now(), scalePorts }) => {
  if (!agentId) throw new Error('loop-scale-out.dispatch needs the agent id (run it through runAgentBody)');
  const startWaitMs = await scaleOutsideTick(agentId);
  if (startWaitMs !== null) {
    // JUDGE-SCALE-OUTSIDE-TICK: the leased runs take minutes, so they go on in a process of their own
    const { handOffScale, scaleHandOffResult } = await import('./scale-outside.js');
    // Without work the node only tells what the finished pass did: a pass started for that would be the next one's news, without end.
    const { work } = await scaleNeed(stateRoot, agentId, nowMs);
    return scaleHandOffResult(agentId, handOffScale(join(stateRoot, 'loop-agents', agentId), work ? () => start(agentId, stateRoot) : null, startWaitMs));
  }
  const { liveScaleDispatch, scaleLine } = await import('./scale-dispatch.js');
  const requests = picks?.filter(p => p.action === 'scale-dispatch') ?? [];
  const request = requests.find(p => p.target === 'self');
  if (request && !request.at) throw new Error('scale-dispatch requires a stamped pick');
  const r = await liveScaleDispatch(agentId, stateRoot, nowMs, request?.at, scalePorts);
  const acted = r.leased > 0 || r.executed.some(e => e.committed);
  const picked = Object.fromEntries(requests.map(({ action, target }) => {
    const ok = target === 'self' && r.assignedShard !== undefined && !r.notExecutedReason;
    const line = target !== 'self' ? 'Dispatch only supports the self target'
      : ok ? `Assigned a capsule for ${r.assignedShard}`
      : r.notExecutedReason ? r.notExecutedReason
      : !r.status.queued && r.sourceUnavailable ? 'Work source unavailable and no retained work to assign'
      : !r.status.queued ? 'No queued work to assign'
      : r.budgetRefusal ? `Guardian budget refused dispatch: ${r.budgetRefusal}`
      : `No eligible lease available (${r.status.queued} queued, ${r.status.capsules} active)`;
    return [`${action}:${target}`, { ok, line }];
  }));
  return { summary: r, acted, ...(requests.length ? { picked } : {}),
    text: `${agentId} ${scaleLine(r.status)} · leased ${r.leased}${r.hostsRegistered.length ? ` · hosts registered ${r.hostsRegistered.join(',')}` : ''}${r.cards ? ` · L0 cards ${r.cards}` : ''}` };
};
const scaleOutDispatch: KindRunner = scaleOutDispatchWith((agentId, stateRoot) => {
  spawnElanous(['loop', 'scale-pass', agentId], { stateDir: stateRoot, detached: true, stdio: 'ignore' })
    .on('error', e => debug.log('loop-agent', 'scale-pass-start-failed', { agentId, error: String(e) })).unref();
});

/** gate-desk.scale — GATE-DESK 2b (LOOP-AGENT-V4-FANOUT · 내부 문서 `GATE-INTAKE` §6): the desk agent's main tick reads its inbox, then turns demand into
 *  scale-up / scale-down request rows only (kit/gate-desk capacity.ts planScale · numbers = job-kinds.yaml capacity:). The guardian
 *  pulse answers them (liveGuardianCapacity) — queued pregates also wake the shared detached dispatcher. Report = <home>/last-tick.json (the goal). */
export interface GateDeskScaleIo {
  readonly cardsDir?: string;
  readonly mailbox?: (stateRoot: string, address: string, nowMs: number) => unknown;
  readonly boundary?: { launch(job: import('../../kit/gate-desk/index.js').Job): number | null; room(lane: string): readonly import('../../kit/gate-desk/index.js').RoomHost[]; laneCap(lane: string): number | null; sameHead?: typeof import('../../kit/gate-desk/live.js').liveSameHeadGreen };
  readonly pregateKpi?: (nowMs: number, kinds: import('../../kit/gate-desk/index.js').JobKinds) => import('../../kit/gate-desk/index.js').PregateKpiRow;
  /** who tells the owner of the servers that checks wait · true = posted */ readonly tellServers?: (body: string, key: string) => boolean;
  readonly verdictStep?: (step: import('../../kit/flow-step/index.js').FlowStep, now: Date) => { ok: boolean; why: string };
}

export function gateDeskScaleWith(io: GateDeskScaleIo = {}): KindRunner {
  return async ({ stateRoot, agentId, nowMs = Date.now() }) => {
    const id = agentId ?? 'gate-desk';
    const { liveDispatch, liveScaleTick, livePregateKpiRow, loadJobKinds } = await import('../../kit/gate-desk/live.js');
    const { lintAgentDir } = await import('./agent-yaml.js');
    const { cardsRoot } = await import('../card.js');
    const { agentHome } = await import('../memory.js');
    const { readDeskMailbox } = await import('../../kit/gate-desk/mailbox-read.js');
    const { deskRoot } = await import('../../kit/gate-desk/paths.js');
    const { writeTickRecord } = await import('../../kit/tick-clock/progress.js');
    const home = agentHome(stateRoot, id);
    const desk = deskRoot(stateRoot);
    // SIGKILL cannot run cleanup. On cold start leave an explicit incomplete report before mailbox/ledger I/O.
    // Keep the last completed observation available throughout subsequent ticks.
    for (const [dir, name] of [[desk, 'last-scale.json'], [home, 'last-tick.json']] as const) {
      const path = join(dir, name);
      if (existsSync(path) && statSync(path).size > 0) continue;
      mkdirSync(dir, { recursive: true });
      writeTickRecord(path, { at: new Date(nowMs).toISOString(), lanes: [], error: 'Gate desk tick incomplete' });
    }
    const cards = io.cardsDir ?? cardsRoot();
    const compiled = lintAgentDir(join(cards, id), { triggersDir: join(cards, '..', 'triggers') }).compiled;
    const base = compiled?.policies ?? {};
    const address = compiled?.address ?? 'GATE-DESK';
    const phase = (await import('../../kit/op-phase/live.js')).phaseTickBegin(address, base as Record<string, number>, { stateRoot });
    const budget = Number(phase.policies.tick_budget_sec ?? 0);
    try {
      const inbox = io.mailbox ? io.mailbox(stateRoot, address, nowMs) : readDeskMailbox(stateRoot, address, nowMs);
      const r = liveScaleTick(stateRoot, { nowMs, tickBudgetSec: budget, scaleSlotsMax: phase.policies.scale_slots_max }, io.boundary);
      // PREGATE-DESK-KPI-CORE-PROOF: the pregate KPI row (per window · null = not measured) + its first window flat for the KPI tree
      const { pregateKpiPrimary } = await import('../../kit/gate-desk/index.js');
      const pregateKpi = io.pregateKpi ? io.pregateKpi(nowMs, loadJobKinds()) : livePregateKpiRow(nowMs);
      let previous: import('../../kit/flow-step/index.js').FlowRow | null = null;
      try { previous = (JSON.parse(readFileSync(join(home, 'last-tick.json'), 'utf8')) as { verdict?: { row?: import('../../kit/flow-step/index.js').FlowRow } }).verdict?.row ?? null; } catch { /* no previous observation */ }
      const kpi: Record<string, number | null> = { lanesOverTarget: r.lanes.filter(l => l.over).length, pendingRequests: r.pending, tickUsedSec: r.budget.usedSec, ...pregateKpiPrimary(pregateKpi) };
      mkdirSync(home, { recursive: true });
      const report = <T extends object>(row: T): T => { const tmp = join(home, `last-tick.json.${process.pid}.tmp`); writeFileSync(tmp, JSON.stringify(row)); renameSync(tmp, join(home, 'last-tick.json')); return row; };
      // Written before the dispatch too: a dispatch that outlives the tick's time limit must not take the measurement with it.
      report({ ...r, inbox, kpi, pregateKpi, verdict: previous ? { row: previous } : null, level: 'live' });
      // The reflex trigger can lag this snapshot. Recheck live eligibility even at zero room to explain holds.
      const dispatch = r.lanes.some(l => (l.lane === 'pregate' || l.lane === 'test-run') && l.queued > 0)
        ? liveDispatch(stateRoot, nowMs, io.boundary) : undefined;
      const { readVerdictJobs } = await import('../../kit/gate-desk/verdict-live.js');
      const { lookAtVerdicts, serverWait, NO_SERVER } = await import('../../kit/gate-desk/verdict-wait.js');
      const { withAct, DOCTOR } = await import('../../kit/flow-step/index.js');
      const kinds = loadJobKinds();
      const all = readVerdictJobs(stateRoot);
      const jobs = all?.filter(j => kinds.kinds.get(j.kind)?.lane === 'pregate') ?? null;
      const min = (key: string) => Number(base[key]) * 60_000;
      const policy = { lateMs: min('verdict_late_min'), settleMs: min('verdict_settle_min'), restMs: min('verdict_rest_min'), windowMs: min('verdict_window_min'), idsMax: Number(base.verdict_ids_max), repairsMax: Number(base.verdict_repairs_max) };
      const now = new Date(nowMs);
      let verdict = lookAtVerdicts(jobs, dispatch ?? (jobs?.some(j => j.status === 'queued') ? null : { waiting: [] }), r.lanes, previous, policy, now);
      // These levers have no reversible local mutation. After recording the failed look, the next way can be asked in this tick.
      if (verdict.undo.length) verdict = lookAtVerdicts(jobs, dispatch ?? null, r.lanes, verdict.row, policy, now);
      // A step only submits a capacity request, queues a trigger, or opens a repair; never wait for its execution or outcome.
      // The next tick observes whether the held count changed. An accepted request is not a successful outcome.
      const results: Array<{ way: string; code: string; ok: boolean; why: string }> = [];
      let row = verdict.row;
      const { REPAIR } = await import('../../kit/flow-step/index.js'), last = [REPAIR, DOCTOR], wait = serverWait(verdict.row, verdict.steps.filter(s => last.includes(s.way)), now);
      let told: { ok: boolean; why: string } | null = null;
      for (const step of verdict.steps) {
        try {
          let result: { ok: boolean; why: string };
          if (io.verdictStep) result = io.verdictStep(step, now);
          else if (step.way === 'gate-room-request') {
            const b = await import('../../kit/elan-organ/rx-levers-bodies.js');
            // The scale pass above has already taken this step; do not block the tick on a second pass.
            const lever = b.gateRoomRequestLever({ scaleTick: () => r });
            result = lever({ id: `verdict:${step.code}` } as Parameters<typeof lever>[0], now);
          } else if (step.way === 'closed-hosts-recheck') {
            const b = await import('../../kit/elan-organ/rx-levers-bodies.js');
            const lever = b.hostsRecheckLever(b.liveRelaunchPorts(stateRoot));
            result = lever({ id: `verdict:${step.code}` } as Parameters<typeof lever>[0], now);
          } else if (NO_SERVER.includes(step.code)) {
            if (wait && !told) {
              const { liveOrganMail } = await import('../../kit/elan-organ/coordinator-mail.js');
              const tell = io.tellServers ?? ((body: string, key: string) => liveOrganMail().notify?.('GUARDIAN', address, body, key) ?? false);
              told = tell(wait.line, wait.key) ? { ok: true, why: wait.line } : { ok: false, why: 'the owner of the servers could not be told' };
            }
            result = told ?? { ok: true, why: 'the owner of the servers has it already' };
          } else {
            const { recordFailure } = await import('../../kit/failure-inbox/index.js');
            recordFailure(`Gate verdicts held: ${step.code}`, { kind: 'loop', by: step.way === DOCTOR ? 'RUN-DOCTOR' : address, ref: `gate-verdict:${step.code}${step.way === DOCTOR ? ':after-two-repairs' : ''}`, signature: step.code, evidence: `${step.count} checks held for up to ${step.oldestMin} minutes: ${step.why}` }, stateRoot, nowMs);
            result = { ok: true, why: 'failure inbox recorded' };
          }
          results.push({ way: step.way, code: step.code, ...result });
          if (told?.ok === false && NO_SERVER.includes(step.code)) continue; // a line that did not go out is no attempt: the next tick tells it
          row = withAct(row, step); // the attempt was made; a refused lever is not reported as success
        } catch (e) { results.push({ way: step.way, code: step.code, ok: false, why: String(e) }); }
      }
      kpi.body_end_to_verdict_min = row.value;
      const summary = report({ ...r, dispatch, inbox, kpi, pregateKpi, verdict: { ...verdict, row, results }, level: 'live' });
      return { summary, text: `${id} · ${r.lanes.map(l => `${l.lane} 줄 ${l.queued} · room ${l.room} · 실행 ${l.running} · 임대 ${l.held} · need ${l.needSlots} → ${l.action}`).join(' | ') || '줄 없음'} · 요청 ${r.requested.map(q => `${q.kind} ${q.lane} ${q.slots}`).join(',') || '0'} · 대기 응답 ${r.pending} · 틱 ${r.budget.usedSec}s/${budget}s` };
    } finally {
      phase.finish();
    }
  };
}
const gateDeskScale: KindRunner = gateDeskScaleWith();

/** shadow-agreement.observe — generic read-only canonical-ledger observer; only writes its own agent-home evidence/KPI files. */
const shadowAgreementObserve: KindRunner = async ({ stateRoot, agentId }) => {
  if (!agentId) throw new Error('shadow-agreement.observe needs the agent id (run it through runAgentBody)');
  const { cardsRoot } = await import('../card.js');
  const { lintAgentDir } = await import('./agent-yaml.js');
  const compiled = lintAgentDir(join(cardsRoot(), agentId), { triggersDir: join(cardsRoot(), '..', 'triggers') }).compiled;
  if (!compiled?.shadowAgreement) throw new Error(`${agentId}: valid shadow_agreement: config is required`);
  const { openMsgStoreReadOnly, defaultMsgStorePath } = await import('../../msg/msg-store.js');
  const { agentVoiceLlm, loopVoicePolicy } = await import('../role-llm.js');
  const store = openMsgStoreReadOnly(defaultMsgStorePath());
  try {
    const voice = agentVoiceLlm(
      { id: compiled.id, voice: { role: compiled.card?.voiceRole ?? 'coordinator', model: compiled.voice.model ?? null } },
      { site: 'loop-agent:shadow-agreement', maxTokens: 900 },
      undefined,
      loopVoicePolicy(),
    );
    if (!voice.llm) throw new Error('shadow-agreement.observe: coordinator voice route unavailable');
    const { shadowAgreementObserve: observe } = await import('./shadow-agreement-observe.js');
    const home = join(stateRoot, 'loop-agents', agentId);
    const r = await observe({ stateRoot, home, targetSeat: compiled.shadowAgreement.targetSeat, spec: compiled.shadowAgreement, mailDb: store.db, llm: voice.llm });
    return { summary: { ...r.report, observed: r.observed, skipped: r.skipped, model: r.model },
      text: `${agentId} shadow agreement ${r.report.matched}/${r.report.inScopeTotal} (${r.report.agreementPct.toFixed(1)}%) · excluded ${JSON.stringify(r.report.excludedByOwner)} · observed ${r.observed} · model ${r.model}` };
  } finally { store.close(); }
};

/** elan-organ.observe — the live coordinator body (UX/MK/TC-SUPER-ELAN-LIVE): this agent's organ tick ⊕ front red ⊕ prescription row.
 *  `io` = the scene's mail port ⊕ organ specs (absent = the live msg store ⊕ the shipped organs). */
export function elanOrganObserveWith(io: { readonly mail?: () => import('../../kit/elan-organ/coordinator-observe.js').OrganMailPort | undefined; readonly organs?: () => readonly import('../../kit/elan-organ/spec.js').OrganSpec[];
  /** TC-ELAN-ACT-ZERO: the owner liveness reader (scenes inject · absent = the live loop-liveness reader) */
  readonly liveness?: () => import('../../kit/elan-ledger/owner-liveness.js').OwnerLiveness | false;
  readonly railProbe?: () => import('../../kit/elan-organ/rail-install.js').RailProbe | false | undefined } = {}): KindRunner {
  return async ({ stateRoot, agentId, nowMs, picks, node }) => {
    if (!agentId) throw new Error('elan-organ.observe needs the agent id (run it through runAgentBody)');
    // ELAN-GAP-JUDGE-BUTLER: a node with target_selection.recovery observes a delegate's KPI ⊕ heartbeat and refires its registered
    // trigger only for a matching brain pick (delegate-recovery.ts)
    const selection = node?.targetSelection;
    if (node && selection && typeof selection === 'object' && 'recovery' in selection) {
      const { observeDelegateRecovery } = await import('./delegate-recovery.js');
      return observeDelegateRecovery({ stateRoot, agentId, now: new Date(nowMs ?? Date.now()),
        action: node.node_id, selection: (selection as { recovery: unknown }).recovery, picks: picks ?? [] });
    }
    const { observeCoordinatorOrgan, liveOrganMail } = await import('../../kit/elan-organ/coordinator-observe.js');
    // SUPER-ELAN-MAIL-INTAKE: the organ's own address mail (TC · UX · MK) is read on every tick
    const mail = io.mail ? io.mail() : liveOrganMail();
    // ELAN-BRAIN-RESULT-WIRING: a brain pick bound to this node (actions[].node) = re-issue the front-red prescription this walk
    // OWNER-LIVENESS-GATE (B4): the live body judges owners with the shared loop-liveness reader
    const now = nowMs !== undefined ? new Date(nowMs) : new Date();
    const { liveOwnerLiveness } = await import('../../kit/elan-ledger/owner-liveness.js');
    const railProbe = io.railProbe ? io.railProbe() : undefined;
    const o = await observeCoordinatorOrgan({ stateRoot, agentId, ...(mail ? { mail } : {}), ...(io.organs ? { organs: io.organs() } : {}),
      now, liveness: io.liveness ? io.liveness() : liveOwnerLiveness(stateRoot, now), ...(railProbe !== undefined ? { railProbe } : {}), proxyCard: (await import('../../kit/owner-body/index.js')).liveProxyCardPort((await import('../../msg/msg-path.js')).defaultMsgStorePath(stateRoot)),
      ...(picks?.length ? { brainPick: picks[0]! } : {}) });
    return { summary: o, outcome: o.outcome, acted: o.railRequested === true || o.prescribedNew === true || !!o.climbed?.length || !!o.woken?.length,
      ...(o.brainPick ? { picked: { [o.brainPick.pick]: { ok: o.brainPick.row !== null, line: `${o.brainPick.why}${o.brainPick.row ? ` · ${o.brainPick.row}` : ''}` } } } : {}),
      text: `${agentId} organ ${o.organ ?? '-'} · ${o.outcome} · ${o.why}${o.mail?.read ? ` · 우편 ${o.mail.read} 접수` : ''}${o.prescription ? ` · 처방 ${o.prescription.unit} → ${o.prescription.owner} (${o.prescription.door})` : ''}${o.brainPick ? ` · 두뇌 고름 ${o.brainPick.pick} → ${o.brainPick.row ?? o.brainPick.why}` : ''}` };
  };
}
const elanOrganObserve: KindRunner = elanOrganObserveWith();

/** risk-report.respond — RISK-REPORT-RESPONDERS: one agentId's own risk-phase respondent address → an unanswered
 *  report request in the active phase closed through recordReport (kit/risk-phase/live.ts). Fail-open by construction. */
const riskReportRespond: KindRunner = async ({ stateRoot, agentId }) => {
  if (!agentId) throw new Error('risk-report.respond needs the agent id (run it through runAgentBody)');
  const r = liveRiskReportRespond(stateRoot, agentId);
  return { summary: r, text: `risk-report.respond: ${r.line}` };
};

// CORE4-COUNCIL-WHOLE-BOARD: the organ's board card (board@1 share) as its judgement input · stale → one detached whole read · fail-open
// (#47072 r1 m3) never throws: a failed read is an «ok · unread» result so the next node (TC organ) still runs this tick
export const boardRead: KindRunner = async ({ stateRoot, agentId, nowMs }) => {
  try {
    if (!agentId) throw new Error('board.read needs the agent id (run it through runAgentBody)');
    const { liveBoardRead } = await import('../../coordination/board-live.js');
    const r = liveBoardRead(stateRoot, agentId, nowMs);
    return { summary: { board: r.card?.board ?? null, fresh: r.fresh, refreshing: r.refreshing, rows: r.card?.rows.length ?? 0, escalations: r.card?.escalations.length ?? 0, holds: r.card?.holds ?? [] }, text: r.line };
  } catch (e) {
    const error = String(e instanceof Error ? e.message : e).slice(0, 200);
    return { outcome: 'ok', summary: { board: null, fresh: false, refreshing: false, error }, text: `board.read ${agentId ?? '?'}: 판 못 읽음 (${error}) — 이 틱은 판 없이 진행` };
  }
};

/** node kind → runner. A kind not here runs only through its own door (KIND_DOORS). */
export const KIND_RUNNERS: Readonly<Record<string, KindRunner>> = {
  'judge-butler.tick': judgeButlerTick,
  'yellow-green.judge': async (o) => (await import('./yellow-green-judge.js')).runYellowGreenJudge(o),
  'land-graph.tick': landGraphTick,
  'loop-scale-out.ready': scaleOutReady,
  'loop-scale-out.dispatch': scaleOutDispatch,
  'shadow-agreement.observe': shadowAgreementObserve,
  'elan-organ.observe': elanOrganObserve,
  'gate-desk.scale': gateDeskScale,
  'risk-report.respond': riskReportRespond,
  'board.read': boardRead,
  'yellow-hold.observe': async ({ stateRoot, agentId, nowMs = Date.now() }) => {
    if (!agentId) throw new Error('yellow-hold.observe needs the agent id');
    const { cardsRoot } = await import('../card.js');
    const { agentHome } = await import('../memory.js');
    const { lintAgentDir, supervisorSeat } = await import('./agent-yaml.js');
    const { observeYellowHold } = await import('./yellow-hold-observe.js');
    const compiled = lintAgentDir(join(cardsRoot(), agentId), { triggersDir: join(cardsRoot(), '..', 'triggers') }).compiled;
    const supervisor = compiled ? supervisorSeat(compiled.supervisor, 'OP', {}, compiled.address) : 'OP';
    const maxAgeMin = compiled?.policies.elan_kpi_max_age_min ?? 60;
    const r = await observeYellowHold({ agentId, supervisor, stateRoot, home: agentHome(stateRoot, agentId), now: new Date(nowMs), maxAgeMin });
    return { summary: r.summary, text: `${agentId} yellow-hold.observe: ${(r.organ.facts ?? []).join(' · ')}` };
  },
};

export interface BodyNodeRun { readonly node: string; readonly kind: string; readonly outcome: 'ok' | 'error' | 'skip'; readonly summary?: unknown; readonly text?: string; readonly error?: string; readonly acted?: boolean; readonly picked?: KindRunResult['picked'] }

/**
 * JUDGE-SCALE-OUT-WIRE (D6): the shared door walks the agent.yaml body graph instead of running only the entry node. A node whose
 * kind has a runner runs (throw = outcome `error`, else `ok`); a gate / hook kind passes `ok`; the edge map picks the next node
 * (`error` falls back to `fail`). A failed node does not stop the walk — the dispatch node behind a failed tick still runs (the
 * live retry-wait stall: a failed butler tick used to stop the scale-out with it) — and `failed` carries the first error so the
 * door still exits non-zero (the trigger's backoff ⊕ goal deadline see the failure).
 */
export async function runAgentBody(o: {
  readonly agentId: string; readonly stateRoot: string; readonly nowMs?: number;
  readonly body: { readonly entry: string; readonly terminal: readonly string[]; readonly nodes: ReadonlyArray<{ readonly node_id: string; readonly kind: string; readonly max_visits?: number; readonly targetSelection?: unknown }>; readonly edges: ReadonlyArray<{ readonly from: string; readonly map: Readonly<Record<string, string>> }> };
  readonly runners?: Readonly<Record<string, KindRunner>>;
  readonly scalePorts?: import('./scale-dispatch.js').ScaleDispatchPorts;
  /** ELAN-BRAIN-RESULT-WIRING: the brain picks this walk consumes (every runner sees them · taken once by the door) */
  readonly picks?: readonly { readonly action: string; readonly target: string; readonly why?: string; readonly at?: string }[];
  /** action id → the body node that runs it (agent.yaml actions[].node) · given = each node sees only its own picks */
  readonly actionNodes?: Readonly<Record<string, string>>;
}): Promise<{ readonly runs: BodyNodeRun[]; readonly failed: Error | null }> {
  const runners = o.runners ?? KIND_RUNNERS;
  const runs: BodyNodeRun[] = []; let failed: Error | null = null;
  const visits = new Map<string, number>();
  let node: string | undefined = o.body.entry;
  for (let hops = 0; node && hops < 50 && !o.body.terminal.includes(node); hops++) { // not-policy: a walk bound (a body is a handful of nodes)
    const n = o.body.nodes.find((x) => x.node_id === node);
    if (!n) break;
    const v = (visits.get(node) ?? 0) + 1; visits.set(node, v);
    if (v > (n.max_visits ?? 1)) break;
    const run = runners[n.kind];
    let outcome = 'ok';
    if (run) {
      if (runs.length > 0 && !hasTickTime()) {
        runs.push({ node: n.node_id, kind: n.kind, outcome: 'skip', text: 'tick budget exhausted' });
        break;
      }
      try {
        const picks = o.picks && o.actionNodes ? o.picks.filter(p => o.actionNodes![p.action] === n.node_id) : o.picks;
        const r = await run({ stateRoot: o.stateRoot, agentId: o.agentId, node: n, ...(o.scalePorts ? { scalePorts: o.scalePorts } : {}), ...(o.nowMs !== undefined ? { nowMs: o.nowMs } : {}), ...(picks ? { picks } : {}) });
        outcome = r.outcome ?? 'ok';
        if (outcome === 'error') {
          const err = new Error(`${n.node_id}: ${r.text || 'runner returned error'}`);
          failed ??= err;
          runs.push({ node: n.node_id, kind: n.kind, outcome: 'error', summary: r.summary, text: r.text, error: err.message });
        } else runs.push({ node: n.node_id, kind: n.kind, outcome: 'ok', summary: r.summary, text: r.text, ...(r.acted !== undefined ? { acted: r.acted } : {}), ...(r.picked ? { picked: r.picked } : {}) });
      }
      catch (e) { const err = e instanceof Error ? e : new Error(String(e)); failed ??= err; runs.push({ node: n.node_id, kind: n.kind, outcome: 'error', error: err.message }); outcome = 'error'; }
    }
    const map = o.body.edges.find((e) => e.from === node)?.map ?? {};
    node = outcome === 'error' ? map.error ?? map.fail : map[outcome];
  }
  return { runs, failed };
}
/**
 * TC-SUPER-AGENT-TICK (CEO 12-01 18:4x «TC SUPER AGENT 는 지금 어떻게 결과물을 내고 있나요» — 실측: 틱 0): a walked body whose
 * nodes do not write the goal file themselves (e.g. a shadow agent whose only runnable node is the scale-out dispatch) still leaves
 * ONE tick record — <home>/last-tick.json {at, agent, level, nodes, failed} — so the trigger's goal (file-mtime) is met and
 * `eln loop dump` / `loop view` see the tick (liveness reads its `at`). A node that wrote the file during this tick (judge-butler ·
 * land-graph) or one a body owns (no `walked: true`) is left alone. Returns whether it wrote.
 */
export function writeWalkTickFile(o: { readonly home: string; readonly agentId: string; readonly level: string; readonly kpi?: AgentKpi; readonly startedMs: number; readonly now: Date; readonly runs: readonly BodyNodeRun[]; readonly failed: Error | null }): boolean {
  const file = join(o.home, 'last-tick.json');
  try {
    if (statSync(file).mtimeMs >= o.startedMs) return false;
    // a body that owns its goal file (its report · e.g. the butler's `queue` the scale-out reads) is never replaced by a walk record
    if ((JSON.parse(readFileSync(file, 'utf8')) as { walked?: unknown }).walked !== true) return false;
  } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') return false; /* absent → write · unreadable → leave it */ }
  mkdirSync(o.home, { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, JSON.stringify({ at: o.now.toISOString(), agent: o.agentId, level: o.level, walked: true,
    kpiLine: ownTickKpiLine(o.kpi, o.home),
    nodes: o.runs.map(r => ({ node: r.node, kind: r.kind, outcome: r.outcome, ...(r.error ? { error: r.error } : {}) })),
    ...(o.failed ? { error: o.failed.message } : {}) }));
  renameSync(tmp, file);
  return true;
}

/** The bespoke door of a kind the shared door does not run yet (named in the refusal). */
export const KIND_DOORS: Readonly<Record<string, string>> = { 'guardian.pulse': 'eln loop guardian pulse' };
