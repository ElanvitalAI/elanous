// MAIN-THREAD-BUDGET (대표 12-06 13:3x «메인 스레드는 무조건 보호 · 알아서 서브 스레드에 배치»). Umbrella: 내부 문서 `MAIN-THREAD-PROTECTION`.
//
// S: every loop agent / Elan tick is one graph run, and its heavy cmd node runs inline. 12-06 06h: guardian · judge-butler ·
//    train-manager · review-loop ticks were killed at their recipe hard cap (600 s / 300 s) 51 times — the work was lost and
//    the graph's single-flight slot was held for the whole cap.
// C: LOOP-AGENT-V4 already says «the main tick decides, heavy work is a separate run», but each body re-implemented it (or not).
// Q: how does any cmd node get main-thread protection from a YAML line, without per-agent TS?
// A: a command recipe declares `main_thread: { budget_ms, sub_timeout_ms }`. The runner waits at most budget_ms; past it the
//    still-running command is NOT killed — it becomes this node's sub-thread (its own process group, output to a receipt dir)
//    and the node reports outcome `offloaded` (unmapped → the `ok` edge). The next tick of the same graph·node adopts it:
//    finished → its result is consumed as that tick's result (with `start_next: true` the same tick also starts its own run) · still running → `offloaded` again (no duplicate spawn) ·
//    past sub_timeout_ms → the wrapper's own watchdog SIGKILLs its group (no tick needed · whole seconds) and the next tick
//    fails the node · gone without a receipt (crash / host restart) → `sub-lost` row, a fresh run starts. A per-node lock
//    (atomic mkdir) makes look → consume / spawn one owner; a pid whose start time cannot be proven is never signalled.
//
// 세 얼굴: 관측 = `<root>/graph-subthreads/ledger.jsonl` one row per verdict (inline-done · offloaded · still-running ·
//   consumed-late · sub-timeout · sub-lost · mainMs) — the KPI source for main-tick p95 / timeouts per hour · `debug.log
//   graph.main-thread` / 판단 근거 = the recipe's declared numbers only / 수복과 인계 = a lost sub-thread is re-run, a hung one is
//   bounded by sub_timeout_ms; placement on another host is the GUARDIAN door's next step (doc §5), not this module.
import { AsyncLocalStorage } from 'node:async_hooks';
import { killTree, needsShellMessage, runnerShell, spawnScript, treeOptions, type ProcessTreeDeps } from '../platform/process-tree.js';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { debug } from '../debug/log.js';
import { redactSecretText } from '../debug/secret-redaction.js';

export interface MainThreadSpec {
  readonly budgetMs: number; readonly subTimeoutMs: number;
  /** A tick that reads a late result also starts its own run (a slow recurring node then works on every tick, not on every second one). */
  readonly startNext?: boolean;
}

export type MainThreadVerdict = 'inline-done' | 'offloaded' | 'still-running' | 'consumed-late' | 'sub-timeout' | 'sub-lost';

export interface SubThreadMeta {
  readonly v: 1; readonly graphId: string; readonly nodeId: string; readonly runId: string;
  readonly pid: number; readonly pidStartedAtMs: number | null; readonly startedAt: string; readonly host: string;
  readonly subTimeoutMs: number;
}

export interface MainThreadDeps {
  readonly shellDeps?: ProcessTreeDeps;
  readonly now: () => number;
  readonly host: () => string;
  /** Process start time in ms, or null when the pid is not running (harness-stop psProcessStartMs). */
  readonly processStartMs: (pid: number) => number | null;
  readonly killGroup: (pid: number, signal: NodeJS.Signals) => void;
  readonly pollMs: number;
  readonly startToleranceMs: number;
}

type BashResult = { stdout: string; stderr: string; exitCode: number };
type BashOpts = { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number; signal?: AbortSignal };

const SAFE = (s: string): string => s.replace(/[^A-Za-z0-9._-]/gu, '_').slice(0, 120) || '_';

