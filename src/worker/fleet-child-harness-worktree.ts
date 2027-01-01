import baseSyncPolicy from '../../graphs/policies/capsule-base-sync.yaml';
import { acquireBaseFetchLock } from '../git-fs/worktree.js';
import { debug } from '../debug/log.js';
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import type { FleetCleanup } from './fleet.js';
import { elanWorkdirCleanupVerdict, writeElanAutopsyMarker, type ElanWorkdirContract } from './workdir-contract.js';

export interface CapsuleWorktreeCleanup {
  readonly repo: string;
  readonly worktree: string;
  readonly salvageDir: string;
  /** Immutable launch commit. For a PR repair, this is the original PR head. */
  readonly baseSha: string;
  readonly workdir: ElanWorkdirContract;
  readonly ended: 'done' | 'stopped' | 'failed';
  readonly endState: string | undefined;
  readonly endReason: string | undefined;
}

export function salvageCapsuleWorktree(c: Pick<CapsuleWorktreeCleanup, 'baseSha' | 'worktree' | 'salvageDir'>,
  git: (cwd: string, args: readonly string[]) => string): string[] {
  const salvaged: string[] = [];
  // Use the launch SHA even if the capsule switched branches or remote refs moved.
  const range = `${c.baseSha}..HEAD`;
  const ahead = git(c.worktree, ['rev-list', '--parents', range]).trim().split('\n').filter(Boolean);
  if (ahead.length > 0) {
    mkdirSync(c.salvageDir, { recursive: true });
    if (ahead.some(commit => commit.split(' ').length > 2)) {
      // Fetch HEAD from this bundle into a checkout containing the launch commit.
      // Unlike format-patch, the bundle retains the merge tree and both parents.
      const bundle = join(c.salvageDir, 'commits.bundle');
      git(c.worktree, ['bundle', 'create', bundle, 'HEAD', `^${c.baseSha}`]);
      salvaged.push(bundle);
    } else {
      const files = git(c.worktree, ['format-patch', '-o', c.salvageDir, range]).trim();
      salvaged.push(...files.split('\n').filter(Boolean));
    }
  }
  if (git(c.worktree, ['status', '--porcelain']).trim()) {
    git(c.worktree, ['add', '-A']);
    mkdirSync(c.salvageDir, { recursive: true });
    const diffPath = join(c.salvageDir, 'uncommitted.diff');
    writeFileSync(diffPath, git(c.worktree, ['diff', '--cached', '--binary', 'HEAD']));
    salvaged.push(diffPath);
  }
  return salvaged;
}

export function salvageAndRemoveCapsuleWorktree(
  c: CapsuleWorktreeCleanup,
  git: (cwd: string, args: readonly string[]) => string,
  now: () => Date,
): FleetCleanup {
  let salvaged: string[] = [];
  const left: { path: string; reason: string }[] = [];
  try { salvaged = salvageCapsuleWorktree(c, git); }
  catch (error) {
    left.push({ path: c.worktree, reason: `salvage failed: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}` });
    return { salvaged, removed: [], left };
  }
  // a capsule that failed by itself keeps its worktree for autopsy (the salvage above is made either way)
  if (elanWorkdirCleanupVerdict(c.workdir, c.ended) === 'keep') {
    const state = (c.endState ?? 'no end').replace(/\s+/g, ' ').trim();
    const normalized = (c.endReason ?? '').replace(/\s+/g, ' ').trim();
    let endReason = normalized;
    if (normalized.length > 120) {
      const prefix = normalized.slice(0, 119);
      const boundary = normalized[119] === ' ' ? 119 : prefix.lastIndexOf(' ');
      endReason = `${prefix.slice(0, boundary > 0 ? boundary : 119).trimEnd()}…`;
    }
    const reason = `kept for autopsy (${state}: ${endReason}) · swept after ${c.workdir.cleanup.autopsyMaxAgeH}h`;
    const keptAt = now();
    const expiresAt = new Date(keptAt.getTime() + c.workdir.cleanup.autopsyMaxAgeH * 3_600_000).toISOString(); // not-policy: hours → ms
    try {
      writeElanAutopsyMarker(c.salvageDir, { worktree: c.worktree, repo: c.repo, keptAt: keptAt.toISOString(), reason, maxAgeH: c.workdir.cleanup.autopsyMaxAgeH });
      return { salvaged, removed: [], left, kept: [{ path: c.worktree, reason, expiresAt }] };
    } catch { /* no marker = nobody would sweep it — remove as usual */ }
  }
  try {
    git(c.repo, ['worktree', 'remove', '--force', c.worktree]);
    return { salvaged, removed: [c.worktree], left };
  } catch (error) {
    left.push({ path: c.worktree, reason: `worktree remove failed: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}` });
    return { salvaged, removed: [], left };
  }
}

/** CAPSULE-RULES-GATE-BEFORE-PR: the first checkout that is on a branch whose remote head equals the checkout's HEAD — the PR head
 *  the child pushed (git only · a detached checkout or an unpushed head is not it) · null = none. */
