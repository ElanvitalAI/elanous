// kit/job-overrun live — the IO of the overrun reaper: register a job row · the policy ⊕ caps · the world-ledger hosts · one host's
// ps ⊕ registry · the exact group kill · the reaper's own files (ledger · unmeasured · holds · verdicts) the desk reads back.
// No host literal: hosts = host-registry.yaml topic `job-overrun-reaper` over the world ledger · factor = the host row's knob.
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { hostname } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parse } from 'yaml';
import { elanousStateRoot } from '../../autopilot/state-paths.js';
import { listProcs, readLocalRegistry, remoteRegistry, reaperRegistryPath, type Registration } from '../reap/index.js';
import {
  capFromDoc, groupKillScript, parseKillOutput, parseOverrunPolicy, singlePidKillScript,
  type HostSnapshot, type KillOutcome, type LedgerRow, type OverrunFinding, type OverrunPolicy, type SearchOverrunFinding, type Verdict,
} from './index.js';

const REPO = resolve(import.meta.dir, '../../..');
export const OVERRUN_POLICY_FILE = join(REPO, 'graphs', 'policies', 'job-overrun-reaper.yaml');
export const FACTOR_KNOB = 'overrun_factor';
const shortHost = (): string => hostname().split('.')[0]!.toLowerCase();

export const overrunHome = (stateRoot: string): string => join(stateRoot, 'job-overrun');
export const ledgerPath = (stateRoot: string): string => join(overrunHome(stateRoot), 'ledger.jsonl');
export const verdictsPath = (stateRoot: string): string => join(overrunHome(stateRoot), 'verdicts.jsonl');
export const unmeasuredPath = (stateRoot: string): string => join(overrunHome(stateRoot), 'unmeasured.json');
export const holdsPath = (stateRoot: string): string => join(overrunHome(stateRoot), 'holds.json');
export const passPath = (stateRoot: string): string => join(overrunHome(stateRoot), 'pass.json');
export const lastPassPath = (stateRoot: string): string => join(overrunHome(stateRoot), 'last-pass.json');

// ── registration (the job's own side) ───────────────────────────────────────────────────────────────────────────────
/** The registry a job row goes to: ELANOUS_JOB_REGISTRY_ROOT (tests · sims) → else this universe's state root. */
export const jobRegistryRoot = (): string => process.env.ELANOUS_JOB_REGISTRY_ROOT || elanousStateRoot();

function psRead(pid: number): { cmd: string; pgid: number } | null {
  try {
    const r = spawnSync('ps', ['-o', 'pgid=', '-o', 'command=', '-p', String(pid)], { encoding: 'utf8', timeout: 5_000 });
    const m = /^\s*(\d+)\s+(.*)$/u.exec((r.stdout ?? '').trim());
    return r.status === 0 && m ? { pgid: Number(m[1]), cmd: m[2]!.trim() } : null;
  } catch { return null; }
}

/**
 * Register one job's process (fail-open · a registration never blocks the job). `cmd` absent = read with ps. `pgid` absent = read
 * with ps: a process that does not lead its own group is registered by its pid alone (the reaper then ends that one pid, never the
 * group it shares with its parent).
 */
export function registerJob(input: { kind: string; job: string; cell?: string; pid?: number; pgid?: number; cmd?: string; by: string; root?: string; now?: Date }): boolean {
  try {
    if (process.env.ELANOUS_JOB_REGISTER === '0') return false;
    // a test run never writes a universe's registry by accident — only an explicit root (or ELANOUS_JOB_REGISTRY_ROOT) under `bun test`
    if (process.env.NODE_ENV === 'test' && !input.root && !process.env.ELANOUS_JOB_REGISTRY_ROOT) return false;
    const pid = input.pid ?? process.pid;
    const seen = input.cmd && input.pgid !== undefined ? null : psRead(pid);
    const cmd = input.cmd ?? seen?.cmd ?? process.argv.join(' ');
    const pgid = input.pgid ?? (seen?.pgid === pid ? pid : -1);
    const row: Registration = { host: shortHost(), pid, pgid, cmd: cmd.slice(0, 200), at: (input.now ?? new Date()).toISOString(), ttlMs: 0, by: input.by,
      kind: input.kind, job: input.job, ...(input.cell ? { cell: input.cell } : {}) };
    const p = reaperRegistryPath(input.root ?? jobRegistryRoot());
    mkdirSync(dirname(p), { recursive: true });
    appendFileSync(p, `${JSON.stringify(row)}\n`);
    return true;
  } catch { return false; }
}

