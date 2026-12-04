// Kit gh-proxy · local answers (GH-QUOTA-BURN-1204 · 0.4.5 P0 · 대표 12-04 06:13·06:25 KST «GitHub API 는 로컬 git 에서 대부분 해결 ·
// 내부 캐시»). Both gh doors (the PATH shim door kit/gh-proxy/door.ts and the explicit gateway git-fs/gh-cli.ts) ask this first:
// a read that git (or the shared open-PR snapshot) answers exactly never reaches GitHub.
//   gh pr diff <N> [--name-only] [-R|--repo o/r]               → git ls-remote refs/pull/<N>/head ⊕ git diff <merge-base> <head>
//   gh api repos/<o>/<r>/compare/<A>...<B> --jq .merge_base_commit.sha → git merge-base <A> <B>
//   eln gh prs                                                  → the shared open-PR snapshot (JSON array · one GraphQL refresher)
//   eln gh pr <N>                                               → that PR's snapshot row (JSON) · not open → exit 1
// Every case needs the cwd to be a git checkout whose origin is the asked repository; anything else (other flags, other repo,
// an object git cannot fetch) answers null and the call goes to GitHub as before. git protocol traffic (ls-remote · fetch) costs
// no REST/GraphQL quota.
//
// 세 얼굴: 관측 = governor ledger row o=cache l=«local …» / 판단 근거 = the argv shape ⊕ the repo of the cwd / 수복과 인계 = null → the
// real gh (unchanged behaviour) · rollback = remove the two call sites.
import { spawnSync } from 'node:child_process';
import { readOpenPrSnapshotFile } from '../gh-governor/open-pr-snapshot.js';

export interface LocalAnswer { readonly status: number; readonly stdout: Buffer; readonly label: string }
export type LocalGit = (cwd: string, args: readonly string[], timeoutMs: number) => { status: number | null; stdout: string };
export type LocalOpenPrs = (cwd: string, slug: string | null) => ReadonlyArray<{ number: number; baseRefName?: string }> | null;

export const defaultLocalGit: LocalGit = (cwd, args, timeoutMs) => {
  // git-spawn-allow: GH-QUOTA-BURN-1204 read-only local answers (ls-remote · cat-file · fetch by sha · merge-base · diff) — the seam's retry/lock policy is for writes; a failure here returns null and the call goes to GitHub as before
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', timeout: timeoutMs, maxBuffer: 256 * 1024 * 1024 });
  return { status: r.status, stdout: r.stdout ?? '' };
};

const SHA = /^[0-9a-f]{40}$/i;
const SLUG = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/** owner/repo of the cwd's origin (GitHub URL) · null = not a GitHub checkout. */
export function originSlug(cwd: string, git: LocalGit = defaultLocalGit): string | null {
  const r = git(cwd, ['config', '--get', 'remote.origin.url'], 5_000);
  if (r.status !== 0) return null;
  return /github\.com[:/]([^/\s]+\/[^/\s]+?)(?:\.git)?\/?$/.exec(r.stdout.trim())?.[1] ?? null;
}

/** Make sure `sha` is a local commit: fetch it over the git protocol when absent (API 0). */
function ensureCommit(cwd: string, sha: string, git: LocalGit): boolean {
  if (git(cwd, ['cat-file', '-e', `${sha}^{commit}`], 5_000).status === 0) return true;
  return git(cwd, ['fetch', '-q', '--no-tags', '--no-write-fetch-head', 'origin', sha], 120_000).status === 0;
}

/** --repo / -R value and the remaining argv (null when a flag outside `allowed` is present). */
function splitRepo(rest: readonly string[], allowed: ReadonlySet<string>): { repo: string | null; flags: string[]; positional: string[] } | null {
  let repo: string | null = null; const flags: string[] = []; const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    if (a === '-R' || a === '--repo') { repo = rest[++i] ?? ''; continue; }
    if (a.startsWith('--repo=')) { repo = a.slice(7); continue; }
    if (a.startsWith('-')) { if (!allowed.has(a)) return null; flags.push(a); continue; }
    positional.push(a);
  }
  return { repo, flags, positional };
}

/** The snapshot FILE only (never a refresh — the doors stay as fast as gh): rows younger than `maxAgeMs` · else null. */
export const snapshotFileOpenPrs = (stateRoot: string, nowMs: number, maxAgeMs: number): LocalOpenPrs => (_cwd, slug) => {
  const f = readOpenPrSnapshotFile(stateRoot, { slug });
  return f && nowMs - f.fetchedAt <= maxAgeMs ? f.prs : null;
};

