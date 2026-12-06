// Kit gh-proxy · local answers (GH-QUOTA-BURN-1204 · 0.4.5 P0 · 대표 12-04 06:13·06:25 KST «GitHub API 는 로컬 git 에서 대부분 해결 ·
// 내부 캐시»). Both gh doors (the PATH shim door kit/gh-proxy/door.ts and the explicit gateway git-fs/gh-cli.ts) ask this first:
// a read that git (or the shared open-PR snapshot) answers exactly never reaches GitHub.
//   gh pr diff <N> [--name-only] [-R|--repo o/r]               → git ls-remote refs/pull/<N>/head ⊕ git diff <merge-base> <head>
//   gh api repos/<o>/<r>/compare/<A>...<B> --jq .merge_base_commit.sha → git merge-base <A> <B>
//   eln gh prs                                                  → the shared open-PR snapshot (JSON array · one GraphQL refresher)
//   eln gh pr <N>                                               → that PR's snapshot row (JSON) · not open → exit 1
//   gh pr view <N> --json <snapshot fields> [--jq .<f>] [-R o/r] → the snapshot row (fresh: any field · stale: stable fields
//                                                                  only) ⊕ head / base tip from git ls-remote (GH-PRVIEW-LOCAL-1206)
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

// ── gh pr view <N> --json … from the snapshot (GH-PRVIEW-LOCAL-1206 · 대표 12-06 13:0x «GitHub API 는 로컬에서 대부분 · 캐시») ──
// 12-06 12:26 KST: `pr view` was 960 of 1,334 GraphQL calls in one hour (governor ledger) — the Claude OP pane hit its own
// 400/h actor cap and light pregates HELD rc 75 while GitHub's own counter still had 4,683/5,000. Every field those readers ask
// (state · head · base · title · body · draft) is already in the shared open-PR snapshot; the head is re-read from git (API 0).

/** `--json` fields a snapshot row answers exactly. `files` is not one (the snapshot keeps paths only — gh adds additions/deletions). */
export const PR_VIEW_SNAPSHOT_FIELDS: ReadonlySet<string> = new Set([
  'number', 'state', 'isDraft', 'headRefOid', 'headRefName', 'baseRefName', 'baseRefOid', 'title', 'body', 'author', 'labels',
  'isCrossRepository', 'createdAt', 'updatedAt',
]);
/** Fields a STALE snapshot (its refresh refused or failed) may still answer: fixed at PR creation, or re-read from git (head). */
export const PR_VIEW_STABLE_FIELDS: ReadonlySet<string> = new Set(['number', 'headRefName', 'headRefOid', 'isCrossRepository', 'author', 'createdAt']);

export type ViewPrRow = { readonly number: number; readonly headRefOid?: string; readonly baseRefName?: string } & Readonly<Record<string, unknown>>;
/** The snapshot rows a `pr view` may answer from · fresh = inside ttl or just refreshed (false = a stale file kept after a refused /
 *  failed refresh) · null = no usable snapshot. */
export type LocalViewPrs = (cwd: string, slug: string | null) => { readonly rows: readonly ViewPrRow[]; readonly fresh: boolean } | null;

const SIMPLE_JQ = /^\.([A-Za-z][A-Za-z0-9]*)$/;

