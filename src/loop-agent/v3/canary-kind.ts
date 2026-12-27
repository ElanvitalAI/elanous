// LOOP-AGENT v3 executor kind `canary.check` — measure a build swap and roll it back when it regressed (RAIL-CANARY-AUTO-ROLLBACK ·
// 0.3.40 P0 · 대표 11-29 02:3x «등록이 아니라 당장 바로 시작»).
//
// S: three 11-28 night regressions (#40735 hands seat=null · GH mirror insteadOf origin · a seat's GitHub budget 300/300) rode
//    the 2-hourly rail into operations and stopped work 1–4 h each. Nothing measured the swap; the broken build stayed installed.
// C: a new supervisor is a plugin — an agent.yaml instance on a shared kind, no agent-specific TS (대표 11-28 08:4x). Any agent.yaml
//    whose body entry node is this kind gets this body (src/loop-agent/registry.ts registerKindBody); its probe pack is
//    graphs/policies/<agent.yaml canary.pack | id>.yaml and its numbers are its policies:.
// A: observe = the installed build (install.json) folded into <home>/canary.json ⊕ every probe of the pack read once (a candidate
//    regression inside the watch window is re-read confirm_reads times, confirm_gap_sec apart) · KPI = the age of an open confirmed
//    regression (canary_fail_to_rollback_minutes) · plan = kit decide → `rollback` (authority: executed · undo restore-build ·
//    1 per build sha · respect HOLD) or one hand-over `card` (limit · no-target · false-rollback) · actions = the doors:
//    `rollback` (the existing door `eln self-update --rollback` ⊕ the restart doors ⊕ one OP card with prev..new suspects) ·
//    `card` · `restore-build` (the undo — a person / the L0 asks for it, the plan never picks it).
//
// 세 얼굴: 관측 = <home>/canary.json (readings per probe per build · episodes · rollbacks · KPI) ⊕ the tick report / 판단 근거 = the
//          pack's fail_if per probe vs the previous build's reading (kit/canary judgeReading · isRegression) inside watch_window_min
//          / 수복과 인계 = rollback once per sha (journal row with its undo) → verify on the rolled-back build (verify_min) → a
//          probe that still fails = false rollback card; the same sha regressing again, an unknown rollback target and a refused
//          door are one card each to the L0 — never a second automatic move.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { BodyEnv } from '../registry.js';
import type { ActionResult, AgentBody, Observation, PlannedAction, Subject } from '../runtime.js';
import { agentHome } from '../memory.js';
import { pn } from '../policy-context.js';
import { readLoopThreads, threadBacklog, type LoopThreadsDecl, type ThreadStat } from '../../kit/loop-threads/index.js';
import {
  buildOf, canaryPolicy, cancelSupersededWorkerJobs, decide, enqueueCanaryWorkerJob, expand, expandArgv, extractValue, handoverCard, isRegression, judgeReading, judging, kpiOf, noteBuild, noteRollback, noteRollbackReversed, parseCanaryPack,
  parseProbeOverrides, preInstallStall, readCanaryState, rollbackCard, settleCanaryWorkerJob, unmeasuredOf, writeCanaryState,
  type BuildInfo, type CanaryPack, type CanaryPolicy, type CanaryState, type CanaryV4Telemetry, type CanaryWorkerAction, type CanaryWorkerJob, type Decision, type ProbeSpec, type RawRead, type Reading, type SuspectRow, type TemplateVars,
} from '../../kit/canary/index.js';

export const CANARY_KIND = 'canary.check';
const REPO = resolve(import.meta.dir, '../../..');

export interface RunResult { readonly code: number | null; readonly stdout: string; readonly stderr: string; readonly timedOut: boolean }
export interface CanaryWorkerDispatchResult {
  readonly status: 'done' | 'queued' | 'running' | 'held' | 'failed';
  readonly result?: ActionResult;
  readonly heldReason?: string;
}
export interface CanaryWorkerCollection {
  readonly id: string;
  readonly action: CanaryWorkerAction;
  readonly sha: string;
  readonly targetSha: string | null;
  readonly probes: readonly string[];
  readonly status: 'done' | 'held' | 'failed';
  readonly line: string;
  readonly heldReason?: string;
  readonly at?: string;
}
export interface CanaryWorkerPort {
  run(
    job: CanaryWorkerJob,
    ctx: { readonly now: Date; readonly remainingMs: number; readonly holdReason: string | null },
    exec: () => Promise<ActionResult>,
  ): Promise<CanaryWorkerDispatchResult> | CanaryWorkerDispatchResult;
  collect?(now: Date): Promise<readonly CanaryWorkerCollection[]> | readonly CanaryWorkerCollection[];
}
export interface CanaryDeps {
  /** The probe pack (throws when unreadable or refused — the runtime records observe-error, subject-lost after 3). */
  pack(): CanaryPack;
  /** An alternate YAML recovery policy scoped to this canary body. */
  readonly recoveryPolicyPath?: URL;
  /** install.json as parsed JSON · null = unreadable. */
  installRecord(path: string): unknown;
  run(argv: readonly string[], timeoutSec: number): RunResult;
  readFile(path: string): { text: string; mtimeMs: number } | null;
  sensor(name: string, args: Readonly<Record<string, string>>, now: Date): number | null;
  sleep(ms: number): Promise<void>;
  /** Squash PRs on main in (from, to] (git log --first-parent) · null = unreadable. */
  suspects(repo: string, from: string, to: string): SuspectRow[] | null;
  post(key: string, to: string, body: string, kind: string): number | string | null | false;
  /** The host's load line for the «측정 불가 — 부하?» card (absent = not shown). */
  load?(): string | null;
  /** RAIL-CANARY-ATTRIBUTION ④: the agent home's `probe-overrides.yaml` text (null = none) — expiring per-probe on_fail. */
  overrides?(): string | null;
  /** LOOP-V4-WAVE2-RAIL-CANARY: injectable clock (ms) for deterministic budget enforcement. */
  clock?(): number;
  /** LOOP-V4-WAVE2-RAIL-CANARY: this agent's `threads:` declaration (kit/loop-threads). */
  threads?(): LoopThreadsDecl | null;
  /** LOOP-V4-WAVE2-RAIL-CANARY: HOLD lookup for worker-level restart/rollback execution and settlement. */
  holdOn?(target: string, now: Date): string | null;
  /** LOOP-V4-WAVE2-RAIL-CANARY: worker port executing the regression confirmation and restart/rollback ladder. */
  worker?: CanaryWorkerPort;
  readonly vars: TemplateVars;
}