/** The env flag a re-executed job carries (it already leads its own group — never re-exec twice). */
export const GROUP_LEADER_ENV = 'ELANOUS_JOB_GROUP_LEADER';
/** …and the pid of the parent that waits for it: if that parent dies (SIGKILL — it cannot forward anything) the child ends its group. */
export const GROUP_PARENT_ENV = 'ELANOUS_JOB_GROUP_PARENT';

/** In the re-executed child: end this group when the waiting parent is gone (r1e should · the caller's kill must still end the job). */
function watchWaitingParent(env: NodeJS.ProcessEnv): void {
  const parent = Number(env[GROUP_PARENT_ENV]);
  if (!Number.isSafeInteger(parent) || parent <= 1) return;
  const timer = setInterval(() => {
    let gone = process.ppid !== parent;
    if (!gone) { try { process.kill(parent, 0); } catch { gone = true; } }
    if (!gone) return;
    clearInterval(timer);
    try { process.kill(-process.pid, 'SIGTERM'); } catch { process.exit(143); }
  }, 1_000);
  timer.unref();
}
/**
 * r1d m2 (design A · second half): a job that does not lead its own process group has no exact tree to end. Before it does any
 * work it re-executes itself as the leader of a NEW group (spawn detached · same argv · stdio inherited), forwards SIGINT /
 * SIGTERM / SIGHUP to that whole group, and returns the child's exit code for the caller to exit with. Returns null when this
 * process already leads its group (or is the re-executed child) — the caller just goes on and registers itself (pgid = pid).
 */
export async function reexecAsGroupLeader(deps: { pid?: number; argv?: readonly string[]; execPath?: string; env?: NodeJS.ProcessEnv; psRead?: (pid: number) => { pgid: number } | null } = {}): Promise<number | null> {
  const env = deps.env ?? process.env;
  if (env[GROUP_LEADER_ENV] === '1') { watchWaitingParent(env); return null; }
  // an in-process caller under `bun test` (the CLI action driven by a test) is never re-executed — its argv is the test runner's;
  // like registerJob, a test opts in explicitly (deps.argv / ELANOUS_JOB_REGISTRY_ROOT)
  if (env.NODE_ENV === 'test' && !deps.argv && !env.ELANOUS_JOB_REGISTRY_ROOT) return null;
  const pid = deps.pid ?? process.pid;
  const seen = (deps.psRead ?? psRead)(pid);
  // r1e m: only a PROVEN group leader goes on in place — an unreadable group (ps failed) re-executes like a non-leader
  if (seen && seen.pgid === pid) return null;
  const { spawn } = await import('node:child_process');
  const argv = deps.argv ?? process.argv.slice(1);
  const child = spawn(deps.execPath ?? process.execPath, [...argv], { detached: true, stdio: 'inherit', env: { ...env, [GROUP_LEADER_ENV]: '1', [GROUP_PARENT_ENV]: String(process.pid) } });
  const forward = (sig: NodeJS.Signals) => () => { try { if (child.pid) process.kill(-child.pid, sig); } catch { /* group gone */ } };
  const handlers = (['SIGINT', 'SIGTERM', 'SIGHUP'] as const).map((sig) => [sig, forward(sig)] as const);
  for (const [sig, h] of handlers) process.on(sig, h);
  try {
    return await new Promise<number>((done) => {
      child.once('error', () => done(1));
      child.once('close', (code, signal) => done(code ?? (signal ? 128 + (({ SIGINT: 2, SIGTERM: 15, SIGHUP: 1, SIGKILL: 9 } as Record<string, number>)[signal] ?? 1) : 1)));
    });
  } finally { for (const [sig, h] of handlers) process.removeListener(sig, h); }
}

