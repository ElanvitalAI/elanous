// kit/heavy-offload live — the client side of the offload desk (GATE-INTAKE §11): snapshot the caller's worktree, submit one
// `offload-run` desk job, take a host in the desk room (liveClaim), run it in this process, hand back rc ⊕ stdout ⊕ stderr.
// The caller never learns where it ran. Every outcome is one ledger row (who · class · host · secs · rc · where).
import { spawnSync } from 'node:child_process';
import { appendFileSync, chmodSync, copyFileSync, existsSync, linkSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, hostname, loadavg } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  classify, cmdHashOf, expandHome, isHq, kpi, OFFLOAD_CHILD_ENV, OFFLOAD_SCHEMA, parseLedger, parseOffloadPolicy, passEnv, policyDigest,
  RC_TEMPFAIL, relativizeToCwd, runawayWhy, shimRules, type OffloadKpi, type OffloadPolicy, type OffloadRow,
} from './index.js';

const repoRoot = (): string => resolve(import.meta.dir, '../../..');
export const offloadPolicyPath = (root = repoRoot()): string => join(root, 'graphs', 'policies', 'heavy-offload.yaml');
export const loadOffloadPolicy = (path = offloadPolicyPath()): OffloadPolicy => parseOffloadPolicy(readFileSync(path, 'utf8'));
/** This machine's fleet name (kit hq: ~/.elanous host file ⊕ config ⊕ hostname) — a Mac's hostname is not its fleet name. */
export const selfHostName = (): string => { try { return (require('../../hq/hq.js') as typeof import('../../hq/hq.js')).hqLocalHostName(); } catch { return hostname().split('.')[0] ?? hostname(); } };
const factHqHosts = (): string[] => {
  try { return (require('../resource-facts/route.js') as typeof import('../resource-facts/route.js')).hqHosts(); } catch { return []; }
};

/** Is this machine HQ? The role env of the policy decides, else its hosts and the world ledger. */
export const onHq = (env: Readonly<Record<string, string | undefined>> = process.env): boolean => isHq(loadOffloadPolicy(), env, selfHostName(), factHqHosts());

const realCwd = (cwd: string): string => { try { return realpathSync(cwd); } catch { return resolve(cwd); } };
// ── snapshot ────────────────────────────────────────────────────────────────────────────────────────────────────────────
export type Snapshot = { readonly ok: true; readonly repo: string; readonly commit: string; readonly rel: string; readonly dirty: boolean } | { readonly ok: false; readonly why: string };
const git = (cwd: string, args: string[], env?: NodeJS.ProcessEnv) => spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: env ?? process.env }); // not-policy: pipe buffer
/** The caller's worktree as one commit: HEAD when clean · else a detached commit (parent HEAD) of HEAD ⊕ every tracked change ⊕
 *  untracked non-ignored files, built in a private index copy — the caller's branch, index and files are never touched. */
