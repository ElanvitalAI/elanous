import { landedReadPolicyPath, liveLandedReadPolicy } from '../../land-graph/landed-local.js';
import { withOpsValues } from '../ops-values/reader.js';
import { parse } from 'yaml';
import { runGhCliWithResultAsync } from '../../git-fs/gh-cli.js';
import { mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { tickTimeoutMs } from '../tick-clock/index.js';
import type { GitRun } from '../../git-fs/smart-run.js';
import { writeTickRecord } from '../tick-clock/progress.js';
import type { PrMeta } from '../../judge-butler/collector.js';

/** The files a landing changed on main: the landed commit against its first parent. A moved file counts at both of its places, so a guarded
 *  file that got an ordinary name is still seen. */
export function readLandingFiles(git: GitRun, landingCommit: string): readonly string[] | null {
  if (!/^[0-9a-f]{40}$/iu.test(landingCommit)) return null;
  try {
    const r = git(['diff', '--name-only', '--no-renames', '-z', `${landingCommit}^1`, landingCommit]);
    return r.status === 0 ? r.stdout.split('\0').filter(Boolean) : null;
  } catch { return null; }
}

const readsOf = new WeakMap<GitRun, Map<string, readonly string[]>>();
/** What reads the landing of a PR here. The cache and the collector both ask, git answers once. */
export function landingReaderOf(d: { readonly landingFiles?: (pr: number, commit: string) => readonly string[] | null; readonly mainReceiptGit?: GitRun }) {
  const git = d.mainReceiptGit;
  if (d.landingFiles || !git) return d.landingFiles;
  const read = readsOf.get(git) ?? new Map<string, readonly string[]>();
  readsOf.set(git, read);
  return (_pr: number, commit: string) => {
    const files = read.get(commit) ?? readLandingFiles(git, commit);
    if (files) read.set(commit, files);
    return files;
  };
}

const landings = new Map<string, readonly string[]>(); // a commit never changes, so one read serves the whole process

/** Reads landings one by one, and after `single` of them all the `wanted` ones in one call: the first pass after an install asks for thousands
 *  (4,043 on 2026-12-26: about ten minutes one by one, some seconds at once). What the one call does not hold is still read by itself. */
export function landingFilesReader(git: GitRun, wanted: () => Iterable<string>, single = 20): (pr: number, landingCommit: string) => readonly string[] | null {
  let asked = 0, atOnce = false;
  return (_pr, commit) => {
    if (!landings.has(commit) && asked++ >= single && !atOnce) {
      atOnce = true;
      const commits = [...new Set(wanted())].filter(c => /^[0-9a-f]{40}$/iu.test(c) && !landings.has(c));
      try {
        const r = commits.length ? git(['log', '--no-walk=unsorted', '--diff-merges=first-parent', '--no-renames', '--name-only', '-z', '--format=%x01%H%x02', '--stdin'], { input: `${commits.join('\n')}\n` }) : undefined;
        if (r?.status === 0) for (const part of r.stdout.split('\u0001').slice(1)) {
          const [hash, files = ''] = part.split('\u0002');
          landings.set(hash!, files.split('\0').map(f => f.replace(/^\n+/u, '')).filter(Boolean));
        }
      } catch { /* read one by one below */ }
    }
    const known = landings.get(commit);
    if (known) return known;
    const files = readLandingFiles(git, commit);
    if (files) landings.set(commit, files);
    return files;
  };
}

/** Facts made before the files of the landing were read stay good when both lists hold the same files. Otherwise the PR is read again. */
export function factsOfLanding<F extends { readonly files: readonly string[] | null; readonly filesLanding?: string; readonly landingFilesUnread?: boolean }>(
  facts: F, landingCommit: string, landed: () => readonly string[] | null): F | undefined {
  if (facts.landingFilesUnread) return undefined;
  if (facts.filesLanding === landingCommit) return facts;
  const files = facts.files && landed(), old = new Set(facts.files ?? []);
  if (!files || files.length !== old.size || !files.every(f => old.has(f))) return undefined;
  return { ...facts, files, filesLanding: landingCommit };
}

export function prMetaDir(path: string): string {
  return path.endsWith('.json') ? path.slice(0, -5) : `${path}.d`;
}

/** One pull request. Its own file was tried just before, so a miss asks only the old single file: reading the whole folder again cannot find it
 *  and cost the judge about 150 of the 220 seconds of one signature (2026-12-26). */
export function readMetaPr(path: string, pr: number, read: (file: string) => string = file => readFileSync(file, 'utf8')): PrMeta | undefined {
  if (!Number.isSafeInteger(pr) || pr <= 0) return undefined;
  try {
    return JSON.parse(read(join(prMetaDir(path), `${pr}.json`))) as PrMeta;
  } catch {
    return legacyRows(path, read)[String(pr)];
  }
}

export function writeMetaPr(path: string, pr: number, row: PrMeta): void {
  if (!Number.isSafeInteger(pr) || pr <= 0) return;
  const dir = prMetaDir(path);
  mkdirSync(dir, { recursive: true });
  writeTickRecord(join(dir, `${pr}.json`), row);
}

let last: { key: string; rows: Record<string, PrMeta> } | undefined;
function legacyRows(path: string, read: (file: string) => string = file => readFileSync(file, 'utf8')): Record<string, PrMeta> {
  try {
    const st = statSync(path);
    const key = JSON.stringify([path, st.ino, st.size, st.ctimeMs]);
    if (last?.key !== key) last = { key, rows: JSON.parse(read(path)) };
    return last.rows;
  } catch { return {}; /* absent or unreadable legacy monolithic file */ }
}
export function readMeta(path: string, prs?: Iterable<number>): Record<string, PrMeta> {
  if (prs) {
    const rows: Record<string, PrMeta> = {};
    for (const pr of new Set(prs)) {
      const row = readMetaPr(path, pr);
      if (row) rows[String(pr)] = row;
    }
    return rows;
  }
  const rows: Record<string, PrMeta> = { ...legacyRows(path) };
  const dir = prMetaDir(path);
  try {
    for (const entry of readdirSync(dir)) {
      if (!entry.endsWith('.json')) continue;
      const pr = entry.slice(0, -5);
      if (!/^\d+$/u.test(pr)) continue;
      try { rows[pr] = JSON.parse(readFileSync(join(dir, entry), 'utf8')) as PrMeta; } catch { /* skip broken row */ }
    }
  } catch { /* absent per-PR directory */ }
  return rows;
}

export function writeMeta(path: string, rows: Record<string, PrMeta>, prs?: Iterable<number>): void {
  const keys = prs ? [...new Set(prs)].map(String) : Object.keys(rows);
  for (const key of keys) {
    const pr = Number(key), row = rows[key];
    if (!row || !Number.isSafeInteger(pr) || pr <= 0) continue;
    writeMetaPr(path, pr, row);
    const oldDir = `${path}.d`;
    mkdirSync(oldDir, { recursive: true });
    writeTickRecord(join(oldDir, `${pr}.json`), row);
  }
  if (!prs) writeTickRecord(path, rows);
}

export function judgeLimits() {
  const calls = liveLandedReadPolicy().readsPerRun;
  try {
    const doc = withOpsValues('land-gh-reads.yaml', parse(readFileSync(landedReadPolicyPath(), 'utf8'))) as { judge_batch_size: number };
    // GitHub connection ceiling and the judge alias contract.
    if (Number.isSafeInteger(doc.judge_batch_size)) return { calls, size: Math.max(1, Math.min(100, doc.judge_batch_size)) };
  } catch { /* unreadable policy: defer */ }
  return { calls: 0, size: 1 };
}

interface Node {
  baseRefOid: string; baseRefName: string; state: string; reviewDecision: string | null;
  labels: { nodes: { name: string }[] }; changedFiles: number; additions: number; deletions: number;
  number: number; headRefOid: string; title: string; body: string; headRefName: string;
  files: { nodes: { path: string }[]; pageInfo: { hasNextPage: boolean } };
}
async function graphql(cwd: string, query: string, timeout: number) {
  const result = await runGhCliWithResultAsync(['api', 'graphql', '-F', 'owner={owner}', '-F', 'repo={repo}', '-f', 'query=' + query],
    { cwd, timeoutMs: timeout, singleAttempt: true });
  if (result.refused || !result.stdout.length) return {}; // gh can return valid sibling aliases with a GraphQL error
  return JSON.parse(result.stdout.toString()).data.repository as Record<string, Node>;
}

// Each claimed chunk spends one land read, even on a governor refusal.
// A missing row stays out of the cache so the next run picks it up.
export async function batchMeta(cwd: string, prs: number[], cache: Record<string, PrMeta>, limit: number,
  parallel: number, budgetMs: number, run: (cwd: string, query: string, timeout: number) => Promise<Record<string, Partial<Node>>> = graphql, limits = judgeLimits(),
  landed: (pr: number) => string | null = () => null,
  paths?: (base: string, head: string) => string[] | null,
  observe?: (stats: { calls: number; deferred: number }) => void) {
  const deadline = Date.now() + budgetMs;
  const out = new Map<number, PrMeta>();
  const missing = [...new Set(prs)].filter(n => {
    if (!Number.isSafeInteger(n) || n <= 0) return false;
    const m = cache[n];
    return !m?.head || !m.files || m.body === undefined || (landed(n) ?? m.head) !== m.head;
  }).slice(0, limit);
  const size = Math.max(1, Math.min(100, Math.trunc(limits.size)));
  const chunks = Math.min(limits.calls, Math.ceil(missing.length / size));
  let next = 0, stopped = false;
  async function lane() {
    while (!stopped && next < chunks) {
      const timeout = tickTimeoutMs(Math.min(deadline - Date.now(), 30_000));
      if (!(timeout > 0)) return;
      const start = next++ * size;
      const group = missing.slice(start, start + size);
      const fields = group.map(n => `p${n}:pullRequest(number:${n}){number headRefOid headRefName baseRefOid baseRefName
        state reviewDecision labels(first:100){nodes{name}} title body changedFiles additions deletions
        files(first:100){nodes{path} pageInfo{hasNextPage}}}`);
      try {
        const data = await run(cwd, `query($owner:String!,$repo:String!){repository(owner:$owner,name:$repo){${fields.join(' ')}}}`, timeout);
        if (!data || !Object.keys(data).length) { stopped = true; return; }
        for (const n of group) {
          const p = data['p' + n];
          if (p?.number !== n || !Array.isArray(p.labels?.nodes) || typeof p.body !== 'string' ||
              !p.baseRefOid || !p.headRefOid || p.state !== 'MERGED' || (landed(n) ?? p.headRefOid) !== p.headRefOid) continue;
          const files = p.files?.pageInfo?.hasNextPage === false ? p.files.nodes?.map(f => f?.path)
            : p.files?.pageInfo?.hasNextPage ? paths?.(p.baseRefOid, p.headRefOid) : null;
          if (!files || files.length !== p.changedFiles || !files.every(Boolean)) continue;
          out.set(n, { head: p.headRefOid, files, title: p.title, body: p.body, headRef: p.headRefName,
            base: p.baseRefOid, baseRef: p.baseRefName, state: p.state, reviewDecision: p.reviewDecision,
            labels: p.labels.nodes.map(l => l.name), changedFiles: p.changedFiles, additions: p.additions, deletions: p.deletions });
        }
      } catch { stopped = true; }
    }
  }
  await Promise.all(Array.from({ length: Math.min(chunks, Math.max(1, parallel)) }, lane));
  observe?.({ calls: next, deferred: missing.length - out.size });
  return out;
}