/** `gh pr view <N> --json <fields> [--jq|-q .<field>] [-R|--repo o/r]` answered from the snapshot · null = ask GitHub. */
function localPrView(args: readonly string[], cwd: string, git: LocalGit, viewPrs: LocalViewPrs): LocalAnswer | null {
  let repo: string | null = null; let json: string | null = null; let jq: string | null = null; const positional: string[] = [];
  const rest = args.slice(2);
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    const eq = a.indexOf('=');
    const [flag, inline] = a.startsWith('--') && eq > 0 ? [a.slice(0, eq), a.slice(eq + 1)] : [a, undefined];
    const value = (): string | null => inline ?? rest[++i] ?? null;
    if (flag === '-R' || flag === '--repo') { repo = value(); continue; }
    if (flag === '--json') { json = value(); continue; }
    if (flag === '--jq' || flag === '-q') { jq = value(); continue; }
    if (a.startsWith('-')) return null;
    positional.push(a);
  }
  if (positional.length !== 1 || !/^\d+$/.test(positional[0]!) || !json) return null;
  const fields = [...new Set(json.split(',').map(f => f.trim()).filter(Boolean))];
  if (fields.length === 0 || !fields.every(f => PR_VIEW_SNAPSHOT_FIELDS.has(f))) return null;
  const jqField = jq === null ? null : SIMPLE_JQ.exec(jq)?.[1] ?? '';
  if (jqField === '' || (jqField !== null && !fields.includes(jqField))) return null;
  const cwdSlug = originSlug(cwd, git);
  const slug = repo ?? cwdSlug;
  if (!slug || !SLUG.test(slug)) return null;
  const snap = viewPrs(cwd, slug);
  if (!snap) return null;
  if (!snap.fresh && !fields.every(f => PR_VIEW_STABLE_FIELDS.has(f))) return null;
  const n = Number(positional[0]);
  const row = snap.rows.find(r => r.number === n);
  if (!row) return null; // not in the open set (merged · closed · just opened · skipped) → GitHub knows
  const out: Record<string, unknown> = {};
  for (const f of fields) if (f !== 'headRefOid' && f !== 'baseRefOid') out[f] = row[f];
  if (fields.some(f => f !== 'headRefOid' && f !== 'baseRefOid' && row[f] === undefined)) return null;
  if (fields.includes('headRefOid') || fields.includes('baseRefOid')) {
    // The head (and the base tip) come from git — the snapshot may be up to ttl old; git ls-remote is GitHub's own ref, API 0.
    // Never a guessed oid: no git answer → GitHub (a force-push since the snapshot must not reach a land decision); an unknown
    // base name never defaults to main.
    const base = typeof row.baseRefName === 'string' ? row.baseRefName : '';
    if (fields.includes('baseRefOid') && !base) return null;
    const canGit = !!cwdSlug && cwdSlug.toLowerCase() === slug.toLowerCase();
    if (!canGit) return null;
    const ls = git(cwd, ['ls-remote', 'origin', `refs/pull/${n}/head`, ...(base ? [`refs/heads/${base}`] : [])], 60_000);
    if (ls.status !== 0) return null;
    const refs = new Map(ls.stdout.trim().split('\n').map(l => l.split('\t')).map(([sha, ref]) => [ref ?? '', sha ?? '']));
    const head = refs.get(`refs/pull/${n}/head`) ?? ''; const tip = base ? refs.get(`refs/heads/${base}`) ?? '' : '';
    if (fields.includes('headRefOid')) { if (!SHA.test(head)) return null; out.headRefOid = head; }
    if (fields.includes('baseRefOid')) { if (!SHA.test(tip)) return null; out.baseRefOid = tip; }
  }
  if (jqField !== null) {
    const v = out[jqField];
    if (v !== null && typeof v === 'object') return null; // gojq's object/array layout is not ours to imitate
    return { status: 0, stdout: Buffer.from(`${typeof v === 'string' ? v : JSON.stringify(v ?? null)}\n`), label: snap.fresh ? 'local pr view' : 'local pr view stale' };
  }
  const sorted = Object.fromEntries(Object.keys(out).sort().map(k => [k, out[k]])); // gh prints the asked fields sorted, compact
  return { status: 0, stdout: Buffer.from(`${JSON.stringify(sorted)}\n`), label: snap.fresh ? 'local pr view' : 'local pr view stale' };
}

export interface LocalAnswerDeps { readonly git?: LocalGit; readonly openPrs?: LocalOpenPrs; readonly viewPrs?: LocalViewPrs }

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
    if (args[0] === 'pr' && args[1] === 'view' && d.viewPrs) return localPrView(args, cwd, git, d.viewPrs);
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