export interface LocalAnswerDeps { readonly git?: LocalGit; readonly openPrs?: LocalOpenPrs }

/** The local answer for one gh argv run in `cwd` · null = ask GitHub. */
export function localGhAnswer(args: readonly string[], cwd: string, d: LocalAnswerDeps = {}): LocalAnswer | null {
  const git = d.git ?? defaultLocalGit;
  try {
    // eln-only cache reads (not gh commands): `eln gh prs` · `eln gh pr <N>`
    if (args[0] === 'prs' || (args[0] === 'pr' && /^\d+$/.test(args[1] ?? '') && args.length === 2)) {
      const sp = splitRepo(args.slice(args[0] === 'prs' ? 1 : 2), new Set());
      if (!sp || !d.openPrs) return null;
      const slug = sp.repo ?? originSlug(cwd, git);
      const rows = d.openPrs(cwd, slug);
      if (!rows) return null;
      if (args[0] === 'prs') return { status: 0, stdout: Buffer.from(`${JSON.stringify(rows)}\n`), label: 'local prs' };
      const row = rows.find(r => r.number === Number(args[1]));
      return row
        ? { status: 0, stdout: Buffer.from(`${JSON.stringify(row)}\n`), label: 'local pr' }
        : { status: 1, stdout: Buffer.from(`${JSON.stringify({ number: Number(args[1]), open: false, note: 'not in the open-PR snapshot (merged · closed · or not yet listed)' })}\n`), label: 'local pr' };
    }
    if (args[0] === 'pr' && args[1] === 'diff') {
      const sp = splitRepo(args.slice(2), new Set(['--name-only']));
      if (!sp || sp.positional.length !== 1 || !/^\d+$/.test(sp.positional[0]!)) return null;
      const slug = originSlug(cwd, git);
      if (!slug || (sp.repo && sp.repo !== slug)) return null;
      const n = Number(sp.positional[0]);
      const base = d.openPrs?.(cwd, slug)?.find(r => r.number === n)?.baseRefName || 'main';
      const ls = git(cwd, ['ls-remote', 'origin', `refs/pull/${n}/head`, `refs/heads/${base}`], 60_000);
      if (ls.status !== 0) return null;
      const refs = new Map(ls.stdout.trim().split('\n').map(l => l.split('\t')).map(([sha, ref]) => [ref ?? '', sha ?? '']));
      const head = refs.get(`refs/pull/${n}/head`) ?? ''; const tip = refs.get(`refs/heads/${base}`) ?? '';
      if (!SHA.test(head) || !SHA.test(tip) || !ensureCommit(cwd, head, git) || !ensureCommit(cwd, tip, git)) return null;
      const mb = git(cwd, ['merge-base', tip, head], 30_000);
      const from = mb.stdout.trim();
      if (mb.status !== 0 || !SHA.test(from)) return null;
      const diff = git(cwd, ['diff', ...(sp.flags.includes('--name-only') ? ['--name-only'] : []), from, head], 120_000);
      return diff.status === 0 ? { status: 0, stdout: Buffer.from(diff.stdout), label: 'local pr diff' } : null;
    }
    if (args[0] === 'api') {
      const endpoint = args[1] ?? '';
      const m = /^\/?repos\/([^/]+\/[^/]+)\/compare\/([0-9a-f]{40})\.\.\.([0-9a-f]{40})$/i.exec(endpoint);
      const rest = args.slice(2);
      const jq = rest.length === 2 && (rest[0] === '--jq' || rest[0] === '-q') ? rest[1] : null;
      if (!m || jq !== '.merge_base_commit.sha' || !SLUG.test(m[1]!)) return null;
      const slug = originSlug(cwd, git);
      if (!slug || slug.toLowerCase() !== m[1]!.toLowerCase()) return null;
      if (!ensureCommit(cwd, m[2]!, git) || !ensureCommit(cwd, m[3]!, git)) return null;
      const mb = git(cwd, ['merge-base', m[2]!, m[3]!], 30_000);
      const sha = mb.stdout.trim();
      return mb.status === 0 && SHA.test(sha) ? { status: 0, stdout: Buffer.from(`${sha}\n`), label: 'local compare' } : null;
    }
  } catch { return null; }
  return null;
}