/** Parse a recipe's `main_thread:` mapping · undefined = absent · throws on a malformed one (loud, at graph load). */
export function parseMainThreadRecipe(raw: unknown, recipeId: string): { budget_ms: number; sub_timeout_ms: number; start_next?: boolean } | undefined {
  if (raw === undefined) return undefined;
  const bad = (): never => { throw new Error(`invalid recipe: ${recipeId}: main_thread is { budget_ms: int > 0, sub_timeout_ms: int ≥ budget_ms, start_next?: boolean }`); };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return bad();
  const m = raw as Record<string, unknown>;
  if (Object.keys(m).some((k) => k !== 'budget_ms' && k !== 'sub_timeout_ms' && k !== 'start_next')) return bad();
  if (m.start_next !== undefined && typeof m.start_next !== 'boolean') return bad();
  const b = m.budget_ms; const s = m.sub_timeout_ms;
  if (!Number.isSafeInteger(b) || (b as number) <= 0 || !Number.isSafeInteger(s) || (s as number) < (b as number)) return bad();
  return { budget_ms: b as number, sub_timeout_ms: s as number, ...(m.start_next === undefined ? {} : { start_next: m.start_next }) };
}

export function subThreadDir(root: string, graphId: string, nodeId: string): string {
  return join(root, 'graph-subthreads', SAFE(graphId), SAFE(nodeId));
}

export function subThreadLedgerPath(root: string): string { return join(root, 'graph-subthreads', 'ledger.jsonl'); }

function ledger(root: string, row: Record<string, unknown>): void {
  try {
    mkdirSync(join(root, 'graph-subthreads'), { recursive: true });
    appendFileSync(subThreadLedgerPath(root), `${JSON.stringify(row)}\n`);
  } catch (error) { debug.log('graph.main-thread', 'ledger-write-failed', { error: String(error) }, { level: 'warn' }); }
}

const readText = (p: string): string => { try { return readFileSync(p, 'utf8'); } catch { return ''; } };

function readMeta(dir: string): SubThreadMeta | null {
  try {
    const m = JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf8')) as SubThreadMeta;
    return m && m.v === 1 && Number.isSafeInteger(m.pid) && m.pid > 1 ? m : null;
  } catch { return null; }
}

function consume(dir: string, nextRoot?: string): BashResult {
  const code = Number.parseInt(readText(join(dir, 'exit')).trim(), 10);
  const result = { stdout: readText(join(dir, 'out')), stderr: readText(join(dir, 'err')), exitCode: Number.isFinite(code) ? code : 1 };
  rmSync(dir, { recursive: true, force: true });
  if (nextRoot) { try { rmdirSync(nextRoot); } catch { /* non-empty or gone */ } }
  return result;
}

/** LATE-FAILURE-KEEPS-ITS-WORDS (12-29): a judge round ended with «outcome fail», exit 0, and what it had said on stderr was thrown away with its
 *  folder. The verdict row keeps the last words of a command that failed. */
function lastWords(r: { stdout: string; stderr: string; exitCode?: number }): { words?: string } {
  if (r.exitCode === 0 && !/"outcome"\s*:\s*"fail"/u.test(r.stdout)) return {};
  const words = redactSecretText(r.stderr).trim().slice(-600); // not-policy: one ledger row stays small
  return words ? { words } : {};
}

function offloadedResult(verdict: 'offloaded' | 'still-running', meta: SubThreadMeta, ageMs: number, spec: MainThreadSpec): BashResult {
  return { stdout: `${JSON.stringify({ outcome: 'offloaded', mainThread: { verdict, pid: meta.pid, host: meta.host, sinceRunId: meta.runId,
    ageMs, budgetMs: spec.budgetMs, subTimeoutMs: spec.subTimeoutMs } })}\n`, stderr: '', exitCode: 0 };
}

// The sub-thread wrapper (the group leader): the real command's stdout/stderr go to files and its exit code is published by an
// atomic rename — a half-written receipt is never read. The hard cap is enforced HERE, not by a later tick: a watchdog in the
// same group writes the `timeout` marker and SIGKILLs the whole group at sub_timeout_ms, so no tick is needed for the bound.
// $1 body · $2 out · $3 err · $4 exit · $5 cap seconds · $6 onwards interpreter and command flags.
const WRAP = [
  '"${@:6}" "$1" >"$2" 2>"$3" & p=$!',
  // the watchdog's own sleep is killed with it (trap) — a finished command leaves no sleeper in the group
  '( sleep "$5" & s=$!; trap \'kill "$s" 2>/dev/null; exit 0\' TERM; wait "$s"; printf timeout >"$4.timeout"; kill -KILL -- -$$ ) & w=$!',
  'wait "$p"; c=$?; kill "$w" 2>/dev/null',
  'printf \'%s\' "$c" >"$4.tmp" && mv "$4.tmp" "$4"',
].join('\n');