// ── policy ⊕ caps ────────────────────────────────────────────────────────────────────────────────────────────────────
export function loadOverrunPolicy(file = OVERRUN_POLICY_FILE): OverrunPolicy {
  let range: { min: number; max: number } | undefined;
  try {
    const rf = require('../resource-facts/index.js') as typeof import('../resource-facts/index.js');
    const k = rf.loadHostTagSchema().capacityKnobs?.[FACTOR_KNOB];
    if (k) range = { min: k.min, max: k.max };
  } catch { /* the range check is extra — the policy's own floor (≥ 1) still holds */ }
  return parseOverrunPolicy(readFileSync(file, 'utf8'), range);
}

/** kind → cap minutes: job-kinds.yaml timeout_min (every desk kind) → else the policy's kinds (from = the owning policy value) → null. */
export function liveCapResolver(policy: OverrunPolicy, root = REPO): (kind: string) => number | null {
  const desk = new Map<string, number>();
  try {
    const { parseJobKinds } = require('../gate-desk/index.js') as typeof import('../gate-desk/index.js');
    for (const [id, k] of parseJobKinds(readFileSync(join(root, 'graphs', 'policies', 'job-kinds.yaml'), 'utf8')).kinds) desk.set(id, k.timeoutMin);
  } catch { /* unreadable job-kinds → those kinds read «no cap» (red) — never a guessed number */ }
  const docs = new Map<string, unknown>();
  return (kind) => {
    const d = desk.get(kind);
    if (d !== undefined) return d;
    const decl = policy.kinds.get(kind);
    if (!decl) return null;
    if (decl.timeoutMin !== undefined) return decl.timeoutMin;
    const from = decl.from!;
    if (!docs.has(from.file)) { try { docs.set(from.file, parse(readFileSync(join(root, from.file), 'utf8'))); } catch { docs.set(from.file, null); } }
    return capFromDoc(docs.get(from.file), from);
  };
}

// ── hosts (world ledger) ─────────────────────────────────────────────────────────────────────────────────────────────
export interface ReaperHost { readonly host: string; readonly factor: number; readonly local: boolean }
/** The world-ledger hosts of the policy's topic, each with its factor (host knob clamped into the knob's range → policy default).
 *  r1 m3: an unreadable ledger is not «this host only» in silence — `error` names it and the pass records it red. */
export function liveReaperHosts(policy: OverrunPolicy, nowMs = Date.now(), ledgerPath?: string): { hosts: ReaperHost[]; error?: string } {
  const me = shortHost();
  try {
    const rf = require('../resource-facts/index.js') as typeof import('../resource-facts/index.js');
    const { resolveKnob } = require('../resource-facts/cap-knobs.js') as typeof import('../resource-facts/cap-knobs.js');
    const schema = rf.loadHostTagSchema();
    const selector = schema.topics[policy.hostTopic]?.select.trim();
    if (!selector) throw new Error(`host topic ${policy.hostTopic} missing in host-registry.yaml`);
    const range = schema.capacityKnobs?.[FACTOR_KNOB] ?? { min: 1, max: 3 };
    const hosts = rf.resourceFacts({ now: new Date(nowMs), ledgerPath }).hosts.filter((h) => h.source === 'ledger')
      .map((h) => ({ ...h, tags: h.tags ?? [], state: h.state ?? 'active', registryHealth: h.registryHealth ?? schema.defaultSelectorHealth }));
    const picked = rf.selectFrom(hosts, selector, schema);
    const clamp = (v: number) => Math.min(range.max, Math.max(Math.max(1, range.min), v));
    const out = picked.map((h) => ({ host: h.host, factor: clamp(resolveKnob(h, FACTOR_KNOB, policy.factorDefault).value), local: h.host.toLowerCase() === me }));
    if (!out.some((h) => h.local)) out.push({ host: me, factor: policy.factorDefault, local: true });
    return { hosts: out };
  } catch (e) {
    return { hosts: [{ host: me, factor: policy.factorDefault, local: true }], error: `world ledger hosts unreadable: ${(e instanceof Error ? e.message : String(e)).slice(0, 200)}` };
  }
}