export function prBranchCheckout(checkouts: readonly string[], remote: string, git: (cwd: string, args: readonly string[]) => string): { checkout: string; branch: string } | null {
  for (const c of checkouts) {
    try {
      const branch = git(c, ['rev-parse', '--abbrev-ref', 'HEAD']).trim();
      if (!branch || branch === 'HEAD') continue;
      const head = git(c, ['rev-parse', 'HEAD']).trim();
      const remoteHead = git(c, ['ls-remote', remote, `refs/heads/${branch}`]).trim().split(/\s+/)[0] ?? '';
      if (head && remoteHead === head) return { checkout: c, branch };
    } catch { /* not a checkout · no remote — the next one */ }
  }
  return null;
}

/** The capsule worktree's nested harness worktrees (`<worktree>.worktrees/*` · self implement makes its own branch checkout there). */
export function nestedWorktrees(worktree: string): string[] {
  const dir = `${worktree}.worktrees`;
  try { return readdirSync(dir).map(n => join(dir, n)); } catch { return []; }
}

/** Every checkout self implement made for this capsule: `<worktree>.worktrees/*` ⊕ the registered worktrees whose path holds
 *  `<capsule dir name>.worktrees/` (the harness parents them under its own worktree root — live 12-04 gcp4:
 *  `~/.elanous/worktrees/capsule-<hash>/<id>.worktrees/self-impl-…`, not next to the capsule). */
export function capsuleCheckouts(worktree: string, git: (cwd: string, args: readonly string[]) => string): string[] {
  const marker = `/${basename(worktree)}.worktrees/`;
  let registered: string[] = [];
  try {
    registered = git(worktree, ['worktree', 'list', '--porcelain']).split('\n')
      .filter((l) => l.startsWith('worktree ')).map((l) => l.slice('worktree '.length)).filter((p) => p.includes(marker));
  } catch { /* the directory scan below still answers */ }
  return [...new Set([...nestedWorktrees(worktree), ...registered])];
}

/** Copy every `artifacts/` tree the body wrote (envelopes ⊕ their files) into the body's artifacts dir · returns the copied roots. */
export function handbackArtifacts(checkouts: readonly string[], into: string, base = '', git?: CapsuleGit): string[] {
  const copied: string[] = [];
  for (const c of checkouts) {
    const src = join(c, 'artifacts');
    if (!existsSync(src) || src === into) continue;
    // The repository may track an artifacts/ folder. A file the body left as the base has it is not something the body made: handing it
    // over would let an old envelope answer «done» for a body that produced nothing.
    let inherited = new Set<string>();
    if (base && git) try {
      const list = (args: string[]) => git(c, [...args, '--', 'artifacts']).split('\0').filter(Boolean);
      const changed = new Set(list(['diff', '--name-only', '--no-renames', '--relative', '-z', base]));
      inherited = new Set(list(['ls-tree', '-r', '--name-only', '-z', base]).filter(f => !changed.has(f)).map(f => join(c, f)));
    } catch (error) { debug.log('child-harness', 'handback-base-unreadable', { checkout: c, error: String(error) }); } // keep the body's output
    const own = (path: string): boolean => {
      if (inherited.has(path)) return false;
      if (lstatSync(path).isDirectory()) return readdirSync(path).some(name => own(join(path, name)));
      return true;
    };
    if (inherited.size && !own(src)) continue;
    mkdirSync(into, { recursive: true });
    cpSync(src, into, { recursive: true, force: false, errorOnExist: false, filter: path => !inherited.size || own(path) });
    copied.push(src);
  }
  return copied;
}

/** Shared by bootstrap and the body: clamp policy at the read boundary. */
export function capsuleBaseSyncPolicy() {
  const p = baseSyncPolicy as Record<string, unknown>;
  const n = (key: string, min: number, max: number) => {
    const value = Number(p[key]);
    if (!Number.isFinite(value)) throw Error(`Invalid capsule base sync policy: ${key}`);
    return Math.max(min, Math.min(max, Math.floor(value)));
  };
  if (typeof p.remote !== 'string' || !/^[A-Za-z0-9_-]+$/.test(p.remote)) throw Error('Invalid capsule remote');
  return { timeoutMs: n('fetch_timeout_ms', 1000, 300000), lockMs: n('lock_wait_ms', 1000, 900000),
    step: n('history_step', 1, 10000), rounds: n('history_rounds', 1, 16), remote: p.remote };
}

export type CapsuleGit = (cwd: string, args: readonly string[], timeoutMs?: number, env?: Readonly<Record<string, string>>) => string;

export function batchCommitterName(runId: string, goalId?: string, prompt = ''): string {
  const goal = goalId?.trim() || prompt.split(/\r?\n/, 1)[0]?.match(/\[([^\]\r\n]+)\]/)?.[1]?.trim();
  return goal ? `${goal} · batch ${runId.slice(0, 8)}` : runId;
}

