// kit/reap — REAP-KIT-ONE (0.4.3 P2 · canonical single orphan-process reaper kit).
// Promoted from guardian reaper (`planReap` · `killExact` · audit/lock/registry) so guardian sanitize,
// macrophage loop-agent, and test-universe reapers invoke ONE exact-PID implementation.
//
// 세 얼굴:
//   관측 = `planReap` over `ps` snapshot + reaper registry (registered groups past TTL · unregistered test-universe orphans > 2h)
//   판단 근거 = exact PID + command re-verification (never kills PID-reused process, self/ancestors, or production root)
//   수복과 인계 = `killExact` + `reapWithReceipt` under shared `withReapLock` + append-only `auditReap` JSONL receipt
import {
  appendFileSync, closeSync, constants, existsSync, fstatSync, fsyncSync, lstatSync,
  mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, realpathSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { spawnSync } from 'node:child_process';
import { homedir, hostname } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
// This file is also sent to servers as one program on stdin (gitLockProgram), where a relative import cannot be found: load those where they are used,
// or send them along as gitLockProgram does with ./seen-path and file-lock.
import type { GitHygienePolicy } from '../git-ref-hygiene/host.js';
import { seenPath } from './seen-path.js';

export const reapTtlMs = 2 * 60 * 60_000; // 출처: 내부 문서 `RFC-ONE-RUNTIME` (2h default test-universe TTL)
export const orphanMinAgeMs = 2 * 60 * 60_000; // 출처: 내부 문서 `RFC-ONE-RUNTIME` (2h unregistered orphan threshold)
export const recentReapWindowMs = 30 * 60_000; // 출처: graphs/loop-agents/macrophage/agent.yaml (recent_reap_min 30)

export interface Proc {
  readonly pid: number;
  readonly ppid: number;
  readonly pgid: number;
  readonly ageMs: number;
  readonly cpu: number;
  readonly command: string;
  readonly cwd?: string;
  readonly tty?: string;
}

export interface Registration {
  readonly host: string;
  readonly pid: number;
  readonly pgid: number;
  readonly cmd: string;
  readonly at: string;
  readonly ttlMs: number;
  readonly by: string;
  /** JOB-OVERRUN-REAPER: a job row (kit/job-overrun registerJob) — its cap is the KIND's declared cap, not ttlMs; planReap leaves it
   *  to the overrun reaper (one owner per row · never two reapers on one group). */
  readonly kind?: string;
  readonly job?: string;
  readonly cell?: string;
}

export interface ReapCandidate {
  readonly pid: number;
  readonly pgid: number;
  readonly ageMs: number;
  readonly cpu: number;
  readonly command: string;
  readonly why: string;
}

export interface ReapReceipt {
  readonly host: string;
  readonly by: string;
  readonly at: string;
  readonly planned: readonly ReapCandidate[];
  readonly killed: readonly number[];
  readonly skipped: readonly number[];
  readonly alreadyReaped: readonly number[];
}

const tmpDirPattern = String.raw`(?:\/private)?\/(?:tmp|var\/tmp|var\/folders)\/`;
const testUniversePatterns: ReadonlyArray<{ readonly name: string; readonly re: RegExp }> = [
  { name: 'sim-world-runner', re: /(?:^|[\s/])scripts\/sim-world-runner\.ts(?:\s|$)/u },
  { name: 'test-state-dir', re: /--test-state-dir\b/u },
  { name: 'tmp-state-root', re: new RegExp(String.raw`--(?:state-root|config-dir)[ =]${tmpDirPattern}`, 'u') },
  { name: 'els-test-tree', re: /cx[\w-]*-els-[\w.-]*\//u },
  { name: 'bun-test-tmp', re: new RegExp(String.raw`\bbun\b\S*\s+test\s+${tmpDirPattern}`, 'u') },
  // TEST-RUN-ORPHANS: a browser that left its run's process group. Only a folder that names its runner (`…-<pid>-…`) counts.
  { name: 'deterministic-test-browser', re: new RegExp(String.raw`^(?!.*\s--type=)(?=.*\s--headless(?:[=\s]|$)).*(?:Chrome|Chromium|chrome).*\s--user-data-dir=${tmpDirPattern}(?:[^/\s]+/)*elanous-deterministic-test-\d+-`, 'u') },
  { name: 'chrome-test-profile', re: new RegExp(String.raw`(?:Chrome|Chromium)[^/]*Helper.*--user-data-dir=${tmpDirPattern}`, 'u') },
];
const productionRootPattern = /--(?:state-root|config-dir)[ =]\/Users\/[^/\s]+\/\.elanous(?:\s|$)/u;

/** Structural test-universe command detector (never matches production state root). */
export const testUniverseShape = (command: string): string | null =>
  (productionRootPattern.test(command) ? null : testUniversePatterns.find(t => t.re.test(command))?.name ?? null);

/** `[[dd-]hh:]mm:ss` (ps etime) -> ms. */
export function parseEtime(s: string): number {
  const m = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/u.exec(s.trim());
  if (!m) return 0;
  return (((Number(m[1] ?? 0) * 24 + Number(m[2] ?? 0)) * 60 + Number(m[3])) * 60 + Number(m[4])) * 1_000; // 출처: 내부 문서 `RFC-ONE-RUNTIME`
}

/** `ps -axo pid=,ppid=,pgid=,etime=,pcpu=,command=` -> Proc[]. */
export function parsePs(text: string): Proc[] {
  return text.split('\n').flatMap(line => {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+([\d.]+)\s+(.*)$/u.exec(line);
    return m ? [{ pid: Number(m[1]), ppid: Number(m[2]), pgid: Number(m[3]), ageMs: parseEtime(m[4]!), cpu: Number(m[5]), command: m[6]!.trim() }] : [];
  });
}

/** Pure: plan exact-PID reap candidates on one host. `self` PIDs are never touched. */
export function planReap(
  procs: readonly Proc[],
  registry: readonly Registration[],
  nowMs: number,
  opts: { readonly self?: ReadonlySet<number> } = {},
): ReapCandidate[] {
  const alive = new Set(procs.map(p => p.pid));
  const out: ReapCandidate[] = [];
  const seen = new Set<number>();
  const push = (p: Proc, why: string) => {
    if (!seen.has(p.pid) && p.pid > 1 && !opts.self?.has(p.pid)) {
      seen.add(p.pid);
      out.push({ pid: p.pid, pgid: p.pgid, ageMs: p.ageMs, cpu: p.cpu, command: p.command.slice(0, 200), why }); // 출처: 내부 문서 `RFC-ONE-RUNTIME`
    }
  };
  for (const r of registry) {
    if (typeof r.kind === 'string') continue; // JOB-OVERRUN-REAPER owns job rows (kind cap × factor)
    if (nowMs - Date.parse(r.at) < r.ttlMs) continue;
    const leader = procs.find(p => p.pid === r.pid);
    if (leader && !leader.command.startsWith(r.cmd.slice(0, 40))) continue; // 출처: 내부 문서 `RFC-ONE-RUNTIME` (PID reuse guard)
    for (const p of procs) {
      if (p.pgid === r.pgid && r.pgid > 1) push(p, `registered ${r.by} ttl ${Math.round(r.ttlMs / 60_000)}m expired`); // 출처: 내부 문서 `RFC-ONE-RUNTIME`
    }
  }
  for (const p of procs) {
    const shape = testUniverseShape(p.command);
    if (!shape || p.ageMs < orphanMinAgeMs) continue;
    // A live Linux subreaper can adopt a runner. Track the original launcher across
    // sandbox monitors, which may themselves be legitimate intermediate parents.
    const launcher = shape === 'sim-world-runner' && /sim-world-runner\.ts\s+--sim-launcher-pid=(\d+)\b/u.exec(p.command);
    const orphan = p.ppid === 1 || !alive.has(p.ppid) || (launcher && !alive.has(Number(launcher[1])));
    const runner = shape === 'deterministic-test-browser' && /elanous-deterministic-test-(\d+)-/u.exec(p.command);
    if (runner && alive.has(Number(runner[1]))) continue; // its run is still at work
    if (orphan) push(p, `orphan ${shape} ${Math.round(p.ageMs / 3_600_000)}h`); // 출처: 내부 문서 `RFC-ONE-RUNTIME`
  }
  return out;
}

// ELS-ORPHAN-HOLDER-REAP-REST (parent ELS-ORPHAN-HOLDER-REAP C1): els holders (pane PTY owners, src/els/holder.ts argv
// `--state-root … --pane …`) that lost their parent, sit on a tmp test state root, and are unknown to the els journal.
// Fresh orphans get one grace window; a production state root is structurally out (never planned, join or not).

export interface HolderReapCandidate extends ReapCandidate { readonly pane: string }

const argValue = (command: string, flag: string): string | null =>
  new RegExp(String.raw`(?:^|\s)--${flag}[ =]([^\s]+)`, 'u').exec(command)?.[1] ?? null;

/** The els-holder argv shape on a tmp state root (never the production root). Anything else -> null. */
export function parseHolderCommand(command: string): { readonly stateRoot: string; readonly pane: string } | null {
  const pane = argValue(command, 'pane');
  const stateRoot = argValue(command, 'state-root');
  if (!pane || !stateRoot || productionRootPattern.test(command)) return null;
  // Test-universe root = an OS tmp dir, or a cell test tree (`cx*-els-*`, the registered els-test-tree detector —
  // the sim/test isolation tmpdir is a workspace-local `…/tmp`, not /tmp).
  const isTestRoot = new RegExp(String.raw`(?:^|/)${tmpDirPattern}|/cx[\w-]*-els-[\w.-]*/`, 'u').test(stateRoot);
  return isTestRoot ? { stateRoot, pane } : null;
}

export interface HolderReapPlanOpts {
  /** The els-journal join is the load-bearing wall: a pane the journal knows is alive. join:false = the cell defect. */
  readonly join?: boolean;
  readonly minAgeMs?: number;
  readonly self?: ReadonlySet<number>;
}

/** Pure: plan exact-PID reap candidates for orphan els holders. `journalIds` = pane ids the els server still owns. */
export function planHolderReap(
  procs: readonly Proc[],
  journalIds: ReadonlySet<string>,
  nowMs: number,
  opts: HolderReapPlanOpts = {},
): HolderReapCandidate[] {
  const join = opts.join ?? true;
  const minAgeMs = opts.minAgeMs ?? orphanMinAgeMs;
  const alive = new Set(procs.map(p => p.pid));
  const out: HolderReapCandidate[] = [];
  for (const p of procs) {
    if (p.pid <= 1 || opts.self?.has(p.pid)) continue;
    const holder = parseHolderCommand(p.command);
    if (!holder) continue;
    if (p.ppid !== 1 && alive.has(p.ppid)) continue; // parent still around -> not an orphan
    if (p.ageMs < minAgeMs) continue; // fresh orphans wait one grace window (field gap: etime ~2h orphans sat below planReap's 2h line)
    if (join && journalIds.has(holder.pane)) continue; // the journal still knows this pane -> alive
    out.push({ pid: p.pid, pgid: p.pgid, ageMs: p.ageMs, cpu: p.cpu, command: p.command.slice(0, 200), pane: holder.pane,
      why: `orphan els holder pane ${holder.pane} root ${holder.stateRoot} ${Math.round(p.ageMs / 60_000)}m` }); // 출처: parent ELS-ORPHAN-HOLDER-REAP C1
  }
  return out;
}

export interface HolderReapReceipt {
  readonly host: string;
  readonly by: string;
  readonly at: string;
  readonly planned: readonly HolderReapCandidate[];
  readonly killed: readonly number[];
  readonly skipped: readonly number[];
  readonly alreadyReaped: readonly number[];
  /** true = the els journal (or the process table) was unreadable -> nothing was reaped (fail closed). */
  readonly unknownJournal: boolean;
  readonly unknownProcs: boolean;
}

/** Plan orphan holders, de-duplicate against recent audit, kill by exact PID, audit one row each — under the shared reap lock. */
export async function holderReapOnce(
  input: {
    readonly stateRoot: string;
    readonly host: string;
    readonly by: string;
    readonly nowMs: number;
    /** Grace period supplied by the caller's policy. */
    readonly minAgeMs: number;
    readonly procs?: readonly Proc[];
    readonly self?: ReadonlySet<number>;
    readonly windowMs?: number;
  },
  deps: {
    readonly kill?: (host: string, cands: readonly ReapCandidate[]) => { killed: number[]; skipped: number[] };
    readonly ps?: () => readonly Proc[] | null;
  } = {},
): Promise<HolderReapReceipt> {
  const at = new Date(input.nowMs).toISOString();
  const nothing: Omit<HolderReapReceipt, 'unknownProcs'> = { host: input.host, by: input.by, at, planned: [], killed: [], skipped: [], alreadyReaped: [], unknownJournal: true };
  const procs = input.procs ?? (deps.ps ? deps.ps() : listProcs(input.host));
  if (!procs) return { ...nothing, unknownJournal: false, unknownProcs: true };
  // A remote process table cannot be checked against this host's filesystem.
  if (input.host !== shortHost() && !input.procs) return { ...nothing, unknownProcs: false };
  const { loadJournal, elsJournalPath } = require('../../els/journal.js') as typeof import('../../els/journal.js');
  const { elsSocketPath, elsSocketTaken } = require('../../els/protocol.js') as typeof import('../../els/protocol.js');
  const candidates = planHolderReap(procs, new Set(), input.nowMs, { minAgeMs: input.minAgeMs, self: input.self });
  const eligible = new Set<number>();
  let unknownJournal = false;
  for (const candidate of candidates) {
    const holder = parseHolderCommand(procs.find(p => p.pid === candidate.pid)!.command)!;
    try {
      // A missing journal is not positive proof of a removed pane: loadJournal treats ENOENT as empty.
      lstatSync(elsJournalPath(holder.stateRoot));
      if (loadJournal(elsJournalPath(holder.stateRoot)).panes.some(p => p.id === holder.pane)) continue;
      if (await elsSocketTaken(elsSocketPath(holder.stateRoot)) === 'live') continue;
      eligible.add(candidate.pid);
    } catch { unknownJournal = true; }
  }
  return withReapLock(input.stateRoot, () => {
    // Re-read the journal immediately before acting in case a pane was claimed while probing.
    const planned = candidates.filter(c => {
      if (!eligible.has(c.pid)) return false;
      const holder = parseHolderCommand(procs.find(p => p.pid === c.pid)!.command)!;
      try {
        lstatSync(elsJournalPath(holder.stateRoot));
        return !loadJournal(elsJournalPath(holder.stateRoot)).panes.some(p => p.id === holder.pane);
      } catch { unknownJournal = true; return false; }
    });
    const recent = recentReaps(input.stateRoot, input.nowMs, input.windowMs ?? recentReapWindowMs);
    const alreadyReaped: number[] = [];
    const actionable: HolderReapCandidate[] = [];
    for (const c of planned) { if (recent.has(`${input.host}:${c.pid}`)) alreadyReaped.push(c.pid); else actionable.push(c); }
    const res = actionable.length ? (deps.kill ?? killExact)(input.host, actionable) : { killed: [], skipped: [] };
    const byPid = new Map(actionable.map(c => [c.pid, c] as const));
    for (const pid of res.killed) {
      const c = byPid.get(pid);
      auditReap(input.stateRoot, { at, host: input.host, pid, pgid: c?.pgid ?? pid, pane: c?.pane ?? '', why: c?.why ?? 'reaped', command: c?.command.slice(0, 120) ?? '', by: input.by }); // 출처: parent ELS-ORPHAN-HOLDER-REAP C1 «1행 원장»
    }
    return { host: input.host, by: input.by, at, planned, killed: res.killed, skipped: res.skipped, alreadyReaped, unknownJournal, unknownProcs: false };
  });
}

export const reaperRegistryPath = (stateRoot: string): string => join(stateRoot, 'res', 'reaper', 'registry.jsonl');
export const reaperAuditPath = (stateRoot: string): string => join(stateRoot, 'res', 'reaper', 'audit.jsonl');
export const reaperLockPath = (stateRoot: string): string => join(stateRoot, 'res', 'reaper', 'reap.lock');

export const shortHost = (): string => hostname().split('.')[0]!.toLowerCase();

/** Register a test-universe process group for TTL-bounded cleanup (fail-open). */
export function registerTestUniverse(
  stateRoot: string,
  input: { pid?: number; pgid?: number; cmd: string; ttlMs?: number; by: string; now?: Date },
): boolean {
  try {
    const p = reaperRegistryPath(stateRoot);
    mkdirSync(dirname(p), { recursive: true });
    const pid = input.pid ?? process.pid;
    const row: Registration = {
      host: shortHost(),
      pid,
      pgid: input.pgid ?? pid,
      cmd: input.cmd.slice(0, 200), // 출처: 내부 문서 `RFC-ONE-RUNTIME`
      at: (input.now ?? new Date()).toISOString(),
      ttlMs: input.ttlMs ?? reapTtlMs,
      by: input.by,
    };
    appendFileSync(p, `${JSON.stringify(row)}\n`);
    return true;
  } catch {
    return false;
  }
}

export function readRegistry(text: string): Registration[] {
  return text.split('\n').filter(Boolean).flatMap(l => {
    try { return [JSON.parse(l) as Registration]; } catch { return []; }
  });
}

export function readLocalRegistry(stateRoot: string): Registration[] {
  const p = reaperRegistryPath(stateRoot);
  return existsSync(p) ? readRegistry(readFileSync(p, 'utf8')) : [];
}

// TEST-RUN-SCALEUP-REFUSED (12-17 08:2x KST): the user is resolved by the shell that runs ps (`id -un` on THAT host) — never this
// process's login name. `ps -U joosung` on a spot worker (login ubuntu) exits 1 «user name does not exist» → every Linux host read
// «ssh ps failed» → JOB-OVERRUN-REAPER marked it unmeasured → the desk dropped every capability:userns spot from the test-run room
// (e4-evidence ⊕ sim-scene 110~169 queued · 120 min over target · lease pool refused «카탈로그·보류 검사 통과 0»).
export const psCommand = 'ps -U "$(id -un)" -ww -axo pid=,ppid=,pgid=,etime=,pcpu=,command=';
const defaultRunTimeoutMs = 20_000; // 출처: 내부 문서 `RFC-ONE-RUNTIME`
const defaultKillTimeoutMs = 60_000; // 출처: 내부 문서 `RFC-ONE-RUNTIME`
const maxPsBufferBytes = 32 * 1024 * 1024; // 출처: 내부 문서 `RFC-ONE-RUNTIME`
const lockStaleMs = 2 * 60_000; // 출처: 내부 문서 `RFC-ONE-RUNTIME`

/** The one local-or-ssh shell door of the reaper (BatchMode · bounded) — GUARDIAN-LOAD-ACT-BODY reads its process table here too. */
export function runShell(host: string, script: string, capMs = defaultRunTimeoutMs): { ok: boolean; out: string } {
  const { tickTimeoutMs } = require('../tick-clock/index.js') as typeof import('../tick-clock/index.js');
  const timeoutMs = tickTimeoutMs(capMs); // inside a round: never past its end
  if (timeoutMs <= 0) return { ok: false, out: '' };
  const local = host === shortHost();
  const r = local
    ? spawnSync('sh', ['-c', script], { encoding: 'utf8', timeout: timeoutMs, maxBuffer: maxPsBufferBytes })
    : spawnSync('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', host, script], { encoding: 'utf8', timeout: timeoutMs, maxBuffer: maxPsBufferBytes });
  return { ok: r.status === 0, out: r.stdout ?? '' };
}

export function listProcs(host: string): Proc[] | null {
  const r = runShell(host, psCommand);
  return r.ok ? parsePs(r.out) : null;
}

export function remoteRegistry(host: string): Registration[] {
  if (host === shortHost()) return [];
  const r = runShell(host, 'cat ~/.elanous/res/reaper/registry.jsonl 2>/dev/null');
  return r.ok ? readRegistry(r.out) : [];
}

/** Kill by exact PID: re-verifies each PID's command prefix (60 chars), TERM, then KILL after 5s. */
export function killExact(host: string, cands: readonly ReapCandidate[]): { killed: number[]; skipped: number[] } {
  if (!cands.length) return { killed: [], skipped: [] };
  const sq = (t: string) => `'${t.replace(/'/gu, `'\\''`)}'`;
  const lines = cands.map(c =>
    `p=${c.pid}; c=$(ps -o command= -p $p 2>/dev/null | cut -c1-60); [ "$c" = ${sq(c.command.slice(0, 60))} ] && kill -TERM $p 2>/dev/null && echo K$p || echo S$p`); // 출처: 내부 문서 `RFC-ONE-RUNTIME`
  const script = `${lines.join('\n')}\nsleep 5\n${cands.map(c => `kill -0 ${c.pid} 2>/dev/null && kill -KILL ${c.pid} 2>/dev/null`).join('\n')}\ntrue`;
  const r = runShell(host, script, defaultKillTimeoutMs);
  const killed = [...r.out.matchAll(/^K(\d+)$/gmu)].map(m => Number(m[1]));
  const skipped = [...r.out.matchAll(/^S(\d+)$/gmu)].map(m => Number(m[1]));
  return { killed, skipped };
}

/** Serialize reaper actions (guardian sanitize + macrophage) under one host-local lock. */
export function withReapLock<T>(stateRoot: string, fn: () => T): T {
  mkdirSync(dirname(reaperLockPath(stateRoot)), { recursive: true });
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { withFileLockSync } = require('../../storage/file-lock.js') as typeof import('../../storage/file-lock.js');
  return withFileLockSync(reaperLockPath(stateRoot), fn, { breakDeadHolder: true, staleMs: lockStaleMs });
}

/** `${host}:${pid}` of every audit row newer than `windowMs`, whoever wrote it (fail-open -> empty). */
export function recentReaps(stateRoot: string, nowMs: number, windowMs = recentReapWindowMs): Set<string> {
  const out = new Set<string>();
  try {
    const p = reaperAuditPath(stateRoot);
    if (!existsSync(p)) return out;
    for (const line of readFileSync(p, 'utf8').split('\n')) {
      if (!line) continue;
      try {
        const r = JSON.parse(line) as { at?: string; host?: string; pid?: number };
        if (r.host && r.pid && r.at && nowMs - Date.parse(r.at) < windowMs) out.add(`${r.host}:${r.pid}`);
      } catch { /* torn line */ }
    }
  } catch { /* unknown -> none */ }
  return out;
}

export function auditReap(stateRoot: string, row: Record<string, unknown>): void {
  try {
    const p = reaperAuditPath(stateRoot);
    mkdirSync(dirname(p), { recursive: true });
    appendFileSync(p, `${JSON.stringify(row)}\n`);
  } catch { /* fail-open */ }
}

/** Plan, de-duplicate against recent audit, kill by exact PID, audit, and return a structured ReapReceipt. */
export function reapWithReceipt(
  input: {
    readonly stateRoot: string;
    readonly host: string;
    readonly by: string;
    readonly procs: readonly Proc[];
    readonly registry: readonly Registration[];
    readonly nowMs: number;
    readonly self?: ReadonlySet<number>;
    readonly windowMs?: number;
  },
  deps: {
    readonly kill?: (host: string, cands: readonly ReapCandidate[]) => { killed: number[]; skipped: number[] };
  } = {},
): ReapReceipt {
  const at = new Date(input.nowMs).toISOString();
  return withReapLock(input.stateRoot, () => {
    const planned = planReap(input.procs, input.registry, input.nowMs, input.self ? { self: input.self } : {});
    const recent = recentReaps(input.stateRoot, input.nowMs, input.windowMs ?? recentReapWindowMs);
    const alreadyReaped: number[] = [];
    const actionable: ReapCandidate[] = [];
    for (const cand of planned) {
      if (recent.has(`${input.host}:${cand.pid}`)) alreadyReaped.push(cand.pid);
      else actionable.push(cand);
    }
    const res = actionable.length ? (deps.kill ?? killExact)(input.host, actionable) : { killed: [], skipped: [] };
    const byPid = new Map(actionable.map(c => [c.pid, c] as const));
    for (const pid of res.killed) {
      const c = byPid.get(pid);
      auditReap(input.stateRoot, {
        at,
        host: input.host,
        pid,
        pgid: c?.pgid ?? pid,
        why: c?.why ?? 'reaped',
        command: c?.command.slice(0, 120) ?? '', // 출처: 내부 문서 `RFC-ONE-RUNTIME`
        by: input.by,
      });
    }
    return {
      host: input.host,
      by: input.by,
      at,
      planned,
      killed: res.killed,
      skipped: res.skipped,
      alreadyReaped,
    };
  });
}

export interface GitLockPolicy {
  readonly roots: readonly string[];
  readonly names: readonly string[];
  readonly worktreeNames: readonly string[];
  readonly staleMin: number;
}

interface GitLockInput {
  readonly stateRoot: string;
  readonly host: string;
  readonly by: string;
  readonly home: string;
  readonly apply: boolean;
  readonly nowMs: number;
  readonly policy: GitLockPolicy;
}

interface GitLockCandidate {
  readonly kind: 'git-stale-lock';
  readonly repo: string;
  readonly file: string;
  readonly ageMs: number;
}

interface GitLockResult {
  readonly candidates: GitLockCandidate[];
  readonly removed: (GitLockCandidate & { backupPath: string })[];
  readonly errors: { file?: string; backupPath?: string; reason: string }[];
}

/** Reuse the gate mirror and fleet repository inventory from Git hygiene. */
export function loadGitLockPolicy(): (GitLockPolicy & { transport: GitHygienePolicy['transport']; removeTags: readonly string[] }) | null {
  const { parse } = require('yaml') as typeof import('yaml');
  const doc = parse(readFileSync(resolve(import.meta.dir, '../../../graphs/policies/git-hygiene.yaml'), 'utf8')) as GitHygienePolicy & {
    git_lock_stale_min?: number;
    git_lock_names?: string[];
    git_lock_worktree_names?: string[];
    git_lock_remove_tags?: string[];
  };
  if (doc.git_lock_stale_min === undefined) return null;
  const { loadRemoteUniversePolicy } = require('../../worker/remote-universe.js') as typeof import('../../worker/remote-universe.js');
  return {
    roots: [...Object.values(doc.repos).flatMap(repo => repo.paths), loadRemoteUniversePolicy().repoDir.replace(/^~\//u, '')],
    staleMin: doc.git_lock_stale_min,
    transport: doc.transport,
    names: doc.git_lock_names ?? [],
    worktreeNames: doc.git_lock_worktree_names ?? [],
    removeTags: doc.git_lock_remove_tags ?? [],
  };
}

const gitCommand = (command: string): boolean =>
  /^(?:[^\s]*\/)?git(?:-[\w-]+)?(?:\s|$)/u.test(command);

interface GitProcess {
  readonly command: string;
  readonly cwd?: string;
}

function listGitProcesses(): GitProcess[] | null {
  const ps = spawnSync('ps', ['-axww', '-o', 'pid=,ppid=,pgid=,etime=,pcpu=,command='], {
    encoding: 'utf8', timeout: defaultRunTimeoutMs, maxBuffer: maxPsBufferBytes,
  });
  if (ps.status !== 0 || !ps.stdout.trim()) return null;
  const procs = parsePs(ps.stdout);
  if (procs.length !== ps.stdout.trim().split('\n').length) return null;
  const git = procs.filter(p => gitCommand(p.command));
  if (!git.length) return [];
  // Git may only identify the repository through its working directory.
  const cwd = spawnSync('lsof', ['-a', '-p', git.map(p => p.pid).join(','), '-d', 'cwd', '-Fpn'], {
    encoding: 'utf8', timeout: defaultRunTimeoutMs, maxBuffer: maxPsBufferBytes,
  });
  if (cwd.status !== 0) return null;
  const dirs = new Map<string, string>();
  let pid = '';
  for (const line of cwd.stdout.split('\n')) {
    if (line.startsWith('p')) pid = line.slice(1);
    if (line.startsWith('n')) dirs.set(pid, line.slice(1));
  }
  return git.map(p => ({ command: p.command, cwd: dirs.get(String(p.pid)) }));
}

const canonicalPath = (path: string): string => {
  try { return realpathSync(path); } catch { return resolve(path); }
};

const inside = (root: string, path: string): boolean => {
  const rel = relative(root, path);
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('../'));
};

function usesRepo(procs: readonly GitProcess[], paths: readonly string[]): boolean {
  return procs.filter(p => gitCommand(p.command)).some(p => {
    if ('cwd' in p && (!p.cwd || !isAbsolute(p.cwd))) return true;
    const args = p.command.match(/"[^"]*"|'[^']*'|[^\s"']+/gu) ?? [];
    const locations = [p.cwd, ...args.flatMap(arg => {
      const value = arg.replace(/^(?:--[\w-]+|GIT_[A-Z_]+)=/u, '').replace(/^['"]|['"]$/gu, '');
      if (isAbsolute(value)) return [value];
      return p.cwd && (!value.startsWith('-')) ? [resolve(p.cwd, value)] : [];
    })].filter((path): path is string => Boolean(path));
    return paths.some(root => locations.some(path => inside(root, seenPath(path)))
      // ps flattens argv, so a path containing whitespace can lose its quoting.
      || (/\s/u.test(root) && new RegExp(`(?:^|[\\s='"])${root.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}(?:[\\s/'"]|$)`, 'u').test(p.command)));
  });
}

/** `df -l` knows only this machine's own disks. No answer counts as a network disk. */
export function onOwnDisk(path: string): boolean {
  const df = spawnSync('df', ['-lP', path], { encoding: 'utf8', timeout: defaultRunTimeoutMs });
  return df.status === 0 && df.stdout.trim().split('\n').length > 1;
}

/** Host-local entry point. A fresh process snapshot and unchanged lock are required before unlink. */
export function reapGitLocks(
  input: GitLockInput,
  processes: () => readonly GitProcess[] | null = listGitProcesses,
  lock = withReapLock,
  ownDisk = onOwnDisk,
): GitLockResult {
  const run = () => reapGitLocksOnHost(input, processes, ownDisk);
  return input.apply ? lock(input.stateRoot, run) : run();
}

function reapGitLocksOnHost(input: GitLockInput, processes: () => readonly GitProcess[] | null, ownDisk: (path: string) => boolean): GitLockResult {
  const { policy, stateRoot, nowMs, host, by, apply, home } = input;
  const result: GitLockResult = { candidates: [], removed: [], errors: [] };
  if (!Number.isSafeInteger(policy.staleMin) || policy.staleMin <= 0 ||
    [...policy.names, ...policy.worktreeNames].some(name => !/^[\w.-]+\.lock$/u.test(name))) {
    result.errors.push({ reason: 'invalid Git lock policy' });
    return result;
  }
  let snapshot: readonly GitProcess[] | null | undefined;
  const seen = new Set<string>();
  for (const configured of policy.roots) {
    const root = resolve(home, configured);
    if (!existsSync(root)) continue;
    const checkout = realpathSync(root);
    const dotGit = join(checkout, '.git');
    const repo = existsSync(dotGit) ? dotGit : checkout;
    if (seen.has(repo) || !lstatSync(repo).isDirectory() ||
      !['HEAD', 'objects', 'refs'].every(name => existsSync(join(repo, name)))) continue;
    seen.add(repo);
    if (!ownDisk(repo)) continue; // another machine may hold this lock, and its processes are not seen here
    const paths = [checkout, repo];
    const files = policy.names.map(name => join(repo, name));
    const worktrees = join(repo, 'worktrees');
    if (existsSync(worktrees) && lstatSync(worktrees).isDirectory()) {
      for (const entry of readdirSync(worktrees, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const admin = join(worktrees, entry.name);
        const gitdir = join(admin, 'gitdir');
        if (existsSync(gitdir)) paths.push(canonicalPath(dirname(resolve(admin, readFileSync(gitdir, 'utf8').trim()))));
        files.push(...policy.worktreeNames.map(name => join(admin, name)));
      }
    }
    for (const file of files) {
      let backupPath: string | undefined;
      try {
        const original = lstatSync(file, { throwIfNoEntry: false });
        if (!original?.isFile() || realpathSync(file) !== file) continue;
        const ageMs = nowMs - original.mtimeMs;
        if (ageMs < policy.staleMin * 60_000) continue;
        if (snapshot === undefined) snapshot = processes();
        if (!snapshot) {
          result.errors.push({ reason: 'Git process snapshot unavailable' });
          return result;
        }
        if (usesRepo(snapshot, paths)) break;
        const candidate: GitLockCandidate = { kind: 'git-stale-lock', repo, file, ageMs };
        result.candidates.push(candidate);
        if (!apply) continue;
        const unchanged = () => {
          const current = lstatSync(file, { throwIfNoEntry: false });
          return current?.isFile() && current.dev === original.dev && current.ino === original.ino &&
            current.ctimeMs === original.ctimeMs && current.mtimeMs === original.mtimeMs && realpathSync(file) === file;
        };
        const evidence = join(dirname(reaperAuditPath(stateRoot)), 'git-lock-backups');
        mkdirSync(evidence, { recursive: true, mode: 0o700 });
        backupPath = join(mkdtempSync(join(evidence, 'lock-')), basename(file));
        const source = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        try {
          const opened = fstatSync(source);
          if (!opened.isFile() || opened.dev !== original.dev || opened.ino !== original.ino || !unchanged()) {
            result.errors.push({ file, reason: 'lock changed before backup' });
            continue;
          }
          const backup = openSync(backupPath, 'wx', 0o600);
          try {
            writeFileSync(backup, readFileSync(source));
            fsyncSync(backup);
          } finally { closeSync(backup); }
        } finally { closeSync(source); }
        const audit = openSync(reaperAuditPath(stateRoot), 'a', 0o600);
        try {
          const fresh = processes();
          if (!fresh || usesRepo(fresh, paths) || !unchanged()) {
            result.errors.push({ file, backupPath, reason: 'lock or process snapshot changed before removal' });
            continue;
          }
          unlinkSync(file);
          const removed = { ...candidate, backupPath };
          result.removed.push(removed);
          appendFileSync(audit, `${JSON.stringify({ ...removed, at: new Date(nowMs).toISOString(), host, by })}\n`);
          fsyncSync(audit);
        } finally { closeSync(audit); }
      } catch (error) {
        result.errors.push({ file, ...(backupPath ? { backupPath } : {}), reason: (error as NodeJS.ErrnoException).code ?? 'Git lock reap failed' });
      }
    }
  }
  return result;
}

/** A machine that nobody marked may hold a person's folders: its locks are listed, never removed. */
export function removesGitLocks(host: { readonly hq: boolean; readonly preemptible?: boolean; readonly tags?: readonly string[] } | undefined, removeTags: readonly string[]): boolean {
  return !!host && (host.hq || !!host.preemptible || removeTags.some(tag => host.tags?.includes(tag)));
}

/** The whole program another server runs: this file, the lock it needs, and one call. */
export function gitLockProgram(input: Pick<GitLockInput, 'host' | 'by' | 'apply' | 'policy'>, stateDir: string): string {
  const carried = (file: string): string => JSON.stringify('data:text/javascript;base64,' + Buffer.from(
    new Bun.Transpiler({ loader: 'ts' }).transformSync(readFileSync(join(import.meta.dir, file), 'utf8'))).toString('base64'));
  const seenImport = /^import \{ seenPath \} from '\.\/seen-path\.js';$/mu;
  const own = readFileSync(import.meta.path, 'utf8');
  if (!seenImport.test(own)) throw new Error('the lock clean-up cannot be sent: its ./seen-path import was not found');
  return `import { withFileLockSync as hostLock } from ${carried('../../storage/file-lock.ts')};\n`
    + own.replace(seenImport, () => `import { seenPath } from ${carried('seen-path.ts')};`)
    + `\nconsole.log(JSON.stringify(reapGitLocks({ ...${JSON.stringify(input)}, stateRoot: join(homedir(), ${JSON.stringify(stateDir)}), home: homedir(), nowMs: Date.now() },
      listGitProcesses, (root, fn) => {
        mkdirSync(dirname(reaperLockPath(root)), { recursive: true });
        return hostLock(reaperLockPath(root), fn, { breakDeadHolder: true, staleMs: lockStaleMs });
      })));\n`;
}

/** Run the same filesystem and process checks on the host that owns the repository. */
export function reapHostGitLocks(host: string, stateRoot: string, by: string, apply: boolean): GitLockResult {
  const failed = (reason: string): GitLockResult => ({ candidates: [], removed: [], errors: [{ reason }] });
  try {
    const { isOperatingHouse, prodInstanceRoot } = require('../../instance/resolve.js') as typeof import('../../instance/resolve.js');
    if (!isOperatingHouse(stateRoot)) return { candidates: [], removed: [], errors: [] };
    stateRoot = prodInstanceRoot(); // the name every machine has: another server knows no folder behind this machine's link
    const policy = loadGitLockPolicy();
    if (!policy) return { candidates: [], removed: [], errors: [] };
    const { resourceFacts } = require('../resource-facts/index.js') as typeof import('../resource-facts/index.js');
    const input = { host, by, apply: apply && removesGitLocks(resourceFacts().hosts.find(h => h.host === host), policy.removeTags), policy };
    if (host === shortHost()) return reapGitLocks({ ...input, stateRoot, home: homedir(), nowMs: Date.now() });
    if (!/^[a-z0-9][a-z0-9._-]*$/iu.test(host)) return failed('invalid host alias');
    const stateDir = relative(homedir(), stateRoot);
    const source = gitLockProgram(input, stateDir);
    const transport = policy.transport;
    const response = spawnSync('ssh', ['-o', 'BatchMode=yes', '-o', `ConnectTimeout=${transport.connect_timeout_sec}`, '--', host, 'bun run -'], {
      input: source, encoding: 'utf8', timeout: transport.host_timeout_ms, maxBuffer: transport.max_output_bytes,
    });
    return response.status === 0 ? JSON.parse(response.stdout) as GitLockResult : failed('remote Git lock reap unavailable');
  } catch (error) {
    return failed((error as NodeJS.ErrnoException).code ?? 'Git lock reap unavailable');
  }
}
