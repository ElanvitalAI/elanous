// JUDGE-BUTLER-V3-LISTED — the shared v3 door `eln loop agent <id> tick` for an agent whose body is one node kind (agent.yaml
// body.entry_node). A kind binds an EXISTING body (node-kinds.ts names it · this table runs it); the bespoke CLI door stays an
// alias of the same runner (`eln loop butler tick` = `eln loop agent judge-butler tick`), so no caller changes behaviour.
//
// 세 얼굴: 관측 = the body's own tick report → <stateRoot>/loop-agents/<id>/last-tick.json (the trigger's goal file) ⊕ the
//   heartbeat / 판단 근거 = the body (unchanged) / 수복과 인계 = a kind without a runner refuses with its own door named · a
//   failed tick beats with err (watchers-check · the registry's goal deadline → exception card to the trigger owner).
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AgentKpi } from './agent-yaml.js';
import { ownTickKpiLine } from './tick-kpi.js';
import type { LandTickReport } from './land-graph-kind.js';
import { liveRiskReportRespond } from '../../kit/risk-phase/live.js';

export interface KindRunResult { readonly summary: unknown; readonly text: string; readonly outcome?: string }
export type KindRunner = (o: { stateRoot: string; agentId?: string; nowMs?: number }) => Promise<KindRunResult>;

/** Distinct cells the butler signed within the last hour that are still green — the judge-butler KPI greens_per_hour. */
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
  lock(home: string): ReturnType<typeof import('../../kit/tick-lock/index.js')['acquireTickLock']>;
  liveContext(now: Date, opts: import('../../judge-butler/live.js').LiveContextOpts): import('../../judge-butler/live.js').LiveContext;
  cards(): Awaited<ReturnType<typeof import('../../judge-butler/cards.js')['loadCards']>>;
  voiceLlm(): import('../../judge-butler/voice.js').VoiceLlm | null;
  phaseBegin(base: Record<string, number>, stateRoot: string): ReturnType<typeof import('../../kit/op-phase/live.js')['phaseTickBegin']> | null;
  recovery(stateRoot: string): ReturnType<typeof import('../../kit/op-phase/live.js')['liveRecoveryHold']> | null;
  smart(ctx: import('../../judge-butler/live.js').LiveContext, llm: import('../../judge-butler/voice.js').VoiceLlm | null): Promise<import('../../judge-butler/smart.js').ButlerSmartInput | null>;
  inboxPass: typeof import('../own-inbox-pass.js')['liveOwnInboxPass'];
  beat(input: import('../../kit/heartbeat/index.js').BeatInput): void;
  liveWaitCells(): Promise<number | null>;
  journalRollup(): Promise<unknown>;
  l0(): string;
}

async function liveJudgeButlerIo(): Promise<JudgeButlerTickIo> {
  const live = await import('../../judge-butler/live.js');
  const { loadCards, cardsDir } = await import('../../judge-butler/cards.js');
  const { lintAgentDir } = await import('./agent-yaml.js');
  const { beatSafe } = await import('../../kit/heartbeat/index.js');
  const { acquireTickLock } = await import('../../kit/tick-lock/index.js');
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
    lock: home => acquireTickLock(home),
    liveContext: (now, opts) => live.liveContext(now, opts),
    cards: () => loadCards(),
    voiceLlm: () => live.configuredVoiceLlm(),
    phaseBegin: (base, stateRoot) => phaseOff ? null : opPhase.phaseTickBegin('JUDGE-BUTLER', base, { stateRoot }),
    recovery: stateRoot => phaseOff ? null : opPhase.liveRecoveryHold(stateRoot),
    smart: (ctx, llm) => butlerSmart(ctx, llm),
    inboxPass: liveOwnInboxPass,
    beat: b => beatSafe(b),
    liveWaitCells: async () => {
      // PRINCIPLES-LINT KPI live_wait_cells (goal 0): open live-wait cells without a synthetic E4 proof or an exception row
      try {
        const [{ liveWaitCellCount }, { listChecklist }, { activeBoardVersion }] = await Promise.all([import('../../kit/principles-lint/live.js'), import('../../release-loop/checklist.js'), import('../../ops-dashboard/current-version.js')]);
        return liveWaitCellCount(listChecklist(activeBoardVersion()).items);
      } catch { return null; /* observation */ }
    },
    journalRollup: async () => (await import('../live.js')).liveJournalRollup('judge-butler'), // SUPERVISOR-CORRECTION-JOURNAL
    l0: () => standardsL0(),
  };
}

