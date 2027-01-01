/**
 * HOST-SCHEDULE-RUN-RECIPE — the one `cmd:host-schedule-run` recipe body every moved crontab line runs through
 * (내부 문서 `HOST-SCHEDULE-INTERNAL` §4 · the recipes.yaml `--apply` writes beside the moved triggers). Generic: a shell command
 * line from the node input, run the way cron ran it — no per-job TS, no new agent.
 *
 * Node input (the trigger YAML's `run` node · written by `eln schedule migrate --to-triggers --apply`):
 *   command      the payload (today's crontab command with its per-line `hq-fence` taken off). Templates: {home} · {runtimeRoot}
 *                (the package running this graph) · {stateRoot} · {seatState} · {installRoot} · {window} · {date}.
 *   cwd          working directory (default {home} — cron's HOME)
 *   env          extra environment (string → string)
 *   timeout_sec  the process group is stopped past this (SIGTERM, then SIGKILL after 5 s)
 *   stamp        goal file touched when the command exits successfully — the trigger's file-mtime goal
 *   log          file that gets one header line per run ⊕ the command's unredirected stdout/stderr
 *
 * Output (one JSON line the runner routes on · also one row in {stateRoot}/loops/host-schedule/runs.jsonl):
 *   ok     exit 0
 *   fail   exited non-zero or was terminated by a signal — no stamp
 *   error  did not run to the end (timeout · spawn error · bad input) — no stamp → the registry's goal check pages the owner
 *
 * 세 얼굴: 관측 = runs.jsonl row (graph · run · window · exit · ms · tails) ⊕ the graph run's node output ⊕ `loops.host-schedule`
 *          log line / 판단 근거 = the node input (command · timeout) / 수복과 인계 = timeout stops the whole process group;
 *          `error` leaves the goal unmet → trigger registry retry/exception card to the owner (loop.owner).
 */