const tail = (r: RunResult): string => `${r.stderr}\n${r.stdout}`.trim().split('\n').filter(Boolean).slice(-2).join(' ⏎ ').slice(0, 160);
/** A door argv as a person types it (`{eln}` → eln). */
export const shownArgv = (argv: readonly string[]): string => argv.map(a => (a === '{eln}' ? 'eln' : a)).join(' ');
const exitLine = (r: RunResult, sec: number): string => (r.timedOut ? `timeout ${sec}s` : r.code === null ? 'no exit' : `exit ${r.code}`);

/** One read of one probe through the doors (no judgment). */
export function readProbe(p: ProbeSpec, deps: CanaryDeps, now: Date): RawRead {
  const r = p.read;
  if (r.kind === 'sensor') {
    let v: number | null;
    try { v = deps.sensor(r.sensor, r.args, now); } catch (e) { return { value: null, error: `sensor ${r.sensor}: ${e instanceof Error ? e.message : String(e)}` }; }
    return { value: v };
  }
  if (r.kind === 'file') {
    const path = expand(r.path, deps.vars, now);
    const f = deps.readFile(path);
    if (!f) return { value: null, error: `${path} unreadable` };
    const stale = r.maxAgeMin !== null && now.getTime() - f.mtimeMs > r.maxAgeMin * 60_000;
    let j: unknown;
    // Never fall back to an older row when the last ledger row is malformed.
    const text = r.format === 'jsonl-last' ? f.text.trimEnd().split('\n').at(-1) ?? '' : r.jsonlLast ? f.text.replace(/\n$/, '').split('\n').at(-1) ?? '' : f.text;
    try { j = JSON.parse(text) as unknown; } catch { return { value: null, error: `${path} not JSON` }; }
    return { value: extractValue(j, r.json, now.getTime(), r.format === 'jsonl-last'), ...(stale ? { stale: true } : {}) };
  }
  const argv = expandArgv(r.argv, deps.vars, now);
  const out = deps.run(argv, r.timeoutSec);
  // exit_nonzero: the exit status is the verdict (a timeout / no exit is still «측정 못 함»)
  if (p.failIf.exitNonzero && !out.timedOut && out.code !== null) return { value: out.code === 0 ? 1 : 0, text: `${out.stdout}\n${out.stderr}`.trim() };
  if (out.code !== 0) return { value: null, error: `${argv.slice(0, 4).join(' ')}: ${exitLine(out, r.timeoutSec)} · ${tail(out)}` };
  if (!r.json) return { value: 1, text: out.stdout };
  let j: unknown;
  try { j = JSON.parse(out.stdout) as unknown; } catch { return { value: null, error: `${argv.slice(0, 4).join(' ')}: stdout not JSON` }; }
  return { value: extractValue(j, r.json, now.getTime()) };
}

/** The pack name of an agent on this kind: agent.yaml `canary.pack`, else its id. */
export function packNameOf(id: string, defsRoot = join(REPO, 'graphs', 'loop-agents')): string {
  try {
    const doc = (require('yaml') as typeof import('yaml')).parse(readFileSync(join(defsRoot, id, 'agent.yaml'), 'utf8')) as { canary?: { pack?: unknown } } | null;
    const n = doc?.canary?.pack;
    return typeof n === 'string' && /^[a-z][a-z0-9-]{0,62}$/u.test(n) ? n : id;
  } catch { return id; }
}