/** Read the current remote main and materialize that immutable commit through the capsule base door. */
export function freshCapsuleMain(repo: string, git: CapsuleGit): string {
  const p = capsuleBaseSyncPolicy();
  try {
    const line = git(repo, ['ls-remote', p.remote, 'refs/heads/main'], p.timeoutMs).trim();
    const match = /^([a-f0-9]{40})\s+refs\/heads\/main$/.exec(line);
    if (!match) throw Error('invalid main response');
    const sha = match[1]!;
    ensureCapsuleCommit(repo, sha, git);
    return sha;
  } catch {
    throw Error('subagent-main-unavailable: cannot read or prepare remote main');
  }
}

/** Resolve a named immutable commit before materializing either kind of capsule workspace. */
export function ensureCapsuleCommit(repo: string, sha: string, git: CapsuleGit): void {
  if (!/^[a-f0-9]{40}$/.test(sha)) return;
  const p = capsuleBaseSyncPolicy();
  let release: (() => void) | null = null;
  try {
    const common = git(repo, ['rev-parse', '--git-common-dir'], p.timeoutMs).trim();
    if (!common) throw Error('missing common git directory');
    release = acquireBaseFetchLock(join(resolve(repo, common), 'elanous-fetch-coalesce', 'repository-fetch.lock'), p.lockMs);
    if (!release) throw Error('repository lock timed out');
    try { git(repo, ['cat-file', '-e', `${sha}^{commit}`], p.timeoutMs); return; } catch { /* fetch only the missing object */ }
    git(repo, ['fetch', '-q', '--no-tags', '--no-write-fetch-head', '--refmap=', 'origin', sha], p.timeoutMs);
    git(repo, ['cat-file', '-e', `${sha}^{commit}`], p.timeoutMs);
  } catch {
    throw new Error(`Unable to prepare capsule base commit ${sha} from the local repository or origin`);
  } finally { release?.(); }
}
/** The common object store is the host's warm mirror, including for linked fleet checkouts.
 * No remote-tracking ref or FETCH_HEAD is written. Lock covers history and worktree registration. */
/** The longest one `git merge` of main into a body's folder may take, before the body starts. Past it the merge is taken back and
 *  the folder stays as it was. One number for every place that merges main in before a start (the resumed body here; the repair's
 *  start script uses the same). 12-31: a merge on a server with an incomplete store ran 57 minutes. */
export const CAPSULE_MERGE_LIMIT_MS = 5 * 60_000; // not-policy: DIRECTOR 12-31, five minutes

export function withCapsuleBase<T>(repo: string, head: string, repair: string | null, git: CapsuleGit, ready: () => T): T {
  const p = capsuleBaseSyncPolicy();
  let release: (() => void) | null = null;
  let baseReady = false;
  try {
    const common = git(repo, ['rev-parse', '--git-common-dir'], p.timeoutMs).trim();
    if (!common) throw Error('missing common git directory');
    release = acquireBaseFetchLock(join(resolve(repo, common), 'elanous-fetch-coalesce', 'repository-fetch.lock'), p.lockMs);
    if (!release) throw Error('repository lock timed out');
    const call = (args: string[]) => git(repo, args, p.timeoutMs).trim();
    const fetch = (sha: string, history: boolean) => {
      for (let attempt = 0; ; attempt++) {
        try {
          call(['fetch', '-q', '--no-tags', '--no-write-fetch-head', '--refmap=', ...(history ? [`--deepen=${p.step}`] : []), p.remote, sha]);
          break;
        } catch {
          debug.log('fleet.worktree', 'fetch-failed', { head: sha, attempt, timeoutMs: p.timeoutMs, history });
          if (attempt === 1) throw Error('pinned SHA fetch failed after two attempts');
        }
      }
    };
    for (const sha of [head, ...(repair ? [repair] : [])]) {
      if (!/^[a-f0-9]{40}$/.test(sha)) throw Object.assign(Error('a name'), { named: sha });
      try { call(['cat-file', '-e', `${sha}^{commit}`]); } catch { fetch(sha, false); }
    }
    if (repair) {
      for (let round = 0; ; round++) {
        try { call(['merge-base', head, repair]); break; } catch { /* bounded shallow-history repair */ }
        if (round >= p.rounds || call(['rev-parse', '--is-shallow-repository']) !== 'true') throw Error('repair merge-base unavailable within history policy');
        fetch(head, true);
        fetch(repair, true);
      }
    }
    debug.log('fleet.worktree', 'base-ready', { head, repair });
    baseReady = true;
    return ready();
  } catch (error) {
    if (baseReady) throw error;
    // Do not include raw transport stderr: it can contain credentials.
    debug.log('fleet.worktree', 'base-sync-failed', { head, repair });
    const named = (error as { named?: string }).named;
    throw new Error('git worktree base sync failed — ' + (named !== undefined ? `the base is a name, not a commit: ${named}` : 'pinned base/history unavailable'), { cause: error });
  } finally { release?.(); }
}
