// KILL-TREE-ONE (WORKER-UNIFY §6-4 / §7) · ONE-KILL (§2-3) — the one shared "kill this process tree" routine.
// Every child killer goes through here: shell-runner file-engine · shell-primitive · plugin shell-hook · MCP stdio
// dispose · agent-mission PTY tree · local chat child · artifact launcher …
//
// Contract: kill ONLY the exact process group / exact pids the caller spawned (or their snapshot descendants).
//   - never a pattern, never pid <= 1, never a group the caller did not create:
//     `group: true` is valid only for a child spawned with `detached: true`
//     (it is its own group leader, so -pid is exactly its tree).
//   - `descendants: true` = a child that is NOT its own group (a PTY · a plain spawn): the pid tree under it is
//     snapshotted (`ps -eo pid=,ppid=`) BEFORE any signal, so a grandchild that outlives its parent is still reached.
//     Signals go leaf-first; only snapshot pids are ever signalled.
//   - SIGTERM → wait up to graceMs for every target to disappear → SIGKILL to the ones still alive.
//     `firstSignal: 'SIGKILL'` skips the grace and kills at once.
//   - graceMs default = graphs/policies/process-terminate.yaml `grace_ms` (a caller site may have its own
//     `sites.<name>` value · terminateGraceMs(site)). The literals below are the fallback when the YAML is unreadable.
//   - After SIGKILL we wait up to killWaitMs for the targets to disappear; `terminated: true`
//     is returned ONLY when an existence probe (kill(addr,0)) confirmed they are gone.
//   - Windows: no process groups and no probe here. With a pid and `taskkill` on PATH: ONE `taskkill /PID <pid> /T /F`
//     while the parent still anchors the tree (a soft first pass would let children re-parent). Without taskkill (or
//     no pid): child.kill() on the root only (SIGTERM → grace → SIGKILL).
//     The result cannot confirm death there (terminated stays false · `errors` says why).
//   - already dead (ESRCH) is success; EPERM is reported in `errors`, never thrown.
import type { ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { readProcessTable, runTaskkill } from '../platform/process-tree-probe.js';

/** Where the policy YAML sits — resolved on first use, never at module load (DESKTOP-MAIN-BOOT-NODE-SAFE). The desktop Electron
 *  main bundle runs this module under Node, where Bun's import.meta.dir does not exist: 12-15 a main build died at start with
 *  join(undefined) before any window. Bun → import.meta.dir (the CLI reads the YAML exactly as before) · Node → this module's
 *  own URL (in a bundle the YAML is usually not next to it → the fallback grace below) · neither → null (fallback). */
let policyFile: string | null | undefined;
export function processTerminatePolicyFile(): string | null {
  if (policyFile !== undefined) return policyFile;
  let here: string | null = null;
  try { here = typeof import.meta.dir === 'string' ? import.meta.dir : dirname(fileURLToPath(import.meta.url)); } catch { here = null; }
  policyFile = here ? join(here, '../../graphs/policies/process-terminate.yaml') : null;
  return policyFile;
}
/** Same export as before for existing callers — through the guarded resolver, so loading this module never throws; '' when no
 *  path resolves (reading it fails → the fallback grace). */
export const PROCESS_TERMINATE_POLICY_FILE: string = processTerminatePolicyFile() ?? '';

export interface ProcessTerminatePolicy {
  readonly graceMs: number;
  readonly killWaitMs: number;
  /** Per caller site grace (e.g. `plugin-hook` · `mcp-dispose`) — absent = graceMs. With the YAML unreadable every
   *  site falls back to the default grace: a longer wait before SIGKILL, never a shorter one (fail toward gentle). */
  readonly sites: Readonly<Record<string, number>>;
}

const FALLBACK_POLICY: ProcessTerminatePolicy = { graceMs: 2_000, killWaitMs: 1_000, sites: {} };

const nonNegative = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;

export function parseProcessTerminatePolicy(text: string): ProcessTerminatePolicy {
  const root = (parseYaml(text) ?? {}) as Record<string, unknown>;
  const sites: Record<string, number> = {};
  if (root.sites && typeof root.sites === 'object') {
    for (const [site, value] of Object.entries(root.sites as Record<string, unknown>)) {
      const ms = nonNegative(value);
      if (ms !== null) sites[site] = ms;
    }
  }
  return {
    graceMs: nonNegative(root.grace_ms) ?? FALLBACK_POLICY.graceMs,
    killWaitMs: nonNegative(root.kill_wait_ms) ?? FALLBACK_POLICY.killWaitMs,
    sites,
  };
}

let cachedPolicy: ProcessTerminatePolicy | null = null;
export function readProcessTerminatePolicy(file: string = PROCESS_TERMINATE_POLICY_FILE): ProcessTerminatePolicy {
  if (file === PROCESS_TERMINATE_POLICY_FILE && cachedPolicy) return cachedPolicy;
  let policy = FALLBACK_POLICY;
  try { policy = parseProcessTerminatePolicy(readFileSync(file, 'utf8')); } catch { /* fallback literals */ }
  if (file === PROCESS_TERMINATE_POLICY_FILE) cachedPolicy = policy;
  return policy;
}

/** The grace before SIGKILL for a caller site (policy `sites.<site>`, else `grace_ms`). */
export function terminateGraceMs(site?: string): number {
  const policy = readProcessTerminatePolicy();
  return (site !== undefined ? policy.sites[site] : undefined) ?? policy.graceMs;
}

export const TERMINATE_TREE_GRACE_MS = readProcessTerminatePolicy().graceMs;
export const TERMINATE_TREE_KILL_WAIT_MS = readProcessTerminatePolicy().killWaitMs;
const POLL_MS = 25;

export interface TerminateTreeTarget {
  readonly pid?: number | undefined;
  /** Fallback single-process kill (used when no usable pid, e.g. a fake child). */
  kill?: ChildProcess['kill'];
}

export interface TerminateTreeOptions {
  /** true = the child is its own process-group leader (spawned `detached: true`). */
  readonly group: boolean;
  /** Grace before SIGKILL. Default: the policy value for `site`, else `grace_ms`. */
  readonly graceMs?: number;
  /** The caller's policy site name (graphs/policies/process-terminate.yaml `sites:`). */
  readonly site?: string;
  /** Signal sent first. Default SIGTERM (grace then SIGKILL); SIGKILL = kill at once. */
  readonly firstSignal?: 'SIGTERM' | 'SIGKILL';
  /** How long to wait for existence-probe confirmation after SIGKILL. */
  readonly killWaitMs?: number;
  /**
   * With `group: true`: when the group address is gone (ESRCH) retry the exact pid itself, for callers
   * that cannot prove the target is a group leader (e.g. a pid found by pgrep). Same pid, never a pattern.
   */
  readonly pidFallback?: boolean;
  /** Snapshot the pid tree under the target before signalling and signal every snapshot pid (leaf-first). */
  readonly descendants?: boolean;
  /** Injection seam for tests; defaults to process.kill. */
  readonly sendSignal?: (pid: number, signal: NodeJS.Signals | 0) => void;
  /** Injection seam: `pid ppid` lines (defaults to `ps -eo pid=,ppid=`). */
  readonly processTable?: () => string;
  /** Injection seams for the grace wait (tests advance a fake clock). */
  readonly sleep?: (ms: number) => Promise<void>;
  readonly now?: () => number;
  /** Injection seam: the platform (defaults to process.platform). */
  readonly platform?: NodeJS.Platform;
  /** Injection seam: run taskkill (Windows). `missing: true` = no taskkill on this host. */
  readonly taskkill?: (pid: number, force: boolean) => { readonly ok: boolean; readonly missing?: boolean; readonly error?: string };
}

export interface TerminateTreeResult {
  /** The target is gone (or was already gone) when we returned. */
  terminated: boolean;
  /** SIGKILL (or taskkill /F) was needed. */
  escalated: boolean;
  errors: string[];
  /** `descendants` mode (and Windows taskkill): the positive pids signalled, leaf-first — the root last. */
  pids?: number[];
}

function isSafePid(pid: unknown): pid is number {
  return typeof pid === 'number' && Number.isInteger(pid) && pid > 1;
}

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Leaf-first pid order of the tree under `rootPid` (root last) from a `pid ppid` table. Unparsable rows are skipped. */
export function processTreeLeafFirst(rootPid: number, table: string): number[] {
  const children = new Map<number, number[]>();
  for (const line of table.split('\n')) {
    const match = line.trim().match(/^(\d+)\s+(\d+)(?:\s+(.+))?$/);
    if (!match) continue;
    const pid = Number(match[1]);
    const ppid = Number(match[2]);
    if (!Number.isSafeInteger(pid) || !Number.isSafeInteger(ppid)) continue;
    const siblings = children.get(ppid) ?? [];
    siblings.push(pid);
    children.set(ppid, siblings);
  }
  const visited = new Set<number>();
  const order: number[] = [];
  const collect = (pid: number): void => {
    if (visited.has(pid)) return;
    visited.add(pid);
    for (const child of children.get(pid) ?? []) collect(child);
    if (isSafePid(pid)) order.push(pid);
  };
  collect(rootPid);
  return order;
}

/**
 * Is `after` the same process as the snapshot row `before`? Identity = pid ⊕ start time (`ps … lstart`).
 * Tolerance: lstart has one-second resolution, so a pid reused inside the same second carries the same start string —
 * the parent then decides: the same parent, re-parented to pid 1, or re-parented because the snapshot parent is gone
 * (subreaper, start confirmed). A same-second reuse under a parent that is still alive and different is rejected.
 * Without a start column: same parent or pid 1 only.
 */
export function sameProcess(
  before: { readonly ppid: number; readonly start?: string } | undefined,
  after: { readonly ppid: number; readonly start?: string } | undefined,
  now: ReadonlyMap<number, unknown>,
): boolean {
  if (!before || !after) return false;
  const startKnown = before.start !== undefined && after.start !== undefined;
  if (startKnown && before.start !== after.start) return false;
  if (after.ppid === before.ppid || after.ppid === 1) return true;
  // A different parent: only a subreaper re-parent (start confirmed and the snapshot parent gone) keeps the identity.
  return startKnown && !now.has(before.ppid);
}

/** `pid → { ppid, start }` from a `pid ppid [start]` table (start = the process start time, its identity with the pid). */
export function processParents(table: string): Map<number, { readonly ppid: number; readonly start?: string }> {
  const parents = new Map<number, { ppid: number; start?: string }>();
  for (const line of table.split('\n')) {
    const match = line.trim().match(/^(\d+)\s+(\d+)(?:\s+(.+))?$/);
    if (match) parents.set(Number(match[1]), { ppid: Number(match[2]), ...(match[3] ? { start: match[3].trim() } : {}) });
  }
  return parents;
}

async function terminateWindows(
  target: TerminateTreeTarget, opts: TerminateTreeOptions, graceMs: number, result: TerminateTreeResult,
): Promise<TerminateTreeResult> {
  // Windows has no SIGTERM a console child can trap, and a «soft» `taskkill /T` that ends the parent first leaves its
  // children re-parented where a later `/T` on the dead pid no longer finds them. So the tree goes in ONE forced call
  // while the parent is still alive to anchor it: `taskkill /PID <pid> /T /F` (no grace to wait out).
  if (isSafePid(target.pid)) {
    const hard = (opts.taskkill ?? runTaskkill)(target.pid, true);
    if (!hard.missing) {
      result.pids = [target.pid];
      result.escalated = true;
      if (!hard.ok && hard.error) result.errors.push(`taskkill /T /F: ${hard.error}`);
      result.errors.push('cannot confirm exit: no pid probe');
      return result;
    }
  }
  // No taskkill on PATH (or no pid): the root only, through the child handle (TerminateProcess on Windows).
  const sleep = opts.sleep ?? realSleep;
  try {
    if (target.kill) target.kill(opts.firstSignal ?? 'SIGTERM');
    else { result.errors.push('no usable pid and no kill()'); return result; }
  } catch (err) { result.errors.push(`kill: ${(err as NodeJS.ErrnoException)?.code ?? String(err)}`); }
  if (opts.firstSignal !== 'SIGKILL') {
    await sleep(graceMs);
    result.escalated = true;
    try { target.kill?.('SIGKILL'); } catch { /* gone */ }
  }
  result.errors.push(isSafePid(target.pid) ? 'cannot confirm exit: no taskkill · root only' : 'cannot confirm exit: no pid probe');
  return result;
}

export async function terminateTree(
  target: TerminateTreeTarget,
  opts: TerminateTreeOptions,
): Promise<TerminateTreeResult> {
  const rawSend = opts.sendSignal ?? ((p, s) => { process.kill(p, s); });
  const send: typeof rawSend = (p, s) => {
    try { rawSend(p, s); } catch (err) {
      if (opts.pidFallback && p < 0 && (err as NodeJS.ErrnoException)?.code === 'ESRCH') { rawSend(-p, s); return; }
      throw err;
    }
  };
  const sleep = opts.sleep ?? realSleep;
  const now = opts.now ?? Date.now;
  const graceMs = opts.graceMs ?? terminateGraceMs(opts.site);
  const result: TerminateTreeResult = { terminated: false, escalated: false, errors: [] };
  const platform = opts.platform ?? process.platform;
  // An explicit pid that is not a safe target (0 · 1 · negative · NaN) is refused outright — never via the handle either.
  if (typeof target.pid === 'number' && !isSafePid(target.pid)) {
    result.errors.push(target.kill ? `unsafe pid ${target.pid}: refused` : 'no usable pid and no kill()');
    return result;
  }
  if (platform === 'win32') return terminateWindows(target, opts, graceMs, result);
  const usePid = isSafePid(target.pid);

  // Targets: the group address (or the exact pid) ⊕ the snapshot descendants (leaf-first, root excluded — the
  // root is the group/pid address itself).
  const rootAddr = usePid ? (opts.group ? -(target.pid as number) : (target.pid as number)) : 0;
  let tree: number[] = [];
  // A failed descendants snapshot means the tree cannot be confirmed gone: the root may die, `terminated` stays false.
  let snapshotFailed = false;
  let snapshotParents: ReturnType<typeof processParents> = new Map();
  if (usePid && opts.descendants) {
    try {
      const table = (opts.processTable ?? readProcessTable)();
      tree = processTreeLeafFirst(target.pid as number, table).filter((pid) => pid !== target.pid);
      snapshotParents = processParents(table);
    } catch (err) {
      result.errors.push(`process-table: ${String((err as Error)?.message ?? err).slice(0, 120)}`);
      snapshotFailed = true;
    }
  }
  const addrs = usePid ? [...tree, rootAddr] : [];
  if (opts.descendants) result.pids = usePid ? [...tree, target.pid as number] : [];

  // true = delivered to at least one target, false = every target already gone (or an error was recorded).
  const signal = (sig: NodeJS.Signals, only?: ReadonlySet<number>): boolean => {
    if (!usePid) {
      try {
        if (target.kill) target.kill(sig);
        else { result.errors.push('no usable pid and no kill()'); return false; }
        return true;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code;
        if (code !== 'ESRCH') result.errors.push(`${sig}: ${code ?? String(err)}`);
        return false;
      }
    }
    let delivered = false;
    for (const addr of addrs) {
      if (only && !only.has(addr)) continue;
      try { send(addr, sig); delivered = true; } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code;
        if (code === 'ESRCH') continue;
        result.errors.push(`${sig}: ${code ?? String(err)}`);
      }
    }
    return delivered;
  };
  // Existence probe: ONLY ESRCH means gone; EPERM means alive; any other error is
  // "cannot confirm" — kept alive-for-escalation but remembered so we never claim gone.
  let probeErr: string | null = null;
  const aliveAddrs = (): Set<number> => {
    const alive = new Set<number>();
    for (const addr of addrs) {
      try { send(addr, 0); alive.add(addr); } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code;
        if (code === 'ESRCH') continue;
        if (code !== 'EPERM') probeErr = code ?? String(err);
        alive.add(addr);
      }
    }
    return alive;
  };

  const confirmGone = async (waitMs: number): Promise<boolean> => {
    const end = now() + waitMs;
    for (;;) {
      if (aliveAddrs().size === 0) return true;
      if (now() >= end) return false;
      await sleep(Math.min(POLL_MS, Math.max(1, end - now())));
    }
  };

  // PID reuse guard (descendants mode): before SIGKILL, re-read the table and keep a snapshot descendant only while it is
  // still the same process. Identity = pid ⊕ start time (`ps … lstart`) when the table has it — a re-parented survivor
  // (to init, launchd or a subreaper) keeps its start time, a reused pid does not. Without a start column: the parent is
  // unchanged, or it was re-parented to pid 1. Anything else is skipped and reported, never signalled.
  const stillOurs = (alive: Set<number>): Set<number> => {
    if (!opts.descendants) return alive;
    let now: ReturnType<typeof processParents>;
    try { now = processParents((opts.processTable ?? readProcessTable)()); } catch (err) {
      // Cannot re-confirm any identity: withhold SIGKILL from every target (reported · terminated stays false).
      result.errors.push(`identity re-check failed: ${String((err as Error)?.message ?? err).slice(0, 80)} · SIGKILL withheld`);
      return new Set();
    }
    const keep = new Set<number>();
    for (const addr of alive) {
      const pid = addr === rootAddr ? target.pid as number : addr;
      // The group leader has exited but its group has members: the kernel does not hand out a pid that is still a group id,
      // so the group is ours. Without this, members the snapshot did not hold escape SIGKILL.
      if (addr < 0 && !now.has(pid)) keep.add(addr);
      else if (sameProcess(snapshotParents.get(pid), now.get(pid), now)) keep.add(addr);
      else result.errors.push(`skipped pid ${pid}: no longer the snapshot process`);
    }
    return keep;
  };

  const first = opts.firstSignal ?? 'SIGTERM';
  const errorsBefore = result.errors.length;
  if (!signal(first)) {
    if (result.errors.length > errorsBefore) return result;
    if (!usePid) {
      // ESRCH from a pid-less child.kill() is not an existence probe: cannot confirm.
      result.errors.push('cannot confirm exit: no pid probe');
      return result;
    }
    result.terminated = !snapshotFailed; // pid path: ESRCH on every send = already gone
    return result;
  }
  if (first === 'SIGTERM') {
    if (usePid) {
      if (await confirmGone(graceMs)) { result.terminated = !snapshotFailed; return result; }
      result.escalated = true;
      signal('SIGKILL', stillOurs(aliveAddrs()));
    } else {
      await sleep(graceMs);
      result.escalated = true;
      signal('SIGKILL');
    }
  }
  if (!usePid) {
    // No existence probe available (fake child): cannot confirm.
    result.errors.push('cannot confirm exit: no pid probe');
    return result;
  }
  if (await confirmGone(opts.killWaitMs ?? TERMINATE_TREE_KILL_WAIT_MS)) {
    result.terminated = !snapshotFailed;
    return result;
  }
  result.errors.push(probeErr ? `cannot confirm exit: probe ${probeErr}` : 'SIGKILL: target still present');
  return result;
}