/** One host's snapshot: ps (null = unreachable → unmeasurable) ⊕ its registry (local = the state root's · remote = the host's default root). */
export function liveSnapshot(h: ReaperHost, stateRoot: string): HostSnapshot {
  const procs = listProcs(h.local ? shortHost() : h.host);
  if (!procs) return { host: h.host, reachable: false, why: h.local ? 'local ps failed' : 'ssh ps failed (unreachable · auth · timeout)' };
  const registry = h.local ? [...readLocalRegistry(stateRoot), ...(jobRegistryRoot() !== stateRoot ? readLocalRegistry(jobRegistryRoot()) : [])] : remoteRegistry(h.host);
  return { host: h.host, reachable: true, procs, registry };
}

/** The exact group kill on the job's host (local sh · or ssh). The script re-checks identity first (groupKillScript). */
export function liveKill(h: ReaperHost, f: OverrunFinding, policy: OverrunPolicy): KillOutcome {
  const script = groupKillScript(f, policy.termGraceSec, policy.cmdPrefixChars);
  const timeout = (policy.termGraceSec + 30) * 1000;
  const r = h.local
    ? spawnSync('sh', ['-c', script], { encoding: 'utf8', timeout })
    : spawnSync('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', h.host, script], { encoding: 'utf8', timeout });
  return parseKillOutput(r.stdout ?? '');
}

/** Single-PID kill for an orphaned HQ-wide search with no output receiver. */
export function liveKillSearch(h: ReaperHost, f: SearchOverrunFinding, policy: OverrunPolicy): KillOutcome {
  const script = singlePidKillScript(f, policy.termGraceSec, policy.cmdPrefixChars);
  const timeout = (policy.termGraceSec + 30) * 1000;
  const r = h.local
    ? spawnSync('sh', ['-c', script], { encoding: 'utf8', timeout })
    : spawnSync('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', h.host, script], { encoding: 'utf8', timeout });
  return parseKillOutput(r.stdout ?? '');
}

/**
 * Probe whether a search process still has a live output receiver (tty/socket/open pipe reader).
 * Fail-safe: returns true if the probe cannot determine receiver state, so active searches are never blindly killed.
 */