export function snapshotWorktree(cwd: string): Snapshot {
  const top = git(cwd, ['rev-parse', '--show-toplevel']);
  if (top.status !== 0) return { ok: false, why: 'not-a-repo' };
  const repo = top.stdout.trim();
  const head = git(repo, ['rev-parse', '--verify', 'HEAD^{commit}']);
  if (head.status !== 0) return { ok: false, why: 'no-head' };
  const headSha = head.stdout.trim();
  const rel = relative(repo, realCwd(cwd)) || '.';
  const indexPath = git(repo, ['rev-parse', '--git-path', 'index']).stdout.trim();
  const tmpIndex = join(process.env.TMPDIR ?? '/tmp', `elanous-offload-index-${process.pid}-${randomUUID().slice(0, 8)}`);
  try {
    const abs = resolve(repo, indexPath);
    if (existsSync(abs)) copyFileSync(abs, tmpIndex); // the real index's stat cache makes `add -A` a stat pass, not a rehash
    const env = { ...process.env, GIT_INDEX_FILE: tmpIndex };
    if (!existsSync(abs) && git(repo, ['read-tree', 'HEAD'], env).status !== 0) return { ok: false, why: 'read-tree-failed' };
    const add = git(repo, ['add', '-A', '--', '.'], env);
    if (add.status !== 0) return { ok: false, why: `add-failed: ${add.stderr.trim().split('\n').at(-1) ?? ''}` };
    const tree = git(repo, ['write-tree'], env).stdout.trim();
    const headTree = git(repo, ['rev-parse', `${headSha}^{tree}`]).stdout.trim();
    if (!tree) return { ok: false, why: 'write-tree-failed' };
    if (tree === headTree) return { ok: true, repo, commit: headSha, rel, dirty: false };
    // Fixed identity and date: the same tree on the same parent is the same commit (a re-run reuses the pushed object).
    const stamp = { GIT_AUTHOR_NAME: 'elanous-offload', GIT_AUTHOR_EMAIL: 'offload@elanous.invalid', GIT_COMMITTER_NAME: 'elanous-offload', GIT_COMMITTER_EMAIL: 'offload@elanous.invalid', GIT_AUTHOR_DATE: '1970-01-01T00:00:00Z', GIT_COMMITTER_DATE: '1970-01-01T00:00:00Z' };
    const c = git(repo, ['commit-tree', tree, '-p', headSha, '-m', 'elanous offload snapshot (HEAVY-OFFLOAD · not a branch commit)'], { ...process.env, ...stamp });
    const commit = c.stdout.trim();
    if (c.status !== 0 || !/^[0-9a-f]{40}$/u.test(commit)) return { ok: false, why: 'commit-tree-failed' };
    return { ok: true, repo, commit, rel, dirty: true };
  } finally { rmSync(tmpIndex, { force: true }); }
}

// ── HQ in-flight cap (inspector · one host-wide pid-file slot per offload) ────────────────────────────────────────────────
export function acquireSlot(dir: string, max: number, alive: (pid: number) => boolean = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } }): { release(): void } | null {
  mkdirSync(dir, { recursive: true });
  for (let i = 0; i < max; i++) {
    const p = join(dir, `${i}.slot`);
    // the pid is written to a private temp file and LINKED in: the slot name never exists without its pid (no empty-file window)
    const tmp = join(dir, `.${process.pid}-${i}.tmp`);
    writeFileSync(tmp, String(process.pid));
    let won = false;
    try { linkSync(tmp, p); won = true; } catch { won = false; } finally { rmSync(tmp, { force: true }); }
    if (won) return { release: () => { try { if (readFileSync(p, 'utf8') === String(process.pid)) rmSync(p, { force: true }); } catch { /* gone */ } } };
    // a dead holder is cleared under a per-slot cleaner lock: re-read under the lock, remove only the file that still names the
    // dead pid. An acquirer links only where no file exists, so it can never be removed by a cleaner (no rename window).
    const lock = join(dir, `${i}.clean`);
    try {
      writeFileSync(lock, String(process.pid), { flag: 'wx' });
      try {
        const pid = Number(readFileSync(p, 'utf8'));
        if (Number.isSafeInteger(pid) && pid > 0 && !alive(pid)) { rmSync(p, { force: true }); i--; }
      } catch { /* the holder released it */ } finally { rmSync(lock, { force: true }); }
    } catch {
      // another cleaner holds this slot's lock — a lock whose own writer died is cleared for the next pass
      try { const lp = Number(readFileSync(lock, 'utf8')); if (Number.isSafeInteger(lp) && lp > 0 && !alive(lp)) rmSync(lock, { force: true }); } catch { /* raced */ }
    }
  }
  return null;
}
export const slotsInUse = (dir: string): number => { try { return readdirSync(dir).filter((f) => f.endsWith('.slot')).length; } catch { return 0; } };

// ── ledger ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
export const readLedger = (path: string): OffloadRow[] => { try { return parseLedger(readFileSync(path, 'utf8')); } catch { return []; } };
export function appendLedger(path: string, row: Omit<OffloadRow, 'schema' | 'at'>, nowMs = Date.now()): void {
  try { mkdirSync(dirname(path), { recursive: true }); appendFileSync(path, `${JSON.stringify({ schema: OFFLOAD_SCHEMA, at: new Date(nowMs).toISOString(), ...row })}\n`); } catch { /* the run's rc still goes back */ }
}