/** judge-butler.tick — observe → judge vs done-when → act → verify → report, then voice turns for waiting mail (one tick at a time). */
const judgeButlerTick: KindRunner = async o => judgeButlerTickWith(await liveJudgeButlerIo())(o);

/** The tick runner over its I/O (live: liveJudgeButlerIo). Exported for the runner scene (src/loop-agent/v3/judge-butler-tick.sim.test.ts). */
export function judgeButlerTickWith(io: JudgeButlerTickIo): KindRunner {
  return async ({ stateRoot }) => {
  const processStartMs = io.processStartMs();
  const { wakeButler, voiceOnce } = await import('../../judge-butler/agent.js');
  const { butlerHome, fileMemory, BUTLER_SEAT } = await import('../../judge-butler/memory.js');
  const { HOUR_MS } = await import('../../kit/kpi/index.js');
  const { withPolicies } = await import('../policy-context.js');
  // BUTLER-TICK-CADENCE: one tick at a time (trigger ⊕ manual/stopgap ticks used to race and refuse each other's signs).
  mkdirSync(butlerHome(stateRoot), { recursive: true });
  const lock = io.lock(butlerHome(stateRoot));
  if (lock.held) return { summary: { skipped: 'tick-running', pid: lock.pid, since: lock.at }, text: `judge-butler tick skipped — another tick is running (pid ${lock.pid} since ${lock.at})` };
  // JUDGE-COLLECT-BUDGET: the view's collect pass reads its budget from agent.yaml policies (read before the view is built)
  const early = io.early();
  // JUDGE-BUTLER-PRESIGN-TIME: per-phase wall clock (last-tick.json budget.phases) ⊕ the tick's wall numbers (src/kit/tick-clock)
  const { createPhaseClock, timedPorts, collectHardBudgetSec, signDeadlineMs } = await import('../../kit/tick-clock/index.js');
  const pc = createPhaseClock(() => io.nowMs());
  pc.add('boot', io.nowMs() - processStartMs);
  const wall = { processStartMs, wallSec: typeof early.tick_wall_budget_sec === 'number' ? early.tick_wall_budget_sec : null,
    tailSec: typeof early.tick_tail_reserve_sec === 'number' ? early.tick_tail_reserve_sec : 0,
    signMinSec: typeof early.tick_sign_min_sec === 'number' ? early.tick_sign_min_sec : 0 };
  // one voice turn ≈ brain_timeout_sec — also the room after collect before the body starts (setup · smart load)
  const turnSec = typeof early.brain_timeout_sec === 'number' && early.brain_timeout_sec > 0 ? early.brain_timeout_sec : 90;
  const collect = typeof early.collect_budget_sec === 'number' && typeof early.collect_hard_budget_sec === 'number' && typeof early.collect_carry_max_min === 'number'
    ? { budgetSec: early.collect_budget_sec, carryMaxMin: early.collect_carry_max_min,
      hardBudgetSec: collectHardBudgetSec(wall, io.nowMs(), { budgetSec: early.collect_budget_sec, hardBudgetSec: early.collect_hard_budget_sec }, turnSec) } : undefined;
  let ctx: import('../../judge-butler/live.js').LiveContext;
  try { ctx = pc.time('collect', () => io.liveContext(new Date(io.nowMs()), collect ? { collect } : {})); } catch (e) { lock.release(); io.beat({ name: 'judge-butler', saw: 0, everyMin: 10, err: e instanceof Error ? e.message : String(e) }); throw e; }
  try {
    const setupT0 = io.nowMs();
    const cards = io.cards();
    const llm = io.voiceLlm();
    // SUPERVISORS-EXECUTE-NOT-PROPOSE: the tick runs under agent.yaml policies (its own-run caps read through pv())
    const compiled = io.compiled();
    const basePolicies = compiled?.policies ?? {};
    // OP-PHASE (구독 확장): the butler ticks with its phase knobs (desk_submit_per_tick · sign_every_min) and leaves one observed ⊕
    // capacity row · RECOVERY → the cause's cells / PRs are not signed this tick (view.recovery) · fail-open (base · no hold)
    const phase = io.phaseBegin(basePolicies as Record<string, number>, stateRoot);
    const { takePulseElanPicks } = await import('../../kit/elan-resident/pulse.js');
    const maxAgeMin = typeof basePolicies.elan_kpi_max_age_min === 'number' ? basePolicies.elan_kpi_max_age_min : 60;
    const picked = takePulseElanPicks(stateRoot, 'judge-butler', io.nowMs(), maxAgeMin);
    const baseOrPhase = phase?.sub ? phase.policies : basePolicies;
    const policies = picked.some(p => p.action === 'yellow-green-sign') ? { ...baseOrPhase, sign_every_min: 0 } : baseOrPhase;
    // JUDGE-TICK-COMPLETE (12-07): the tick's wall clock starts with this process (collect included) — no new sign and no new voice
    // turn starts past the wall budget, so report · state · beat always run inside the trigger's sub-thread cap (1800 s)
    const tickDeadlineMs = wall.wallSec !== null ? processStartMs + wall.wallSec * 1000 : null;
    const recovery = io.recovery(stateRoot);
    pc.add('setup', io.nowMs() - setupT0);
    const smartIn = await pc.time('smart-load', () => io.smart(ctx, llm));
    const l0 = io.l0();
    const { pendingOwnMail } = await import('../own-inbox.js');
    const { readPrescriptionMailPolicy } = await import('../../kit/mail-door/prescription-mail.js');
    const requestPolicy = readPrescriptionMailPolicy();
    const firstMail = ctx.store && requestPolicy ? pendingOwnMail(ctx.store, BUTLER_SEAT, ctx.view.now.getTime(), 1)[0] : undefined;
    const urgent = firstMail && requestPolicy?.requestDuty.senders.includes(firstMail.from.trim().toUpperCase()) && firstMail.deadlineAt && (firstMail.kind === 'request' || firstMail.intent === 'request');
    const roomBeforeBody = tickDeadlineMs === null || tickDeadlineMs - io.nowMs() >= turnSec * 1000;
    const earlyInbox = urgent && roomBeforeBody ? await pc.time('inbox', () => withPolicies(policies, () => io.inboxPass('judge-butler', { stateRoot: ctx.stateRoot, now: ctx.view.now, max: 1, fallback: { address: BUTLER_SEAT, l0 }, l0,
      acts: !['off', 'shadow'].includes(ctx.ports.memory.level().level),
      voice: m => voiceOnce({ view: ctx.view, ports: ctx.ports, llm, cards, smart: smartIn }, { id: m.id, from: m.from, body: m.body, at: m.at, channel: m.channel }, Object.keys(ctx.ports.memory.readState().frozenLast).length) }))) : null;
    // JUDGE-BUTLER-PRESIGN-TIME: the sign deadline is measured from the body start (≥ tick_sign_min_sec · never past the wall)
    const bodyStartMs = io.nowMs();
    const view = { ...ctx.view, recovery, signDeadlineMs: signDeadlineMs(wall, bodyStartMs) };
    const bodyPorts = timedPorts(ctx.ports, pc, ['sign', 'freshFacts', 'readCell', 'runEvidence', 'runSimScene', 'judgeCriterion', 'decomposeCriterion', 'expireHolds', 'post']);
    // LOOP-TAB-PARITY step 2: the butler's own mail goes through the SAME pass as every loop agent (own-inbox-pass.ts — bus read ·
    // delivered → seen · questions first, newest first · one line ⊕ 근거 msg · bus decision/commitment · ✋ outcome · backlog fold),
    // not its private oldest-first inbox (11-30: 21 of 131 questions answered, 0 inside 15 min, 0 receipts). Same voice turn (voiceOnce).
    const res = await pc.time('body', () => withPolicies(policies, () => wakeButler({ view, ports: bodyPorts, inbox: null, llm, cards, smart: smartIn })));
    phase?.finish();
    // JUDGE-TICK-COMPLETE ⊕ JUDGE-BUTLER-PRESIGN-TIME (review #43868): voice turns only for the whole turns left before the wall
    // (one turn ≈ brain_timeout_sec). 0 turns left → no voice LLM call this tick: the report is saved, the mail waits a tick.
    const inboxMax = tickDeadlineMs === null ? 10 : Math.min(10, Math.floor((tickDeadlineMs - io.nowMs()) / 1000 / turnSec));
    const inbox = inboxMax <= 0 ? earlyInbox : await pc.time('inbox', () => withPolicies(policies, () => io.inboxPass('judge-butler', { stateRoot: ctx.stateRoot, now: ctx.view.now, max: inboxMax, fallback: { address: BUTLER_SEAT, l0 }, l0,
      acts: !['off', 'shadow'].includes(ctx.ports.memory.level().level),
      voice: (m) => voiceOnce({ view: ctx.view, ports: ctx.ports, llm, cards, smart: smartIn }, { id: m.id, from: m.from, body: m.body, at: m.at, channel: m.channel }, res.tick.frozenHands) })));
    const tailT0 = io.nowMs();
    // heartbeat (watchers-check judges DEAD after 2× cadence): saw = yellow cells judged this tick
    io.beat({ name: 'judge-butler', saw: ctx.view.cells.filter(c => c.status === 'yellow').length, everyMin: 10, last: new Date(io.nowMs()).toISOString() });
    // JUDGE-BUTLER-V3-LISTED: the KPI values agent.yaml `kpis[].from` reads (greens/h = the same count `eln loop butler status` shows)
    const mem = fileMemory(ctx.stateRoot); const st = mem.readState();
    const q = res.tick.queueKpi; // JUD-LOOP-SIGN: judge queue lanes ⊕ wait age (judge_queue_median_wait reads judgeQueueMedianWaitMin)
    const liveWaitCells = await io.liveWaitCells();
    const kpi = { greensLastHour: greensInWindow(mem.cases(1000), st.reversed, io.nowMs(), HOUR_MS), frozenHands: res.tick.frozenHands, liveWaitCells,
      ...(q ? { judgeQueueMedianWaitMin: q.judgeQueueMedianWaitMin, humanWaitMaxMin: q.humanWaitMaxMin, queueButler: q.butler, queueJud: q.jud, queueEvidence: q.evidence } : {}) };
    // JUDGE-BUTLER-PRESIGN-TIME: budget.phases (sec) ⊕ the sign window the body got (deadline − body start, ≥ 0) ⊕ the whole tick.
    // The report is written, the journal rolled up, then `tail` and `tickSec` are re-measured to that end point and the report
    // rewritten (budget.measuredTo) — post-processing time is counted, not cut off before it.
    const assemble = (measuredTo: 'pre-report' | 'journal-rollup') => {
      const phases = { ...pc.phases(), tail: Math.round((io.nowMs() - tailT0) / 100) / 10 }; // ms → s, one decimal
      const budget = { ...(res.tick.budget ?? {}), phases,
        signWindowSec: view.signDeadlineMs != null ? Math.max(0, Math.round((view.signDeadlineMs - bodyStartMs) / 1000)) : null,
        ...(collect ? { collectHardSec: collect.hardBudgetSec } : {}), ...(inboxMax <= 0 ? { inboxSkipped: 'no-wall-room' } : {}),
        tickSec: Math.round((io.nowMs() - processStartMs) / 1000), measuredTo };
      return { ...res.tick, budget, kpi, kpiLine: ownTickKpiLine(compiled?.kpis[0], butlerHome(ctx.stateRoot), { kpi }), ...(res.smart ? { smart: res.smart } : {}), voice: res.voice.map(v => ({ msg: v.msg.id, from: v.msg.from, folded: v.folded, model: v.model, escalated: v.escalated })), ...(inbox ? { mailed: inbox.answered, inbox } : {}) };
    };
    mkdirSync(butlerHome(ctx.stateRoot), { recursive: true });
    const tickFile = join(butlerHome(ctx.stateRoot), 'last-tick.json');
    const save = (s: unknown) => { const tmp = `${tickFile}.tmp.${process.pid}`; writeFileSync(tmp, JSON.stringify(s)); renameSync(tmp, tickFile); };
    save(assemble('pre-report'));
    await io.journalRollup();
    const summary = assemble('journal-rollup');
    save(summary);
    const reasons = res.tick.notSigned.slice(0, 12).map(x => `\n  not signed ${x.cell} — ${x.why.slice(0, 200)}`).join('');
    return { summary, text: `judge-butler ${res.tick.level} · signed ${res.tick.signed.length}${res.tick.signed.length ? ` (${res.tick.signed.slice(0, 8).join(',')})` : ''} · refused ${res.tick.signRefused.length} · not signed ${res.tick.notSigned.length} · HOLD expired ${res.tick.expired.length} · proposed ${res.tick.proposed.length} · ✋ answered ${res.tick.answered.length} · → ${l0} ${res.tick.escalated.length}${q ? ` · queue butler ${q.butler}·JUD ${q.jud}·evidence ${q.evidence} (median wait ${q.judgeQueueMedianWaitMin}m) · woke ${res.tick.woke?.length ?? 0}` : ''} · freed ${res.tick.freed.length} · frozen ${res.tick.frozenHands} · voice ${inbox ? `${inbox.answered}/${inbox.read} · ✋ ${inbox.hands.resolved.length + inbox.hands.escalated.length}/${inbox.hands.open} · fold ${inbox.fold.seen}` : res.voice.length}${reasons}` };
  } catch (e) { io.beat({ name: 'judge-butler', saw: 0, everyMin: 10, err: e instanceof Error ? e.message : String(e) }); throw e; }
  finally { ctx.close(); lock.release(); }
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

/** land-graph.tick — CODE-BODY-TO-KIND: one wake of the land-graph agent (`eln land steward tick` is the alias): body ⊕ kpi-voice ⊕
 *  the cell-link sweep, the report written as the trigger's goal file. */
const landGraphTick: KindRunner = async ({ stateRoot }) => {
  const { defaultLandDeps } = await import('../../cli/land-graph-cli.js');
  const { landGraphAgentTick } = await import('./land-graph-kind.js');
  const { fileMemory, loadCards, stewardHome, STEWARD_ID, STEWARD_SEAT, STEWARD_SUPERVISOR } = await import('../../land-steward/memory.js');
  const { channelPort, l0MailPort } = await import('../../land-steward/cli.js');
  const { sweepMainCellLinks } = await import('../../land-graph/main-cell-link.js');
  const { liveSweepDeps } = await import('../../land-steward/cell-link-live.js');
  const d = { ...defaultLandDeps(), stateRoot };
  // LAND-REVIEW-WAIVER-DELEGATION (CEO 12-05 15:31) → REVIEW-WAIVER-OWN-TICK (CEO 12-06 10:5x): the waiver runs on its own short trigger
  // (graphs/triggers/review-waiver.yaml); this tick only reads its last result (a waiver it wrote is already in the ledger the
  // admission reads). While the own tick is stale the waiver runs inline here (policy run.land_tick_fallback). Fail-open.
  let waiverLine = '';
  if (!d.dry) {
    try {
      const { liveReviewWaiverPorts } = await import('../../cli/land-graph-cli.js');
      const { landTickWaiverLine } = await import('../../land-graph/review-waiver-tick.js');
      waiverLine = await landTickWaiverLine(d.stateRoot, d.now(), () => liveReviewWaiverPorts(d));
    } catch (e) { waiverLine = `review-waiver: error ${String(e instanceof Error ? e.message : e).slice(0, 160)}`; }
  }
  const cellSweep = () => sweepMainCellLinks(liveSweepDeps(d.stateRoot, d.dry ? { dry: true } : {}));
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

/** Evaluate the declared scale target against the last queue snapshot, while allowing in-flight leases to be recovered. */
const scaleOutReady: KindRunner = async ({ stateRoot, agentId, nowMs = Date.now() }) => {
  if (!agentId) throw new Error('loop-scale-out.ready needs the agent id');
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
  const ready = recovery || oldestMs > agent.scale.queueAgeTargetMin * 60_000;
  return { summary: { oldestMs, recovery }, text: ready ? 'scale ready' : 'scale waiting', outcome: ready ? 'ok' : 'wait' };
};

/** loop-scale-out.dispatch — JUDGE-SCALE-OUT-WIRE: the agent's scale-out dispatch (src/loop-agent/v3/scale-dispatch.ts). */
const scaleOutDispatch: KindRunner = async ({ stateRoot, agentId }) => {
  if (!agentId) throw new Error('loop-scale-out.dispatch needs the agent id (run it through runAgentBody)');
  const { liveScaleDispatch, scaleLine } = await import('./scale-dispatch.js');
  const r = await liveScaleDispatch(agentId, stateRoot);
  return { summary: r, text: `${agentId} ${scaleLine(r.status)} · leased ${r.leased}${r.hostsRegistered.length ? ` · hosts registered ${r.hostsRegistered.join(',')}` : ''}${r.cards ? ` · L0 cards ${r.cards}` : ''}` };
};

/** gate-desk.scale — GATE-DESK 2b (LOOP-AGENT-V4-FANOUT · 내부 문서 `GATE-INTAKE` §6): the desk agent's main tick reads its inbox, then turns demand into
 *  scale-up / scale-down request rows only (kit/gate-desk capacity.ts planScale · numbers = job-kinds.yaml capacity:). The guardian
 *  pulse answers them (liveGuardianCapacity) — this node never leases, never runs a job. Report = <home>/last-tick.json (the goal). */
const gateDeskScale: KindRunner = async ({ stateRoot, agentId, nowMs = Date.now() }) => {
  const id = agentId ?? 'gate-desk';
  const { liveScaleTick } = await import('../../kit/gate-desk/live.js');
  const { lintAgentDir } = await import('./agent-yaml.js');
  const { cardsRoot } = await import('../card.js');
  const { agentHome } = await import('../memory.js');
  const { readDeskMailbox } = await import('../../kit/gate-desk/mailbox-read.js');
  const compiled = lintAgentDir(join(cardsRoot(), id), { triggersDir: join(cardsRoot(), '..', 'triggers') }).compiled;
  const base = compiled?.policies ?? {};
  const address = compiled?.address ?? 'GATE-DESK';
  const phase = (await import('../../kit/op-phase/live.js')).phaseTickBegin(address, base as Record<string, number>, { stateRoot });
  const budget = Number(phase.policies.tick_budget_sec ?? 0);
  try {
    const inbox = readDeskMailbox(stateRoot, address, nowMs);
    const r = liveScaleTick(stateRoot, { nowMs, tickBudgetSec: budget });
    const kpi = { lanesOverTarget: r.lanes.filter(l => l.over).length, pendingRequests: r.pending, tickUsedSec: r.budget.usedSec };
    const summary = { ...r, inbox, kpi, level: 'live' };
    const home = agentHome(stateRoot, id);
    mkdirSync(home, { recursive: true });
    const tmp = join(home, `last-tick.json.${process.pid}.tmp`); writeFileSync(tmp, JSON.stringify(summary)); renameSync(tmp, join(home, 'last-tick.json'));
    return { summary, text: `${id} · ${r.lanes.map(l => `${l.lane} 줄 ${l.queued} · room ${l.room} · 실행 ${l.running} · 임대 ${l.held} · need ${l.needSlots} → ${l.action}`).join(' | ') || '줄 없음'} · 요청 ${r.requested.map(q => `${q.kind} ${q.lane} ${q.slots}`).join(',') || '0'} · 대기 응답 ${r.pending} · 틱 ${r.budget.usedSec}s/${budget}s` };
  } finally {
    phase.finish();
  }
};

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

/** elan-organ.observe — the live coordinator body (UX/MK/TC-SUPER-ELAN-LIVE): this agent's organ tick ⊕ front red ⊕ prescription row. */
const elanOrganObserve: KindRunner = async ({ stateRoot, agentId, nowMs }) => {
  if (!agentId) throw new Error('elan-organ.observe needs the agent id (run it through runAgentBody)');
  const { observeCoordinatorOrgan, liveOrganMail } = await import('../../kit/elan-organ/coordinator-observe.js');
  // SUPER-ELAN-MAIL-INTAKE: the organ's own address mail (TC · UX · MK) is read on every tick
  const o = await observeCoordinatorOrgan({ stateRoot, agentId, mail: liveOrganMail(), ...(nowMs !== undefined ? { now: new Date(nowMs) } : {}) });
  return { summary: o, outcome: o.outcome,
    text: `${agentId} organ ${o.organ ?? '-'} · ${o.outcome} · ${o.why}${o.mail?.read ? ` · 우편 ${o.mail.read} 접수` : ''}${o.prescription ? ` · 처방 ${o.prescription.unit} → ${o.prescription.owner} (${o.prescription.door})` : ''}` };
};

/** risk-report.respond — RISK-REPORT-RESPONDERS: one agentId's own risk-phase respondent address → an unanswered
 *  report request in the active phase closed through recordReport (kit/risk-phase/live.ts). Fail-open by construction. */
const riskReportRespond: KindRunner = async ({ stateRoot, agentId }) => {
  if (!agentId) throw new Error('risk-report.respond needs the agent id (run it through runAgentBody)');
  const r = liveRiskReportRespond(stateRoot, agentId);
  return { summary: r, text: `risk-report.respond: ${r.line}` };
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
  'bottleneck-doctor.diagnose': async ({ stateRoot }) => {
    const { runDoctorGraph } = await import('../../kit/bottleneck-doctor/node.js');
    const summary = await runDoctorGraph(stateRoot);
    return { summary, text: `Bottleneck Doctor: ${summary.outcome}` };
  },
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

export interface BodyNodeRun { readonly node: string; readonly kind: string; readonly outcome: 'ok' | 'error' | 'skip'; readonly summary?: unknown; readonly text?: string; readonly error?: string }

/**
 * JUDGE-SCALE-OUT-WIRE (D6): the shared door walks the agent.yaml body graph instead of running only the entry node. A node whose
 * kind has a runner runs (throw = outcome `error`, else `ok`); a gate / hook kind passes `ok`; the edge map picks the next node
 * (`error` falls back to `fail`). A failed node does not stop the walk — the dispatch node behind a failed tick still runs (the
 * live retry-wait stall: a failed butler tick used to stop the scale-out with it) — and `failed` carries the first error so the
 * door still exits non-zero (the trigger's backoff ⊕ goal deadline see the failure).
 */
export async function runAgentBody(o: {
  readonly agentId: string; readonly stateRoot: string; readonly nowMs?: number;
  readonly body: { readonly entry: string; readonly terminal: readonly string[]; readonly nodes: ReadonlyArray<{ readonly node_id: string; readonly kind: string; readonly max_visits?: number }>; readonly edges: ReadonlyArray<{ readonly from: string; readonly map: Readonly<Record<string, string>> }> };
  readonly runners?: Readonly<Record<string, KindRunner>>;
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
      try {
        const r = await run({ stateRoot: o.stateRoot, agentId: o.agentId, ...(o.nowMs !== undefined ? { nowMs: o.nowMs } : {}) });
        outcome = r.outcome ?? 'ok';
        if (outcome === 'error') {
          const err = new Error(`${n.node_id}: ${r.text || 'runner returned error'}`);
          failed ??= err;
          runs.push({ node: n.node_id, kind: n.kind, outcome: 'error', summary: r.summary, text: r.text, error: err.message });
        } else runs.push({ node: n.node_id, kind: n.kind, outcome: 'ok', summary: r.summary, text: r.text });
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