/** A BashRun with main-thread protection for one graph·node. Pure of runner state: the runner passes ids, root and deps. */
export function mainThreadRunBash(o: {
  root: string; graphId: string; nodeId: string; runId: string; spec: MainThreadSpec; deps: MainThreadDeps;
}): (body: string, opts: BashOpts) => Promise<BashResult> {
  const { root, graphId, nodeId, runId, spec, deps } = o;
  const dir = subThreadDir(root, graphId, nodeId);
  const row = (verdict: MainThreadVerdict, extra: Record<string, unknown>): void => {
    const r = { at: new Date(deps.now()).toISOString(), graphId, nodeId, runId, verdict, budgetMs: spec.budgetMs, subTimeoutMs: spec.subTimeoutMs, ...extra };
    ledger(root, r);
    debug.log('graph.main-thread', verdict, r, { level: verdict === 'sub-timeout' || verdict === 'sub-lost' ? 'warn' : 'info' });
  };
  /** live = the recorded pid runs with the recorded start time · gone = it does not · unknown = no start time was recorded
   *  (identity cannot be proven — never adopted as «ours», never signalled). Another host's pid is unknown here. */
  const identity = (m: SubThreadMeta): 'live' | 'gone' | 'unknown' => {
    if (m.host !== deps.host()) return 'unknown';
    const started = deps.processStartMs(m.pid);
    if (started === null) return 'gone';
    if (m.pidStartedAtMs === null) return 'unknown';
    return Math.abs(started - m.pidStartedAtMs) <= deps.startToleranceMs ? 'live' : 'gone';
  };
  const lockDir = `${dir}.lock`;
  // One owner per graph·node from «look» to «consume / spawn»: the lock is an atomic mkdir; a lock older than the main budget
  // plus slack belongs to a runner that died mid-tick and is broken once.
  const acquire = (): void => {
    mkdirSync(join(dir, '..'), { recursive: true });
    for (let attempt = 0; attempt < 2; attempt++) {
      try { mkdirSync(lockDir); return; } catch { /* held */ }
      let age = 0; try { age = deps.now() - statSync(lockDir).mtimeMs; } catch { continue; }
      if (age <= spec.budgetMs + deps.pollMs * 50) break;
      rmSync(lockDir, { recursive: true, force: true });
    }
    throw new Error(`main-thread: sub-thread of ${graphId}/${nodeId} is owned by another runner`);
  };
  const release = (): void => { rmSync(lockDir, { recursive: true, force: true }); };
  /** Kill the group and wait until it is gone · false = still alive (the receipt dir is then kept — no second copy starts). */
  const killConfirmed = async (m: SubThreadMeta): Promise<boolean> => {
    deps.killGroup(m.pid, 'SIGKILL');
    for (let i = 0; i < 50; i++) {
      if (identity(m) === 'gone') return true;
      await new Promise((r) => setTimeout(r, deps.pollMs));
    }
    return false;
  };

  return async (body, opts) => {
    acquire();
    try { return await tick(body, opts); } finally { release(); }
  };

  async function tick(body: string, opts: BashOpts): Promise<BashResult> {
    const t0 = deps.now();
    const nextRoot = `${dir}.next`;
    const cleanupNextRoot = (): void => { try { rmdirSync(nextRoot); } catch { /* non-empty or gone */ } };
    // SUB-TIMEOUT-NO-LOST-TICK: the tick that finds a timed-out predecessor still starts its own command, then fails for the predecessor.
    // Failing alone cost two windows for one overrun (12-22: gate-desk, 5–9 of 30 passes an hour failed this way with 209 jobs queued).
    let overrun: Error | null = null;
    // SLOW-TICK-STARTS-NEXT: the same for a predecessor that finished late. Its result is this tick's result, and the next run is already under way
    // (12-23: the gate desk's passes take 40 to 80 s of a 30 s budget, so every second tick only read a result and placed no check).
    let late: BashResult | null = null;
    // 1. adopt what an earlier tick left behind
    const slots: string[] = [];
    if (existsSync(dir)) slots.push(dir);
    if (existsSync(nextRoot)) {
      for (const name of readdirSync(nextRoot).sort()) slots.push(join(nextRoot, name));
    }
    for (const slot of slots) {
      const meta = readMeta(slot);
      const ageMs = meta ? t0 - Date.parse(meta.startedAt) : t0 - statSync(slot).mtimeMs;
      const timedOut = (): Error => {
        const stderr = readText(join(slot, 'err'));
        rmSync(slot, { recursive: true, force: true });
        if (slot !== dir) cleanupNextRoot();
        row('sub-timeout', { mainMs: deps.now() - t0, pid: meta?.pid ?? null, ageMs, sinceRunId: meta?.runId ?? null, ...lastWords({ stdout: '', stderr }) });
        return Object.assign(new Error(`Command failed: sub-thread timed out after ${meta?.subTimeoutMs ?? spec.subTimeoutMs} ms`),
          { killed: true, signal: 'SIGKILL', code: null, stdout: '', stderr });
      };
      // the wrapper's watchdog hit the cap: whatever receipt exists is not a result
      if (existsSync(join(slot, 'exit.timeout'))) { overrun = timedOut(); break; }
      if (existsSync(join(slot, 'exit'))) {
        const r = consume(slot, slot !== dir ? nextRoot : undefined);
        row('consumed-late', { mainMs: deps.now() - t0, exitCode: r.exitCode, sinceRunId: meta?.runId ?? null, ageMs, ...lastWords(r) });
        late = { ...r, stderr: `${r.stderr}${r.stderr && !r.stderr.endsWith('\n') ? '\n' : ''}[main-thread] consumed the sub-thread result of run ${meta?.runId ?? '?'}\n` };
        if (!spec.startNext) return late;
        break;
      }
      const who = meta ? identity(meta) : 'gone';
      const overdue = ageMs > (meta?.subTimeoutMs ?? spec.subTimeoutMs);
      if (who === 'live') {
        if (!overdue) {
          if (spec.startNext) continue;
          row('still-running', { mainMs: deps.now() - t0, pid: meta!.pid, ageMs, sinceRunId: meta!.runId });
          return offloadedResult('still-running', meta!, ageMs, spec);
        }
        // the in-wrapper watchdog should have fired; it did not (clock jump · stopped process) — kill, confirm, then fail
        if (!(await killConfirmed(meta!))) throw new Error(`main-thread: overdue sub-thread ${meta!.pid} of ${graphId}/${nodeId} did not die — kept`);
        overrun = timedOut();
        break;
      }
      if (who === 'unknown' && !overdue) {
        // identity unprovable: never signal it and never start a second copy while it may still be working
        row('still-running', { mainMs: deps.now() - t0, pid: meta!.pid, ageMs, sinceRunId: meta!.runId, identity: 'unknown' });
        return offloadedResult('still-running', meta!, ageMs, spec);
      }
      if (who === 'unknown') throw timedOut(); // it may still be alive, so no second copy · past its cap — the wrapper's own watchdog bounds it; we only stop waiting
      rmSync(slot, { recursive: true, force: true });
      if (slot !== dir) cleanupNextRoot();
      row('sub-lost', { mainMs: deps.now() - t0, pid: meta?.pid ?? null, ageMs, sinceRunId: meta?.runId ?? null });
    }
    // A detached POSIX watchdog must outlive this tick. Never start an unbounded substitute.
    const shell = runnerShell('bash', deps.shellDeps);
    if (!shell.found) throw new Error(`${shell.reason}: ${needsShellMessage()}`);
    if (!treeOptions(deps.shellDeps).detached) throw new Error(`needs-sh: ${needsShellMessage('wrapper')}`);
    // 2. start it (use primary dir when free; otherwise a sibling slot so running predecessors keep their own receipt dir)
    let targetDir = dir;
    if (existsSync(dir)) {
      targetDir = join(nextRoot, `${t0}-${SAFE(runId)}`);
      for (let i = 1; existsSync(targetDir); i++) targetDir = join(nextRoot, `${t0}-${SAFE(runId)}-${i}`);
    }
    mkdirSync(targetDir, { recursive: true });
    const capSec = String(Math.max(1, Math.ceil(spec.subTimeoutMs / 1000)));
    const child = spawnScript(shell, WRAP, { cwd: opts.cwd, env: opts.env, stdio: 'ignore' }, deps.shellDeps,
      ['main-thread-sub', body, join(targetDir, 'out'), join(targetDir, 'err'), join(targetDir, 'exit'), capSec, shell.path, ...shell.args]);
    if (!child.pid) {
      rmSync(targetDir, { recursive: true, force: true });
      if (targetDir !== dir) cleanupNextRoot();
      throw new Error('main-thread: spawn failed');
    }
    const pid = child.pid;
    const meta: SubThreadMeta = { v: 1, graphId, nodeId, runId, pid, pidStartedAtMs: deps.processStartMs(pid), startedAt: new Date(t0).toISOString(),
      host: deps.host(), subTimeoutMs: spec.subTimeoutMs };
    writeFileSync(join(targetDir, 'meta.json'), `${JSON.stringify(meta)}\n`);
    let exited = false;
    child.on('exit', () => { exited = true; });
    child.unref();
    if (overrun || late) {
      row('offloaded', { mainMs: deps.now() - t0, pid });
      if (overrun) throw overrun;
      return late!;
    }
    // 3. wait on the main thread for at most budget_ms
    const aborted = (): boolean => opts.signal?.aborted === true;
    while (!exited && !existsSync(join(targetDir, 'exit')) && deps.now() - t0 < spec.budgetMs && !aborted()) {
      await new Promise((r) => setTimeout(r, deps.pollMs));
    }
    if (aborted()) {
      deps.killGroup(pid, 'SIGKILL');
      rmSync(targetDir, { recursive: true, force: true });
      if (targetDir !== dir) cleanupNextRoot();
      throw Object.assign(new Error('The operation was aborted'), { name: 'AbortError', code: 'ABORT_ERR' });
    }
    if (exited || existsSync(join(targetDir, 'exit'))) {
      // the wrapper renames the receipt before it exits; a short grace covers the exit-event-before-stat race
      for (let i = 0; i < 20 && !existsSync(join(targetDir, 'exit')); i++) await new Promise((r) => setTimeout(r, deps.pollMs));
      if (existsSync(join(targetDir, 'exit.timeout'))) {
        rmSync(targetDir, { recursive: true, force: true });
        if (targetDir !== dir) cleanupNextRoot();
        row('sub-timeout', { mainMs: deps.now() - t0, pid, ageMs: deps.now() - t0, sinceRunId: runId });
        throw Object.assign(new Error(`Command failed: sub-thread timed out after ${spec.subTimeoutMs} ms`), { killed: true, signal: 'SIGKILL', code: null, stdout: '', stderr: '' });
      }
      if (existsSync(join(targetDir, 'exit'))) {
        const r = consume(targetDir, targetDir !== dir ? nextRoot : undefined);
        row('inline-done', { mainMs: deps.now() - t0, exitCode: r.exitCode, ...lastWords(r) });
        return r;
      }
      rmSync(targetDir, { recursive: true, force: true });
      if (targetDir !== dir) cleanupNextRoot();
      row('sub-lost', { mainMs: deps.now() - t0, pid, ageMs: deps.now() - t0, sinceRunId: runId });
      throw new Error('main-thread: the command exited without a receipt');
    }
    const ageMs = deps.now() - t0;
    row('offloaded', { mainMs: ageMs, pid });
    return offloadedResult('offloaded', meta, ageMs, spec);
  }
}

const mainThreadDepsScope = new AsyncLocalStorage<Partial<MainThreadDeps>>();

export function withMainThreadDeps<T>(overrides: Partial<MainThreadDeps>, fn: () => T): T {
  return mainThreadDepsScope.run(overrides, fn);
}

export function liveMainThreadDeps(processStartMs: (pid: number) => number | null, startToleranceMs: number, shellDeps?: ProcessTreeDeps): MainThreadDeps {
  return {
    shellDeps,
    now: () => Date.now(),
    host: () => hostname(),
    processStartMs,
    killGroup: (pid, signal) => { try { killTree(pid, signal, shellDeps); } catch { /* already gone */ } },
    pollMs: 100, // not-policy: receipt poll cadence of the main-thread wait, not a tunable knob
    startToleranceMs,
    ...mainThreadDepsScope.getStore(),
  };
}