// ── run ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────
export interface OffloadRunInput {
  readonly cmd: readonly string[];
  readonly cls?: string;
  readonly by?: string;
  readonly cwd?: string;
  /** The real tool (the shim passes it) for a local run — never the shim itself. */
  readonly toolPath?: string;
  /** Offload even off the HQ (`eln offload run --remote` · a sim · a loop agent that wants it outside). */
  readonly forceRemote?: boolean;
  /** OFFLOAD-REMOTE-NO-SILENT-LOCAL (대표 12-09 22:0x «무거운 일은 모두 수출»): with forceRemote, a run that cannot go remote is
   *  refused (rc 75 · why) — only this explicit `--allow-local` lets it run here instead. The shim path (no forceRemote) keeps
   *  its local run for a command outside any repo. */
  readonly allowLocal?: boolean;
  readonly stateRoot?: string;
  readonly policy?: OffloadPolicy;
  readonly env?: NodeJS.ProcessEnv;
  readonly home?: string;
  readonly out?: (b: Uint8Array) => void;
  readonly err?: (b: Uint8Array) => void;
  readonly say?: (line: string) => void;
  readonly sleep?: (ms: number) => void;
  readonly now?: () => number;
  /** Test seams: the desk claim pass and the in-process runner (default = kit/gate-desk liveClaim · runJobOnce). */
  readonly claim?: (stateRoot: string, key: string) => void;
  readonly runJob?: (stateRoot: string, key: string) => void;
  readonly load1?: () => number;
}
export interface OffloadRunResult { readonly rc: number; readonly where: OffloadRow['where']; readonly host: string | null; readonly why?: string; readonly key?: string }

/** Run `cmd` locally (the real tool) — the offload child marker set so nothing nested offloads again · cpu seconds measured. */
function runLocal(cmd: readonly string[], cwd: string, env: NodeJS.ProcessEnv, toolPath?: string): { rc: number; cpuSec: number | null; sec: number } {
  const t0 = Date.now();
  const argv = toolPath ? [toolPath, ...cmd.slice(1)] : [...cmd];
  const r = Bun.spawnSync(argv, { cwd, env: { ...env, [OFFLOAD_CHILD_ENV]: '1' }, stdin: 'inherit', stdout: 'inherit', stderr: 'inherit' });
  const cpu = (r as unknown as { resourceUsage?: { cpuTime?: { total?: number } } }).resourceUsage?.cpuTime?.total;
  return { rc: r.exitCode ?? 1, cpuSec: typeof cpu === 'number' ? Math.round(cpu / 1e5) / 10 : null, sec: Math.round((Date.now() - t0) / 100) / 10 }; // µs → s
}