import { killTree, needsShellMessage, runnerShell, spawnScript, treeOptions, type ProcessTreeDeps } from '../platform/process-tree.js';
import { appendFileSync, existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { expandTemplate, type TriggerRunInput } from './trigger-registry.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { stateDirSourceForChild } from '../instance/state-dir-source.js';
import { DEFAULT_SEAT_STATE_SEGMENTS } from '../kit/resource-facts/defaults.js';
import { childFailureWhy } from '../graph-runner/failure-reason.js';
import { triggerDeclDefaults } from './trigger-declaration-policy.js';

export interface HostScheduleRunInput {
  command: string;
  cwd?: string;
  env?: Record<string, string>;
  timeoutSec: number;
  stamp?: string;
  log?: string;
}

export interface HostScheduleRunResult {
  outcome: 'ok' | 'fail' | 'error';
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  durationMs: number;
  stdoutTail: string;
  stderrTail: string;
  error?: string;
  reason?: string;
}

const TAIL = 2_000; // not-policy: bytes of stdout/stderr kept in the result row (the full text goes to the log file)
const KILL_GRACE_MS = 5_000; // not-policy: SIGTERM → SIGKILL grace, same protocol as the graph runner's NODE_KILL_GRACE_MS

/** Pure: the node input → a checked run input (throws on a bad shape — no silent default for the command). */
export function parseRunInput(raw: unknown): HostScheduleRunInput {
  const o = (raw ?? {}) as Record<string, unknown>;
  if (typeof o.command !== 'string' || !o.command.trim()) throw new Error('host-schedule-run: input.command must be a non-empty string');
  const timeout = o.timeout_sec === undefined ? 3600 : o.timeout_sec;
  if (typeof timeout !== 'number' || !Number.isFinite(timeout) || timeout <= 0) throw new Error('host-schedule-run: input.timeout_sec must be positive seconds');
  if (o.env !== undefined && (!o.env || typeof o.env !== 'object' || Array.isArray(o.env) || !Object.values(o.env).every(v => typeof v === 'string')))
    throw new Error('host-schedule-run: input.env must map names to strings');
  for (const k of ['cwd', 'stamp', 'log'] as const) if (o[k] !== undefined && (typeof o[k] !== 'string' || !(o[k] as string).trim())) throw new Error(`host-schedule-run: input.${k} must be a non-empty string`);
  return { command: o.command, timeoutSec: timeout, ...(typeof o.cwd === 'string' ? { cwd: o.cwd } : {}), ...(o.env ? { env: o.env as Record<string, string> } : {}),
    ...(typeof o.stamp === 'string' ? { stamp: o.stamp } : {}), ...(typeof o.log === 'string' ? { log: o.log } : {}) };
}

/** Pure: expand the run templates. `{home}` and `{runtimeRoot}` first, then the registry's own ({stateRoot} · {seatState} · …). */
export function expandRunTemplate(text: string, v: { home: string; runtimeRoot: string; vars: TriggerRunInput['vars']; window: string }): string {
  return expandTemplate(text.replaceAll('{runtimeRoot}', v.runtimeRoot).replaceAll('{home}', v.home), v.vars, v.window);
}

/** Run one command line as cron did (`/bin/sh -c`, own process group), bounded by `timeoutSec`. */
export function runCommandLine(input: HostScheduleRunInput, deps: { shellDeps?: ProcessTreeDeps; env?: NodeJS.ProcessEnv; now?: () => number; graceMs?: number } = {}): Promise<HostScheduleRunResult> {
  const now = deps.now ?? Date.now;
  const started = now();
  const env: NodeJS.ProcessEnv = { ...(deps.env ?? process.env), ...(input.env ?? {}) };
  // The payload is not a graph node: a nested `eln graph run` must not read this run's context.
  for (const k of ['ELANOUS_GRAPH_CONTEXT', 'ELANOUS_GRAPH_DRY_RUN', 'ELANOUS_GRAPH_DIR']) delete env[k];
  return new Promise(done => {
    const out: Buffer[] = []; const err: Buffer[] = [];
    let timedOut = false; let settled = false;
    let hard: ReturnType<typeof setTimeout> | undefined;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    const finish = (r: Omit<HostScheduleRunResult, 'durationMs' | 'stdoutTail' | 'stderrTail' | 'timedOut'>) => {
      if (settled) return; settled = true;
      clearTimeout(deadline);
      const stdoutTail = Buffer.concat(out).toString('utf8').slice(-TAIL);
      const stderrTail = Buffer.concat(err).toString('utf8').slice(-TAIL);
      // source: graphs/policies/trigger-registry.yaml failure_why.max_chars
      const maxWhy = triggerDeclDefaults().failureWhyMaxChars ?? 300;
      const reason = r.reason ?? (r.outcome === 'fail'
        ? childFailureWhy({ rc: r.exitCode, signal: r.signal, timedOut, stdout: stdoutTail, stderr: stderrTail, max: maxWhy })
        : undefined);
      done({ ...r, ...(reason ? { reason } : {}), timedOut, durationMs: now() - started, stdoutTail, stderrTail });
    };
    const shell = runnerShell('sh', deps.shellDeps);
    if (!shell.found) {
      finish({ outcome: 'error', exitCode: null, signal: null, error: shell.reason, reason: needsShellMessage() });
      return;
    }
    let child: ReturnType<typeof spawnScript>;
    try { child = spawnScript(shell, input.command, { cwd: input.cwd ?? homedir(), env, stdio: ['ignore', 'pipe', 'pipe'] }, deps.shellDeps); }
    catch (e) { finish({ outcome: 'error', exitCode: null, signal: null, error: e instanceof Error ? e.message : String(e) }); return; }
    const group = (sig: NodeJS.Signals) => { try { killTree(child.pid, sig, { ...deps.shellDeps, fallback: () => child.kill(sig) }); } catch { /* gone */ } };
    deadline = setTimeout(() => {
      timedOut = true; group('SIGTERM');
      if (!treeOptions(deps.shellDeps).detached) return;
      hard = setTimeout(() => group('SIGKILL'), deps.graceMs ?? KILL_GRACE_MS);
      hard.unref?.();
    }, input.timeoutSec * 1000);
    child.stdout?.on('data', (b: Buffer) => out.push(b));
    child.stderr?.on('data', (b: Buffer) => err.push(b));
    child.on('error', e => finish({ outcome: 'error', exitCode: null, signal: null, error: e.message }));
    child.on('close', (code, signal) => {
      if (hard && !timedOut) clearTimeout(hard);
      if (timedOut) { finish({ outcome: 'error', exitCode: code, signal, error: `timed out after ${input.timeoutSec}s` }); return; }
      finish({ outcome: code === 0 ? 'ok' : 'fail', exitCode: code, signal,
        ...(code === 0 ? {} : { error: signal ? `terminated by ${signal}` : `command exited with code ${code}` }) });
    });
  });
}

interface NodeContext { graphId?: string; runId?: string; input?: Partial<TriggerRunInput>; nodeInput?: Record<string, unknown> }

/** The node: context → expanded input → run (or a dry-run line) → stamp · log · ledger row. Returns the JSON the runner routes on. */
export async function hostScheduleRun(ctx: NodeContext, o: { shellDeps?: ProcessTreeDeps; dryRun?: boolean; home?: string; runtimeRoot?: string; env?: NodeJS.ProcessEnv } = {}): Promise<Record<string, unknown>> {
  const runInput = ctx.input ?? {};
  const baseEnv = o.env ?? process.env;
  const home = o.home ?? baseEnv.HOME ?? homedir();
  const vars: TriggerRunInput['vars'] = { stateRoot: runInput.vars?.stateRoot ?? baseEnv.ELANOUS_STATE_DIR ?? effectiveInstanceRoot(baseEnv, home),
    seatState: runInput.vars?.seatState ?? baseEnv.ELANOUS_SEAT_STATE ?? join(home, ...DEFAULT_SEAT_STATE_SEGMENTS) };
  const window = runInput.window ?? 'manual';
  const t = { home, runtimeRoot: o.runtimeRoot ?? baseEnv.ELANOUS_RUNTIME_ROOT ?? resolve(import.meta.dir, '../..'), vars, window };
  const ledger = join(vars.stateRoot, 'loops', 'host-schedule', 'runs.jsonl');
  const base = { graphId: ctx.graphId ?? null, runId: ctx.runId ?? null, window };
  let input: HostScheduleRunInput;
  try {
    const parsed = parseRunInput(ctx.nodeInput);
    input = { ...parsed, command: expandRunTemplate(parsed.command, t),
      ...(parsed.cwd ? { cwd: expandRunTemplate(parsed.cwd, t) } : {}), ...(parsed.stamp ? { stamp: expandRunTemplate(parsed.stamp, t) } : {}),
      ...(parsed.log ? { log: expandRunTemplate(parsed.log, t) } : {}),
      ...(parsed.env ? { env: Object.fromEntries(Object.entries(parsed.env).map(([k, v]) => [k, expandRunTemplate(v, t)])) } : {}) };
  } catch (e) {
    const row = { ...base, at: new Date().toISOString(), outcome: 'error', error: e instanceof Error ? e.message : String(e) };
    appendRow(ledger, row);
    return row;
  }
  if (o.dryRun || runInput.stage === 'shadow') return { ...base, outcome: 'ok', dryRun: true, wouldRun: input.command, cwd: input.cwd ?? t.home, timeoutSec: input.timeoutSec };
  if (input.log) appendText(input.log, `--- ${new Date().toISOString()} ${base.graphId ?? '?'} window ${window} run ${base.runId ?? '?'}\n`);
  const childEnv: NodeJS.ProcessEnv = {
    ...baseEnv,
    ELANOUS_RUNTIME_ROOT: t.runtimeRoot,
    ...(o.home ? { HOME: o.home } : {}),
    ...(runInput.vars?.stateRoot || !baseEnv.ELANOUS_STATE_DIR
      ? {
          ELANOUS_STATE_DIR: vars.stateRoot,
          ELANOUS_STATE_DIR_SOURCE: stateDirSourceForChild(vars.stateRoot, baseEnv),
        }
      : {}),
  };
  const r = await runCommandLine({ ...input, cwd: input.cwd ?? t.home }, { env: childEnv, shellDeps: o.shellDeps });
  if (input.log && (r.stdoutTail || r.stderrTail)) appendText(input.log, `${r.stdoutTail}${r.stderrTail}${(r.stdoutTail + r.stderrTail).endsWith('\n') ? '' : '\n'}`);
  if (input.stamp && r.outcome === 'ok') touch(input.stamp);
  const row = { ...base, at: new Date().toISOString(), ...r };
  appendRow(ledger, row);
  try {
    const { debug } = await import('../debug/log.js');
    debug.log('loops.host-schedule', 'run', { graphId: base.graphId, window, outcome: r.outcome, exitCode: r.exitCode, ms: r.durationMs, timedOut: r.timedOut },
      r.outcome === 'ok' ? {} : { level: 'warn' });
  } catch { /* observation is fail-soft */ }
  return row;
}

function appendRow(path: string, row: Record<string, unknown>): void {
  try { mkdirSync(dirname(path), { recursive: true }); appendFileSync(path, `${JSON.stringify(row)}\n`); } catch { /* the node output still carries it */ }
}
function appendText(path: string, text: string): void {
  try { mkdirSync(dirname(path), { recursive: true }); appendFileSync(path, text); } catch { /* a log path the command cannot write is not a run failure */ }
}
function touch(path: string): void {
  mkdirSync(dirname(path), { recursive: true });
  if (!existsSync(path)) writeFileSync(path, '');
  const t = new Date(); utimesSync(path, t, t);
}

if (import.meta.main) {
  try {
    const path = process.env.ELANOUS_GRAPH_CONTEXT;
    const ctx = path && existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) as NodeContext : {};
    const dryRun = process.argv.includes('--dry-run') || process.env.ELANOUS_GRAPH_DRY_RUN === '1';
    console.log(JSON.stringify(await hostScheduleRun(ctx, { dryRun })));
  } catch (error) {
    console.log(JSON.stringify({ outcome: 'error', error: error instanceof Error ? error.message : String(error) }));
    process.exitCode = 1;
  }
}