export function liveHasOutputReceiver(h: ReaperHost, pid: number, procRoot = '/proc'): boolean {
  const p = Math.floor(pid);
  if (!(p > 1)) return true;
  const pr = `'${procRoot.replace(/'/gu, `'\\''`)}'`;
  const script = [
    `p=${p}; pr=${pr}`,
    'if [ -d "$pr/$p/fd" ]; then',
    '  t=$(readlink "$pr/$p/fd/1" 2>/dev/null) || { echo UNKNOWN; exit 0; }',
    '  case "$t" in',
    '    /dev/null) echo NO_RECEIVER ;;',
    '    pipe:*)',
    '      incomplete=0; found=0',
    '      for d in "$pr"/[0-9]*/fd; do',
    '        [ "$d" = "$pr/$p/fd" ] && continue',
    '        [ -d "$d" ] || continue',
    '        if [ ! -r "$d" ] || [ ! -x "$d" ]; then',
    '          incomplete=1; continue',
    '        fi',
    '        if out=$(ls -l "$d" 2>/dev/null); then',
    '          case "$out" in',
    '            *"$t"*) found=1; break ;;',
    '          esac',
    '        else',
    '          incomplete=1',
    '        fi',
    '      done',
    '      if [ "$found" -eq 1 ]; then echo HAS_RECEIVER',
    '      elif [ "$incomplete" -eq 1 ]; then echo UNKNOWN',
    '      else echo NO_RECEIVER; fi ;;',
    '    /dev/pts/*|/dev/tty*|socket:*) echo HAS_RECEIVER ;;',
    '    *) echo HAS_RECEIVER ;;',
    '  esac',
    'elif command -v lsof >/dev/null 2>&1; then',
    '  out=$(lsof -n -P -p "$p" -a -d 1 -Ftn 2>/dev/null) || { echo UNKNOWN; exit 0; }',
    '  [ -n "$out" ] || { echo NO_RECEIVER; exit 0; }',
    '  case "$out" in',
    '    *"n/dev/null"*) echo NO_RECEIVER ;;',
    '    *tCHR*|*tIPv4*|*tIPv6*|*tUNIX*) echo HAS_RECEIVER ;;',
    '    *tPIPE*|*tFIFO*) echo UNKNOWN ;;',
    '    *) echo HAS_RECEIVER ;;',
    '  esac',
    'else',
    '  echo UNKNOWN',
    'fi',
  ].join('\n');
  try {
    const r = h.local
      ? spawnSync('sh', ['-c', script], { encoding: 'utf8', timeout: 5_000 })
      : spawnSync('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', h.host, script], { encoding: 'utf8', timeout: 8_000 });
    if (r.error || r.status !== 0) return true;
    return (r.stdout ?? '').trim() !== 'NO_RECEIVER';
  } catch {
    return true;
  }
}

// ── the reaper's files ───────────────────────────────────────────────────────────────────────────────────────────────
const readJsonl = <T>(path: string): T[] => {
  try { return readFileSync(path, 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l) as T]; } catch { return []; } }); } catch { return []; }
};
const readJson = <T>(path: string, fallback: T): T => { try { return JSON.parse(readFileSync(path, 'utf8')) as T; } catch { return fallback; } };
export function writeJsonAtomic(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 1)}\n`);
  renameSync(tmp, path);
}
export const appendLedger = (stateRoot: string, rows: readonly LedgerRow[]): void => {
  if (!rows.length) return;
  mkdirSync(overrunHome(stateRoot), { recursive: true });
  appendFileSync(ledgerPath(stateRoot), rows.map((r) => `${JSON.stringify(r)}\n`).join(''));
};
export const readLedger = (stateRoot: string): LedgerRow[] => readJsonl<LedgerRow>(ledgerPath(stateRoot));
export const readVerdicts = (stateRoot: string): Verdict[] => readJsonl<Verdict>(verdictsPath(stateRoot));
export const appendVerdicts = (stateRoot: string, rows: readonly Verdict[]): void => {
  if (!rows.length) return;
  mkdirSync(overrunHome(stateRoot), { recursive: true });
  appendFileSync(verdictsPath(stateRoot), rows.map((r) => `${JSON.stringify(r)}\n`).join(''));
};

export type Expiring = Record<string, { readonly since: string; readonly until: string; readonly why: string }>;
/** Hosts the last pass could not measure (until not past) — the desk takes them out of its room. Fail-open: unreadable = none. */
export function unmeasuredHosts(stateRoot: string, nowMs = Date.now()): Set<string> {
  if (!existsSync(unmeasuredPath(stateRoot))) return new Set();
  const m = readJson<Expiring>(unmeasuredPath(stateRoot), {});
  return new Set(Object.entries(m).filter(([, v]) => Date.parse(v.until) > nowMs).map(([h]) => h));
}
/** The desk's hold reason for a cell the reaper held (repeat overruns of one cell) · null = not held. */
export function heldCellReason(stateRoot: string, cell: string | null | undefined, nowMs = Date.now()): string | null {
  if (!cell || !existsSync(holdsPath(stateRoot))) return null;
  const h = readJson<Expiring>(holdsPath(stateRoot), {})[cell];
  return h && Date.parse(h.until) > nowMs ? `상한 초과 반복 — 칸 ${cell} 보류 ~${h.until} (${h.why})` : null;
}
export const readExpiring = (path: string): Expiring => readJson<Expiring>(path, {});

/** One incident (owner = the verdict's route · coordinator RUN-DOCTOR). Fail-soft: the verdict row is the record either way. */
export function liveRaise(stateRoot: string, actor: string, input: { key: string; owner: string; coordinator: string; detail: string; refs: string[] }): string {
  try {
    const live = require('../incident/live.js') as typeof import('../incident/live.js');
    const k = require('../incident/index.js') as typeof import('../incident/index.js');
    const io = live.liveIncidentIo(stateRoot, live.msgStoreMail(actor));
    if (!io) return 'refused';
    return k.raise(io, { key: input.key, owner: input.owner, coordinator: input.coordinator, detail: input.detail, by: 'job-overrun-reaper', refs: input.refs }, new Date()).outcome;
  } catch { return 'refused'; }
}