export function offloadRun(input: OffloadRunInput): OffloadRunResult {
  const env = input.env ?? process.env;
  const home = input.home ?? homedir();
  const policy = input.policy ?? loadOffloadPolicy();
  const now = input.now ?? Date.now;
  const say = input.say ?? ((l: string) => { process.stderr.write(`[offload] ${l}\n`); });
  const sleep = input.sleep ?? ((ms: number) => { Bun.sleepSync(ms); });
  const cwd = input.cwd ?? process.cwd();
  const by = (input.by ?? env.ELANOUS_TRACK ?? 'anon').replace(/[^A-Za-z0-9._-]/gu, '_') || 'anon';
  const tool = (input.cmd[0] ?? '').split('/').pop() ?? '';
  const cls = input.cls ?? classify(policy, tool, input.cmd.slice(1))?.id ?? 'adhoc';
  const ledger = expandHome(policy.paths.ledger, home);
  const load1 = input.load1 ?? (() => loadavg()[0] ?? 0);
  const t0 = now();
  const base = { by, cls, cmd: input.cmd.join(' ').slice(0, 300) };
  const local = (why: string, snapshot: string | null, cmdHash: string): OffloadRunResult => {
    const r = runLocal(input.cmd, cwd, env, input.toolPath);
    appendLedger(ledger, { ...base, cmdHash, snapshot, where: 'local', host: selfHostName(), waitSec: 0, runSec: r.sec, cpuSec: r.cpuSec, rc: r.rc, why }, now());
    return { rc: r.rc, where: 'local', host: null, why };
  };
  const refuse = (why: string, snapshot: string | null, cmdHash: string, key?: string): OffloadRunResult => {
    say(why);
    appendLedger(ledger, { ...base, cmdHash, snapshot, where: 'refused', host: null, waitSec: Math.round((now() - t0) / 100) / 10, runSec: 0, cpuSec: null, rc: RC_TEMPFAIL, why, ...(key ? { key } : {}) }, now());
    return { rc: RC_TEMPFAIL, where: 'refused', host: null, why, ...(key ? { key } : {}) };
  };
  const fallbackOk = () => policy.localFallbackBelowLoad1 > 0 && load1() < policy.localFallbackBelowLoad1;

  if (!input.cmd.length) return { rc: 2, where: 'refused', host: null, why: 'no command' };
  // off the HQ (or disabled): pass through, no ledger — the shim only exists to move load OFF the HQ
  if (!input.forceRemote && (!policy.enabled || !isHq(policy, env, selfHostName(), factHqHosts()))) {
    const r = runLocal(input.cmd, cwd, env, input.toolPath);
    return { rc: r.rc, where: 'local', host: null, why: 'not-hq' };
  }
  const snap = snapshotWorktree(cwd);
  if (!snap.ok) {
    const h = cmdHashOf(input.cmd, cwd);
    // a command outside any repo cannot be reproduced remotely: run here (and count it on the HQ KPI) · a repo whose snapshot
    // failed (no HEAD · git add / write-tree / commit-tree error) is an infra failure: not run here, the caller sees why
    // … unless the caller asked for remote (`--remote`): «I exported it» must never be a silent HQ run (12-09 22:1x: `--remote`
    // outside the repo ran on the HQ as local@HQ) — refuse with the why; `--allow-local` is the explicit way to run it here.
    if (snap.why === 'not-a-repo' && input.forceRemote && !input.allowLocal) {
      return refuse(`--remote asked but ${cwd} is not inside a git repo — nothing to snapshot, so it cannot run remotely; not run on the HQ (cd into the repo, or add --allow-local to run it here)`, null, h);
    }
    if (snap.why === 'not-a-repo') return local(`no-snapshot: ${snap.why}`, null, h);
    return fallbackOk() ? local(`no-snapshot: ${snap.why}`, null, h) : refuse(`snapshot failed (${snap.why}) — not run on the HQ`, null, h);
  }
  const cmdHash = cmdHashOf(input.cmd, snap.rel);
  const runaway = runawayWhy(readLedger(ledger), { by, cmdHash, snapshot: snap.commit }, now(), policy);
  if (runaway) return refuse(runaway, snap.commit, cmdHash);
  const cmd = relativizeToCwd(input.cmd, snap.repo, realCwd(cwd));

  // inspector: HQ-wide in-flight cap
  const slotDir = expandHome(policy.paths.slots, home);
  const deadline = t0 + policy.wait.maxMin * 60_000; // not-policy: unit conversion
  let step = 0;
  const backoff = () => { const s = policy.wait.backoffSec[Math.min(step, policy.wait.backoffSec.length - 1)]!; step++; sleep(s * 1000); };
  let slot = acquireSlot(slotDir, policy.inspector.hqConcurrentMax);
  while (!slot) {
    if (now() >= deadline) return fallbackOk() ? local('hq-cap-wait-out', snap.commit, cmdHash) : refuse(`HQ in-flight cap ${policy.inspector.hqConcurrentMax} full for ${policy.wait.maxMin} min (heavy-offload.yaml inspector.hq_concurrent_max) — not run`, snap.commit, cmdHash);
    backoff(); slot = acquireSlot(slotDir, policy.inspector.hqConcurrentMax);
  }
  try {
    const desk = require('../gate-desk/index.js') as typeof import('../gate-desk/index.js');
    const dl = require('../gate-desk/live.js') as typeof import('../gate-desk/live.js');
    const stateRoot = input.stateRoot ?? (require('../../instance/resolve.js') as typeof import('../../instance/resolve.js')).effectiveInstanceRoot();
    const store = dl.liveDeskStore(stateRoot);
    const kinds = dl.loadJobKinds();
    const kind = kinds.kinds.get(policy.jobKind);
    if (!kind) return refuse(`job kind ${policy.jobKind} missing in job-kinds.yaml`, snap.commit, cmdHash);
    const clsTimeout = policy.classes.find((c) => c.id === cls)?.timeoutMin ?? kind.timeoutMin;
    const params = { repo: snap.repo, snapshot: snap.commit, cwd: snap.rel, cmd: JSON.stringify(cmd), env: JSON.stringify(passEnv(policy, env)),
      nonce: randomUUID(), timeout_sec: String(Math.min(clsTimeout, kind.timeoutMin) * 60), cls };
    const { job } = desk.submit(store, kinds, { kind: policy.jobKind, by, params }, now());
    const key = job.key;
    const claim = input.claim ?? ((root: string, k: string) => { dl.liveClaim(root, k); });
    const runJob = input.runJob ?? ((root: string, k: string) => { dl.runJobOnce(root, k); });
    let waited = 0;
    let lastInfraWhy: string | undefined;
    for (;;) {
      const cur = store.read(key);
      if (!cur) return refuse(`desk job ${key} vanished`, snap.commit, cmdHash, key);
      if (desk.TERMINAL.has(cur.status)) {
        const infraDue = kind.infraRequeue === true && desk.isInfraOutcome(cur)
          && (cur.infraAttempts ?? 0) < (kinds.desk.infraRequeueMax ?? 0) && now() < deadline;
        if (!infraDue) break;
        lastInfraWhy = cur.result?.why ?? lastInfraWhy;
        claim(stateRoot, key);
        const after = store.read(key);
        if (after?.status === 'queued') backoff();
        continue;
      }
      if (cur.status === 'running' && cur.runner?.pid === process.pid && cur.runner.host === hostname()) {
        waited = Math.round((now() - t0) / 100) / 10;
        runJob(stateRoot, key);
        continue; // done → terminal · busy → queued again
      }
      if (cur.status === 'queued') {
        if (now() >= deadline) {
          desk.cancel(store, key, now());
          if (fallbackOk()) return local('no-host-wait-out', snap.commit, cmdHash);
          const why = lastInfraWhy
            ? `remote infra failure (${lastInfraWhy}) and no other remote host free in lane ${kind.lane} — not run on the HQ`
            : `no remote host free in the desk room (lane ${kind.lane}) for ${policy.wait.maxMin} min — not run on the HQ (heavy-offload.yaml wait.max_min · local_fallback 0). See \`eln job capacity\`.`;
          return refuse(why, snap.commit, cmdHash, key);
        }
        claim(stateRoot, key);
        const after = store.read(key);
        if (after?.status === 'queued') backoff();
        continue;
      }
      sleep(1000); // running under the desk's own runner — collect when it ends
      // a runner gone silent is reaped by a desk pass (timeout ⊕ grace → lost): make one ourselves once that is due
      if (now() - t0 > (kind.timeoutMin + kinds.desk.lostGraceMin) * 60_000 + policy.wait.maxMin * 60_000) claim(stateRoot, key); // not-policy: unit conversion
    }
    const done = store.read(key)!;
    const res = done.result;
    const { stdout, stderr } = dl.offloadOutPaths(stateRoot, key);
    // the command's output is part of its result: a done run whose output files cannot be read is not a success
    let lostOutput: string | null = null;
    const pipe = (path: string, w: (b: Uint8Array) => void) => { try { w(readFileSync(path)); } catch (e) { lostOutput ??= `${path.split('/').pop()}: ${(e instanceof Error ? e.message : String(e)).slice(0, 120)}`; } };
    if (done.status === 'done' && typeof res?.rc === 'number') {
      pipe(stdout, input.out ?? ((b) => { process.stdout.write(b); }));
      pipe(stderr, input.err ?? ((b) => { process.stderr.write(b); }));
    }
    rmSync(stdout, { force: true }); rmSync(stderr, { force: true }); // the receipt keeps the tails · the desk gc removes the rest
    store.setCollected(by, { ...store.collected(by), [key]: done.attempt });
    const runSec = done.startedAt && done.endedAt ? Math.round((Date.parse(done.endedAt) - Date.parse(done.startedAt)) / 100) / 10 : 0;
    if (done.status !== 'done' || typeof res?.rc !== 'number') {
      const why = `remote run did not finish (${done.status}${res?.why ? `: ${res.why}` : ''}) on ${done.host ?? '?'}`;
      if (fallbackOk()) return local(`remote-${done.status}`, snap.commit, cmdHash);
      return refuse(why, snap.commit, cmdHash, key);
    }
    if (lostOutput) return refuse(`remote run finished (rc ${res.rc}) on ${done.host ?? '?'} but its output could not be read (${lostOutput})`, snap.commit, cmdHash, key);
    appendLedger(ledger, { ...base, cmdHash, snapshot: snap.commit, where: 'remote', host: done.host ?? null, waitSec: waited, runSec, cpuSec: null, rc: res.rc, key }, now());
    return { rc: res.rc, where: 'remote', host: done.host ?? null, key };
  } finally { slot.release(); }
}

