// kit/reap — REAP-KIT-ONE (0.4.3 P2 · canonical single orphan-process reaper kit).
// Promoted from guardian reaper (`planReap` · `killExact` · audit/lock/registry) so guardian sanitize,
// macrophage loop-agent, and test-universe reapers invoke ONE exact-PID implementation.
//
// 세 얼굴:
//   관측 = `planReap` over `ps` snapshot + reaper registry (registered groups past TTL · unregistered test-universe orphans > 2h)
//   판단 근거 = exact PID + command re-verification (never kills PID-reused process, self/ancestors, or production root)
//   수복과 인계 = `killExact` + `reapWithReceipt` under shared `withReapLock` + append-only `auditReap` JSONL receipt
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { hostname, userInfo } from 'node:os';
import { dirname, join } from 'node:path';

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
}

export interface Registration {
  readonly host: string;
  readonly pid: number;
  readonly pgid: number;
  readonly cmd: string;
  readonly at: string;
  readonly ttlMs: number;
  readonly by: string;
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
  { name: 'test-state-dir', re: /--test-state-dir\b/u },
  { name: 'tmp-state-root', re: new RegExp(String.raw`--(?:state-root|config-dir)[ =]${tmpDirPattern}`, 'u') },
  { name: 'els-test-tree', re: /cx[\w-]*-els-[\w.-]*\//u },
  { name: 'bun-test-tmp', re: new RegExp(String.raw`\bbun\b\S*\s+test\s+${tmpDirPattern}`, 'u') },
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
    const orphan = p.ppid === 1 || !alive.has(p.ppid);
    if (orphan) push(p, `orphan ${shape} ${Math.round(p.ageMs / 3_600_000)}h`); // 출처: 내부 문서 `RFC-ONE-RUNTIME`
  }
  return out;
}

export const reaperRegistryPath = (stateRoot: string): string => join(stateRoot, 'res', 'reaper', 'registry.jsonl');
export const reaperAuditPath = (stateRoot: string): string => join(stateRoot, 'res', 'reaper', 'audit.jsonl');
export const reaperLockPath = (stateRoot: string): string => join(stateRoot, 'res', 'reaper', 'reap.lock');

const shortHost = (): string => hostname().split('.')[0]!.toLowerCase();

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

const psCommand = `ps -U ${JSON.stringify(userInfo().username)} -axo pid=,ppid=,pgid=,etime=,pcpu=,command=`;
const defaultRunTimeoutMs = 20_000; // 출처: 내부 문서 `RFC-ONE-RUNTIME`
const defaultKillTimeoutMs = 60_000; // 출처: 내부 문서 `RFC-ONE-RUNTIME`
const maxPsBufferBytes = 32 * 1024 * 1024; // 출처: 내부 문서 `RFC-ONE-RUNTIME`
const lockStaleMs = 2 * 60_000; // 출처: 내부 문서 `RFC-ONE-RUNTIME`

function runShell(host: string, script: string, timeoutMs = defaultRunTimeoutMs): { ok: boolean; out: string } {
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