export function createCanaryBody(env: BodyEnv, deps: CanaryDeps = liveCanaryDeps(env)): AgentBody {
  const home = agentHome(env.stateRoot, env.card.id);
  const clock = deps.clock ?? Date.now;
  let pack: CanaryPack | null = null; let policy: CanaryPolicy | null = null;
  let st: CanaryState = readCanaryState(home); let build: BuildInfo | null = null;
  let decision: Decision = { kind: 'none', why: 'not observed' }; let readingsNow: Record<string, Reading> = {};
  let cardOnly: Set<string> = new Set(); let overrideNote: string[] = [];
  let latestV4: CanaryV4Telemetry | undefined;
  let workerDeferredInObserve = false;
  let lastTickStartMs = 0;
  const holdHint = 'eln hold add --cells RAIL --owner OP --reason "<why>"';
  const undoLine = () => (pack ? shownArgv(pack.undo) : 'eln self-update --rollback');
  const kpiNow = (now: Date) => (policy ? kpiOf(st, policy, now) : { canary_fail_to_rollback_minutes: 0, false_rollbacks: 0 });
  const save = (now: Date, v4: CanaryV4Telemetry | undefined = latestV4) => {
    if (v4 !== undefined) latestV4 = v4;
    writeCanaryState(home, st, kpiNow(now), v4);
  };
  const budgetLeftMs = () => (policy ? Math.max(0, policy.tickBudgetSec * 1000 - (clock() - lastTickStartMs)) : 0);
  const hasBudget = (elapsedMs: number, sliceSec: number, reserveMs = 0) =>
    !policy || (budgetLeftMs() - reserveMs > policy.heavyFloorSec * 1000 && elapsedMs + reserveMs < sliceSec * 1000);
  const run = (argv: readonly string[], now: Date): RunResult => deps.run(expandArgv(argv, deps.vars, now), policy?.stepTimeoutSec ?? 120);

  const executeRestart = async (sha: string, probes: readonly string[], now: Date): Promise<ActionResult> => {
    if (!pack || !policy) return { ok: false, line: `${sha}: pack not loaded` };
    st.restarted = { ...(st.restarted ?? {}), [sha]: now.toISOString() };
    save(now);
    const restarts = pack.restart.map(s => { const r = run(s.argv, now); return `${s.id} ${r.code === 0 ? 'ok' : `${s.optional ? '건너뜀' : '실패'}(${exitLine(r, policy!.stepTimeoutSec)})`}`; });
    return { ok: true, line: `${sha} 재기동 ${restarts.join(' · ') || '문 없음'} — ${policy.restartSettleMin}분 뒤 ${probes.join(', ')} 재탐침`, undo: 'observe-only — 같은 빌드를 다시 띄웠을 뿐' };
  };

  const applyRollbackEffects = (from: string, to: string, probes: readonly string[], now: Date): ActionResult => {
    if (!pack || !policy) return { ok: false, line: `${from}: pack not loaded` };
    const failed = probes.map(id => ({ id, base: st.readings[to]?.[id], now: readingsNow[id] }));
    const swapAt = st.swapAt;
    const restartedAt = st.restarted?.[from] ?? null;
    const row = noteRollback(st, { kind: 'rollback', from, to, probes }, now);
    save(now);
    const restarts = pack.restart.map(s => { const r = run(s.argv, now); return `${s.id} ${r.code === 0 ? 'ok' : `${s.optional ? '건너뜀' : '실패'}(${exitLine(r, policy!.stepTimeoutSec)})`}`; });
    const sus = deps.suspects(expand(pack.suspectsRepo, deps.vars, now), to, from);
    const body = rollbackCard({ name: env.card.name, row, swapAt, failed, restarts, suspects: sus, suspectsMax: policy.suspectsMax, undo: undoLine(), holdHint, restartedAt });
    const id = deps.post(`rail-canary:rollback:${from}`, env.card.supervisor, body, 'request');
    return { ok: true, line: `${from} → ${to} 되돌림 · 재기동 ${restarts.join(' · ')} · OP 카드 ${id === false ? '실패' : id === null ? '이미' : `#${id}`}`,
      ...(typeof id === 'number' ? { ref: `msg:${id}` } : {}), undo: `${undoLine()} (새 빌드 ${from} 다시 설치)`, before: `installed ${from}`, after: `installed ${to}` };
  };

  const executeRollback = async (from: string, to: string, probes: readonly string[], now: Date): Promise<ActionResult> => {
    if (!pack || !policy) return { ok: false, line: `${from}: pack not loaded` };
    const before = buildOf(deps.installRecord(expand(pack.build.file, deps.vars, now)), pack.build);
    if (before?.sha !== from || before.previousSha !== to) return { ok: false, line: `RAIL@${from}: 설치 빌드가 이미 바뀌었다(${before?.sha ?? '?'} · previous ${before?.previousSha ?? '?'}) — 되돌림 문을 부르지 않는다` };
    const out = run(pack.rollback, now);
    const after = buildOf(deps.installRecord(expand(pack.build.file, deps.vars, now)), pack.build);
    if (out.code !== 0 || after?.sha !== to) {
      const line = `되돌림 실패 — ${exitLine(out, policy.stepTimeoutSec)} · 설치 빌드 ${after?.sha ?? '?'} (원한 것 ${to}) · ${tail(out)}`;
      const key = `refused:${from}`;
      if (!st.carded.includes(key)) {
        const id = deps.post(`rail-canary:${key}`, env.card.supervisor, `[${env.card.name} → OP · 되돌림 문 실패] 빌드 ${from} 회귀(${probes.join(', ')}) — ${line}\n  손으로: eln self-update --rollback · 상태: eln loop agent ${env.card.id} status`, 'request');
        if (id !== false) { st.carded.push(key); save(now); }
      }
      return { ok: false, line };
    }
    return applyRollbackEffects(from, to, probes, now);
  };

  const observe = async (ctx: { now: Date }): Promise<Observation> => {
    const now = ctx.now; const nowIso = now.toISOString();
    lastTickStartMs = clock();
    workerDeferredInObserve = false;
    pack = deps.pack(); policy = canaryPolicy(pn);
    st = readCanaryState(home);
    build = buildOf(deps.installRecord(expand(pack.build.file, deps.vars, now)), pack.build);
    if (!build) { decision = { kind: 'none', why: 'install.json unreadable' }; return { kpi: null, subjects: [], facts: [`설치 빌드 모름 — ${expand(pack.build.file, deps.vars, now)} 를 못 읽었다`] }; }

    // Settle any worker jobs that finished between ticks BEFORE noting builds/evaluating probes.
    const collectStartMs = clock();
    let ladderDone = 0;
    let ladderDeferred = 0;
    if (deps.worker?.collect) {
      const settled = await deps.worker.collect(now);
      for (const item of settled) {
        const holdTarget = item.action === 'rollback' ? `RAIL@${item.sha}` : `RAIL-RESTART@${item.sha}`;
        const held = (item.action === 'restart' || item.action === 'rollback') ? (deps.holdOn?.(holdTarget, now) ?? null) : null;
        if (held) {
          settleCanaryWorkerJob(st, item.id, { status: 'held', heldReason: held, resultLine: `HOLD ${held}` }, now);
          continue;
        }
        if (item.status === 'held') {
          settleCanaryWorkerJob(st, item.id, { status: 'held', ...(item.heldReason ? { heldReason: item.heldReason } : {}), resultLine: item.line }, now);
          continue;
        }
        if (item.status === 'failed') {
          settleCanaryWorkerJob(st, item.id, { status: 'failed', resultLine: item.line, incrementAttempt: true }, now);
          continue;
        }
        if (item.action === 'restart' && item.sha === build.sha) {
          st.restarted = { ...(st.restarted ?? {}), [item.sha]: item.at ?? nowIso };
          settleCanaryWorkerJob(st, item.id, { status: 'done', resultLine: item.line, incrementAttempt: true }, now);
          ladderDone += 1;
        } else if (item.action === 'rollback' && item.targetSha) {
          const lastRb = st.rollbacks[st.rollbacks.length - 1];
          const reversed = lastRb?.from === item.sha && lastRb.verdict === 'reversed';
          if (reversed) {
            settleCanaryWorkerJob(st, item.id, { status: 'cancelled', resultLine: 'rollback verdict reversed — worker result skipped' }, now);
          } else if (build.sha === item.targetSha && st.sha === item.sha) {
            applyRollbackEffects(item.sha, item.targetSha, item.probes, now);
            settleCanaryWorkerJob(st, item.id, { status: 'done', resultLine: item.line, incrementAttempt: true }, now);
            ladderDone += 1;
          } else {
            settleCanaryWorkerJob(st, item.id, { status: 'cancelled', resultLine: `build moved to ${build.sha}` }, now);
          }
        } else if (item.action === 'restore-build') {
          noteRollbackReversed(st, now, item.line);
          settleCanaryWorkerJob(st, item.id, { status: 'done', resultLine: item.line, incrementAttempt: true }, now);
          ladderDone += 1;
        }
      }
    }
    const collectMs = Math.max(0, clock() - collectStartMs);

    const swap = noteBuild(st, build, now);
    if (swap === 'swap') cancelSupersededWorkerJobs(st, build.sha, now, `superseded by build ${build.sha}`);
    const watching = judging(st, policy, now);
    // ④ card-only probes: the pack's on_fail ⊕ the agent home's expiring overrides (an expired row is ignored and listed)
    const ov = parseProbeOverrides(deps.overrides?.() ?? null, now);
    cardOnly = new Set([...pack.probes.filter(p => p.onFail === 'card').map(p => p.id), ...Object.entries(ov.active).filter(([, o]) => o.onFail === 'card').map(([id]) => id)]);
    for (const [id, o] of Object.entries(ov.active)) if (o.onFail === 'rollback') cardOnly.delete(id);
    overrideNote = [...Object.entries(ov.active).map(([id, o]) => `${id} → ${o.onFail} ~${o.until} (${o.why})`), ...ov.ignored.map(x => `무시: ${x}`)];
    const base = (st.prevSha ? st.readings[st.prevSha] : undefined) ?? {};
    readingsNow = {};
    const regressed: string[] = [];
    const observeStartMs = clock();
    let observeDone = 0;
    let observeDeferred = 0;
    for (const p of pack.probes) {
      let r = judgeReading(p, readProbe(p, deps, now), base[p.id], nowIso);
      observeDone += 1;
      // a read that failed (timeout · exit ≠ 0) is «측정 못 함» — re-read inside the window before it counts as unmeasured, within observe budget
      for (let i = 0; watching && r.unmeasured === true && i < policy.unmeasuredRetries; i++) {
        if (!hasBudget(clock() - observeStartMs, policy.threadObserveBudgetSec, policy.confirmGapSec * 1000)) {
          observeDeferred += 1;
          enqueueCanaryWorkerJob(st, { action: 'confirm-unmeasured', sha: st.sha!, targetSha: st.prevSha, probes: [p.id], why: 'observe thread budget exhausted — deferred to worker' }, now);
          break;
        }
        await deps.sleep(policy.confirmGapSec * 1000);
        r = judgeReading(p, readProbe(p, deps, now), base[p.id], nowIso);
        observeDone += 1;
      }
      // a candidate regression inside the window is confirmed by re-reads (bounded by observe budget)
      for (let i = 1; watching && isRegression(r, base[p.id]) && i < policy.confirmReads; i++) {
        if (!hasBudget(clock() - observeStartMs, policy.threadObserveBudgetSec, policy.confirmGapSec * 1000)) {
          observeDeferred += 1;
          enqueueCanaryWorkerJob(st, { action: 'confirm-regression', sha: st.sha!, targetSha: st.prevSha, probes: [p.id], why: 'confirm retries deferred to worker inside decision budget' }, now);
          break;
        }
        await deps.sleep(policy.confirmGapSec * 1000);
        r = judgeReading(p, readProbe(p, deps, now), base[p.id], nowIso);
        observeDone += 1;
      }
      // ① attribution: an age probe whose stall began before the install is the previous build's (or the host's) — not a regression
      const pre = preInstallStall(p, r, st.swapAt, now.getTime());
      if (pre) r = { ok: null, value: r.value, detail: `${r.detail} · 설치(${pre.swapAt.slice(11, 16)}Z) 전부터 멈춤(${pre.since.slice(11, 16)}Z) — 새 판 탓 아님`, at: r.at };
      readingsNow[p.id] = r;
      if (watching && isRegression(r, base[p.id])) regressed.push(p.id);
    }
    const observeUsedSec = Math.round((clock() - observeStartMs) / 100) / 10;
    st.readings[st.sha!] = { ...(st.readings[st.sha!] ?? {}), ...readingsNow };
    decision = await decide(st, build, regressed, readingsNow, policy, now, watching ? unmeasuredOf(pack.probes, readingsNow, base) : [], cardOnly, deps.recoveryPolicyPath);

    // Dispatch regression/rollback ladder through the worker port if an async worker handles execution or tick budget is spent.
    const ladderDispatchStartMs = clock();
    if (decision.kind === 'restart' || decision.kind === 'rollback') {
      const d = decision;
      const action: CanaryWorkerAction = d.kind;
      const sha = d.kind === 'rollback' ? d.from : d.sha;
      const targetSha = d.kind === 'rollback' ? d.to : null;
      const holdTarget = d.kind === 'rollback' ? `RAIL@${sha}` : `RAIL-RESTART@${sha}`;
      const holdReason = deps.holdOn?.(holdTarget, now) ?? null;
      const job = enqueueCanaryWorkerJob(st, { action, sha, targetSha, probes: d.probes, why: `ladder ${action} ${sha}` }, now);
      if (job.status === 'running') {
        workerDeferredInObserve = true;
        ladderDeferred += 1;
      } else if (holdReason) {
        settleCanaryWorkerJob(st, job.id, { status: 'held', heldReason: holdReason, resultLine: `HOLD ${holdReason}` }, now);
      } else if (!hasBudget(collectMs + (clock() - ladderDispatchStartMs), policy.threadLadderBudgetSec)) {
        workerDeferredInObserve = true;
        ladderDeferred += 1;
        settleCanaryWorkerJob(st, job.id, { status: 'queued', resultLine: 'tick budget exhausted — deferred to next tick / worker' }, now);
      } else if (deps.worker) {
        const res = await deps.worker.run(job, { now, remainingMs: budgetLeftMs(), holdReason: null }, () =>
          action === 'rollback' ? executeRollback(sha, targetSha!, d.probes, now) : executeRestart(sha, d.probes, now));
        if (res.status === 'queued' || res.status === 'running') {
          workerDeferredInObserve = true;
          ladderDeferred += 1;
          settleCanaryWorkerJob(st, job.id, { status: res.status, resultLine: `dispatched to worker (${res.status})`, incrementAttempt: true }, now);
        } else if (res.status === 'held') {
          workerDeferredInObserve = true;
          ladderDeferred += 1;
          settleCanaryWorkerJob(st, job.id, { status: 'held', ...(res.heldReason ? { heldReason: res.heldReason } : {}), resultLine: res.heldReason ?? 'held' }, now);
        } else if (res.status === 'failed') {
          settleCanaryWorkerJob(st, job.id, { status: 'failed', resultLine: res.result?.line ?? 'worker failed', incrementAttempt: true }, now);
        }
      }
    }

    const ladderUsedSec = Math.round((collectMs + (clock() - ladderDispatchStartMs)) / 100) / 10;
    const totalUsedSec = Math.round((clock() - lastTickStartMs) / 100) / 10;
    const lastRb = st.rollbacks[st.rollbacks.length - 1];
    const verifying = st.origin === 'rollback' && lastRb?.verdict === 'pending';
    const umDates = Object.values(st.unmeasured ?? {}).map(d => Date.parse(d)).filter(Number.isFinite);
    const observeLagMin = umDates.length
      ? Math.max(0, Math.round((now.getTime() - Math.min(...umDates)) / 6_000) / 10)
      : verifying ? Math.max(0, Math.round((now.getTime() - Date.parse(lastRb!.at)) / 6_000) / 10) : 0;
    const openWorkerJobs = (st.worker?.jobs ?? []).filter(j => j.status === 'queued' || j.status === 'running' || j.status === 'held');
    const doneWorkerJobs = (st.worker?.jobs ?? []).filter(j => j.status === 'done');
    const queuedDates = openWorkerJobs.map(j => Date.parse(j.queuedAt)).filter(Number.isFinite);
    const ladderLagMin = st.failSince
      ? Math.max(0, Math.round((now.getTime() - Date.parse(st.failSince)) / 6_000) / 10)
      : queuedDates.length ? Math.max(0, Math.round((now.getTime() - Math.min(...queuedDates)) / 6_000) / 10) : 0;

    const threadStats: ThreadStat[] = [
      { id: 'observe', usedSec: observeUsedSec, budgetSec: policy.threadObserveBudgetSec, lagMin: observeLagMin, done: observeDone, deferred: observeDeferred },
      { id: 'ladder', usedSec: ladderUsedSec, budgetSec: policy.threadLadderBudgetSec, lagMin: ladderLagMin, done: ladderDone + doneWorkerJobs.length, deferred: ladderDeferred + openWorkerJobs.length },
    ];
    const decl = deps.threads?.() ?? null;
    const backlog = decl ? threadBacklog(env.card.id, decl, threadStats, st.threadOver ?? {}) : { next: st.threadOver ?? {}, incidents: [], over: [] as string[] };
    st.threadOver = backlog.next;

    const v4: CanaryV4Telemetry = {
      budget: { limitSec: policy.tickBudgetSec, usedSec: totalUsedSec, deferred: observeDeferred + ladderDeferred },
      threads: threadStats.map(t => ({ ...t, over: backlog.next[t.id] ?? 0 })),
      threadKpi: { observeLagMin, ladderLagMin, workerJobsOpen: openWorkerJobs.length, workerJobsDone: doneWorkerJobs.length },
    };
    save(now, v4);
    const k = kpiNow(now);
    const subjects: Subject[] = (decision.kind === 'none' ? [] : decision.probes)
      .map(id => ({ id, kind: decision.kind, summary: `${id}: 이전 ${base[id]?.detail ?? '?'} → 지금 ${readingsNow[id]?.detail ?? '?'}`.slice(0, 240) }));
    const unknown = pack.probes.filter(p => readingsNow[p.id]?.ok === null).map(p => p.id);
    const facts = [
      `빌드 ${st.sha}${st.prevSha ? ` (이전 ${st.prevSha})` : ''} · ${swap === 'swap' ? '방금 교체' : st.origin} · 감시 창 ${watching ? '안' : '밖'} · 판정 ${decision.kind}${decision.kind === 'none' ? ` (${decision.why})` : ''}`,
      `탐침 ${pack.probes.map(p => `${p.id} ${readingsNow[p.id]?.ok === true ? 'ok' : readingsNow[p.id]?.ok === false ? `✗ ${readingsNow[p.id]!.detail}` : '?'}`).join(' · ')}`.slice(0, 400),
      `되돌림 ${st.rollbacks.length} · 거짓 되돌림 ${k.false_rollbacks} · 마지막 실패→되돌림 ${st.lastFailToRollbackMin ?? '—'}분${unknown.length ? ` · 모름 ${unknown.join(',')}` : ''}`,
      `틱 예산 ${totalUsedSec}/${policy.tickBudgetSec}s · 미룸 ${observeDeferred + ladderDeferred} · 쓰레드 observe ${observeUsedSec}s(지연 ${observeLagMin}분) · ladder ${ladderUsedSec}s(지연 ${ladderLagMin}분 · 워커 대기 ${openWorkerJobs.length}/완료 ${doneWorkerJobs.length})${backlog.over.length ? ` · 목표 넘김 ${backlog.over.join(',')}` : ''}`,
      ...(overrideNote.length ? [`탐침 덮어쓰기: ${overrideNote.join(' · ')}`.slice(0, 400)] : []),
    ];
    // no outcome patterns: one decision per episode (limit · verdict) is the memory — a per-tick lesson candidate would be L0 noise
    return { kpi: k.canary_fail_to_rollback_minutes, subjects, facts, ...(backlog.incidents.length ? { incidents: backlog.incidents } : {}) };
  };

  const plan: AgentBody['plan'] = (): PlannedAction[] => {
    const d = decision;
    if (workerDeferredInObserve) return [];
    if (d.kind === 'rollback') return [{ action: 'rollback', target: `RAIL@${d.from}`, why: `${d.probes.join(', ')} 회귀 (교체 후 감시 창 · 이전 빌드 ${d.to} 에선 통과 · 재기동 뒤에도 빨강)` }];
    if (d.kind === 'restart') return [{ action: 'restart', target: `RAIL-RESTART@${d.sha}`, why: `${d.probes.join(', ')} 회귀 — 되돌리기 전에 재기동 한 번 ⊕ 재탐침(사다리)` }];
    if (d.kind === 'none') return [];
    const sha = d.kind === 'false-rollback' ? d.row.from : d.sha;
    const key = `${d.kind}:${sha}`;
    return st.carded.includes(key) ? [] : [{ action: 'card', target: key, why: d.kind === 'false-rollback' ? '되돌림 뒤에도 같은 탐침 실패' : d.why }];
    // (kind 'unmeasured' = a probe the window never measured → a card, never a rollback)
  };

  const actions: AgentBody['actions'] = {
    rollback: {
      describe: '회귀한 설치 빌드를 이전 빌드로 되돌린다 — 기존 문 `eln self-update --rollback`(current ↔ previous) ⊕ 재기동 문(els · nexus) ⊕ OP 카드(prev..new 용의자) · 빌드당 1회 · HOLD 존중 · 되돌리기 = restore-build',
      async run(target, ctx): Promise<ActionResult> {
        const d = decision; const now = ctx.now;
        if (d.kind !== 'rollback' || target !== `RAIL@${d.from}` || !pack || !policy) return { ok: false, line: `${target}: 방금 판정의 되돌림 대상이 아니다` };
        const job = enqueueCanaryWorkerJob(st, { action: 'rollback', sha: d.from, targetSha: d.to, probes: d.probes, why: target }, now);
        const r = await executeRollback(d.from, d.to, d.probes, now);
        settleCanaryWorkerJob(st, job.id, { status: r.ok ? 'done' : 'failed', resultLine: r.line, incrementAttempt: true }, now);
        save(now);
        return r;
      },
    },
    card: {
      describe: '자동으로 못 하는 경우 OP 에 카드 한 장 — 같은 빌드 두 번째 회귀(한도) · 이전 빌드가 지켜본 건강한 빌드가 아님 · 되돌림 뒤에도 같은 실패(거짓 되돌림) · 감시 창 끝까지 측정 못 함(부하?) — 되돌릴 것 없음(카드)',
      async run(target, ctx): Promise<ActionResult> {
        const d = decision;
        if (d.kind === 'none' || d.kind === 'rollback' || d.kind === 'restart' || target !== `${d.kind}:${d.kind === 'false-rollback' ? d.row.from : d.sha}` || !policy) return { ok: false, line: `${target}: 방금 판정의 카드가 아니다` };
        const sus = d.kind === 'false-rollback' || d.kind === 'unmeasured' || !st.prevSha || !pack ? null : deps.suspects(expand(pack.suspectsRepo, deps.vars, ctx.now), st.prevSha, d.sha);
        const load = d.kind === 'unmeasured' ? deps.load?.() ?? null : null;
        const body = handoverCard({ name: env.card.name, d, readings: readingsNow, undo: undoLine(), suspects: sus, prev: d.kind === 'false-rollback' ? null : st.prevSha, suspectsMax: policy.suspectsMax, ...(load ? { load } : {}) });
        const id = deps.post(`rail-canary:${target}`, env.card.supervisor, body, 'request');
        if (id === false) return { ok: false, line: `${env.card.supervisor} 우편 실패` };
        st.carded.push(target); save(ctx.now);
        return { ok: true, line: `${env.card.supervisor} 카드 ${id === null ? '이미 있음' : `#${id}`}`, ...(typeof id === 'number' ? { ref: `msg:${id}` } : {}), undo: '없음 — 카드 한 장' };
      },
    },
    // RAIL-CANARY-ATTRIBUTION ② — the first rung: restart the doors (els · nexus) once for the regressed build, then the next ticks
    // re-probe after restart_settle_min; only a regression that survives the restart is rolled back. The mark is written BEFORE
    // the doors run (the nexus door may end this very tick).
    restart: {
      describe: '되돌리기 전 첫 단 — 회귀한 빌드에 재기동 문(els · nexus)을 한 번 돌리고, restart_settle_min 뒤 재탐침에도 빨강일 때만 되돌린다 · 빌드당 1회 · 되돌릴 것 없음(같은 빌드 재시작)',
      async run(target, ctx): Promise<ActionResult> {
        const d = decision; const now = ctx.now;
        if (d.kind !== 'restart' || target !== `RAIL-RESTART@${d.sha}` || !pack || !policy) return { ok: false, line: `${target}: 방금 판정의 재기동 대상이 아니다` };
        const job = enqueueCanaryWorkerJob(st, { action: 'restart', sha: d.sha, targetSha: null, probes: d.probes, why: target }, now);
        const r = await executeRestart(d.sha, d.probes, now);
        settleCanaryWorkerJob(st, job.id, { status: r.ok ? 'done' : 'failed', resultLine: r.line, incrementAttempt: true }, now);
        save(now);
        return r;
      },
    },
    'restore-build': {
      describe: '되돌림 취소 — 되돌리기 전 새 빌드를 다시 설치한다(같은 문: current ↔ previous). 사람·L0 가 부탁할 때만 · 계획은 고르지 않는다',
      async run(_target, ctx): Promise<ActionResult> {
        if (!pack) pack = deps.pack();
        const last = st.rollbacks[st.rollbacks.length - 1];
        if (!last || st.sha !== last.to) return { ok: false, line: '지금 설치본이 마지막 되돌림의 결과가 아니다 — 취소할 되돌림 없음' };
        const job = enqueueCanaryWorkerJob(st, { action: 'restore-build', sha: last.from, targetSha: last.to, probes: last.probes, why: 'reverse rollback verdict' }, ctx.now);
        const out = run(pack.undo, ctx.now);
        const after = buildOf(deps.installRecord(expand(pack.build.file, deps.vars, ctx.now)), pack.build);
        if (out.code !== 0 || after?.sha !== last.from) {
          const line = `다시 설치 실패 — ${tail(out)} · 설치 빌드 ${after?.sha ?? '?'}`;
          settleCanaryWorkerJob(st, job.id, { status: 'failed', resultLine: line, incrementAttempt: true }, ctx.now);
          save(ctx.now);
          return { ok: false, line };
        }
        noteRollbackReversed(st, ctx.now, `restore-build ${last.to} -> ${last.from}`);
        const line = `${last.to} → ${last.from} 다시 설치 (되돌림 취소 · 같은 빌드 자동 되돌림은 한도로 막힘)`;
        settleCanaryWorkerJob(st, job.id, { status: 'done', resultLine: line, incrementAttempt: true }, ctx.now);
        save(ctx.now);
        return { ok: true, line, undo: shownArgv(pack.rollback) };
      },
    },
  };
  return { observe, plan, actions };
}

// ── live doors (the existing ones) ──────────────────────────────────────────────────────────────────────────────────
export function liveCanaryDeps(env: BodyEnv): CanaryDeps {
  const { defaultInstallRoot } = require('../../cli/self-update.js') as typeof import('../../cli/self-update.js');
  const { defaultHqRoot } = require('../../op-world/op-world.js') as typeof import('../../op-world/op-world.js');
  const vars: TemplateVars = {
    stateRoot: env.stateRoot, installRoot: defaultInstallRoot(), hqRepo: join(defaultHqRoot(), 'repo.git'),
    uid: String(typeof process.getuid === 'function' ? process.getuid() : 501),
    // this build's own CLI (the package the trigger runs): `{eln}` in an argv
    eln: [process.execPath, join(REPO, 'bin', 'elanous.mjs')],
  };
  const run = (argv: readonly string[], timeoutSec: number): RunResult => {
    const [cmd, ...args] = argv;
    // RAIL-ACTOR-LEDGER: the pack's doors (`eln self-update --rollback` · undo) are rail-ledger requests — this agent is their actor.
    const out = spawnSync(cmd!, args, { encoding: 'utf8', timeout: timeoutSec * 1000, env: { ...process.env, NO_COLOR: '1', ELANOUS_ACTOR: env.card.address, ELANOUS_WHY: `${env.card.address} canary door (${args.slice(-3).join(' ')})`.slice(0, 200) } });
    return { code: out.status, stdout: out.stdout ?? '', stderr: out.stderr ?? (out.error ? String(out.error.message) : ''), timedOut: (out.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT' };
  };
  return {
    pack() {
      const name = packNameOf(env.card.id);
      const p = join(REPO, 'graphs', 'policies', `${name}.yaml`);
      const r = parseCanaryPack(readFileSync(p, 'utf8'));
      if (!r.pack) throw new Error(`probe pack ${name} refused: ${r.errors.slice(0, 3).join(' · ')}`);
      return r.pack;
    },
    installRecord(path) { try { return JSON.parse(readFileSync(path, 'utf8')) as unknown; } catch { return null; } },
    run,
    readFile(path) { try { return existsSync(path) ? { text: readFileSync(path, 'utf8'), mtimeMs: statSync(path).mtimeMs } : null; } catch { return null; } },
    sensor(name, args, now) {
      if (name !== 'gh-graphql-used-pct') throw new Error(`unknown sensor ${name}`);
      const gov = require('../../kit/gh-governor/index.js') as typeof import('../../kit/gh-governor/index.js');
      const policy = gov.liveGhGovernorPolicy(); if (!policy) return null;
      const seat = (args.seat ?? 'OP').toUpperCase();
      const used = gov.graphqlUsedLastHour({ stateRoot: env.stateRoot, now: () => now.getTime() }, seat);
      const budget = gov.seatBudget(policy, seat);
      return budget > 0 ? Math.round((used / budget) * 100) : null;
    },
    sleep: ms => new Promise(r => setTimeout(r, ms)),
    suspects(repo, from, to) {
      if (!existsSync(repo)) return null;
      run(['git', '-C', repo, 'fetch', '-q', 'origin', 'main'], 60); // Source: one fetch so both builds' commits are known (rail-watch does the same).
      const out = run(['git', '-C', repo, 'log', '--first-parent', '--format=%H%x09%s', `${from}..${to}`], 30);
      if (out.code !== 0) return null;
      return (require('../../land-graph/rail-watch.js') as typeof import('../../land-graph/rail-watch.js')).parseSuspects(out.stdout);
    },
    load() {
      const { availableParallelism, loadavg } = require('node:os') as typeof import('node:os');
      const [l1, l5] = loadavg();
      return `부하 ${(l1 ?? 0).toFixed(0)}/${(l5 ?? 0).toFixed(0)} (1분/5분 · 코어 ${availableParallelism()})`;
    },
    clock: Date.now,
    threads: () => { try { return readLoopThreads(env.card.id, join(REPO, 'graphs', 'loop-agents')); } catch { return null; } },
    holdOn(target, now) {
      const hl = require('../../hold-ledger/hold-ledger.js') as typeof import('../../hold-ledger/hold-ledger.js');
      const h = hl.holdOverTarget(hl.readHolds(env.stateRoot, now), target, now);
      return h ? `${h.id} (${h.owner} · ${h.cells.join(',')} · ~${h.expiresAt.slice(11, 16)}Z)` : null;
    },
    post: (key, to, body, kind) => (require('../live.js') as typeof import('../live.js')).livePostResult(env.stateRoot, env.card, env.card.id)(key, to, body, kind),
    overrides() { try { const p = join(agentHome(env.stateRoot, env.card.id), 'probe-overrides.yaml'); return existsSync(p) ? readFileSync(p, 'utf8') : null; } catch { return null; } },
    vars,
  };
}