// ── shims ───────────────────────────────────────────────────────────────────────────────────────────────────────────────
export const SHIM_RULES_FILE = 'shim-rules.sh';
export const SHIM_SOURCE_DIR = (root = repoRoot()): string => join(root, 'bin', 'offload-shim');
/** Copy bin/offload-shim/shim.sh as each tool into paths.shim_dir and write <dir>/shim-rules.sh from the policy (the eln that answers = `eln` argv given). */
export function installShims(o: { eln: readonly string[]; policy?: OffloadPolicy; home?: string; dir?: string; root?: string; self?: string; hqHosts?: readonly string[]; readPolicyText?: (path: string) => string }): { dir: string; rules: string; tools: string[] } {
  const home = o.home ?? homedir();
  const root = o.root ?? repoRoot();
  const policyText = o.readPolicyText ? o.readPolicyText(offloadPolicyPath(root)) : readFileSync(offloadPolicyPath(root), 'utf8');
  const policy = o.policy ?? parseOffloadPolicy(policyText);
  const dir = o.dir ?? expandHome(policy.paths.shimDir, home);
  const rules = join(dir, SHIM_RULES_FILE);
  mkdirSync(dir, { recursive: true });
  const tools = [...new Set(policy.classes.map((c) => c.tool))];
  const src = join(SHIM_SOURCE_DIR(root), 'shim.sh');
  const template = readFileSync(src, 'utf8');
  const sourceRule = '. "$rules" 2>/dev/null || exec "$real" "$@"';
  const dispatchRule = '[ -n "$cls" ] || exec "$real" "$@"';
  if (!template.includes(sourceRule) || !template.includes(dispatchRule)) throw new Error('offload shim template is incompatible');
  const shim = template
    .replace(sourceRule, `if ! sh -n "$rules" 2>/dev/null; then
  echo "eln-offload-shim: invalid rules; reinstall shims — running $tool here" >&2
  exec "$real" "$@"
fi
${sourceRule}`)
    .replace(dispatchRule, `${dispatchRule}
if [ "$cls" = bun-test ]; then
  for arg do [ "$arg" = --watch ] && exec "$real" "$@"; done
fi`);
  for (const t of tools) { const dst = join(dir, t); const tmp = `${dst}.${process.pid}.tmp`; writeFileSync(tmp, shim); chmodSync(tmp, 0o755); renameSync(tmp, dst); }
  const text = shimRules(policy, { eln: o.eln, hqHosts: o.hqHosts ?? factHqHosts(), self: o.self ?? selfHostName(), digest: policyDigest(policyText) });
  const tmp = `${rules}.${process.pid}.tmp`; writeFileSync(tmp, text); renameSync(tmp, rules);
  return { dir, rules, tools };
}

export function liveKpi(o: { policy?: OffloadPolicy; home?: string; nowMs?: number; windowMin?: number } = {}): OffloadKpi & { inFlight: number } {
  const policy = o.policy ?? loadOffloadPolicy();
  const home = o.home ?? homedir();
  return { ...kpi(readLedger(expandHome(policy.paths.ledger, home)), o.nowMs ?? Date.now(), o.windowMin ?? policy.kpiWindowMin), inFlight: slotsInUse(expandHome(policy.paths.slots, home)) };
}
