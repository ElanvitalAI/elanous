import { landedReadPolicyPath, liveLandedReadPolicy } from '../../land-graph/landed-local.js';
import { withOpsValues } from '../ops-values/reader.js';
import { parse } from 'yaml';
import { runGhCliWithResultAsync } from '../../git-fs/gh-cli.js';
import { readFileSync, statSync } from 'node:fs';
import { tickTimeoutMs } from '../tick-clock/index.js';
import type { PrMeta } from '../../judge-butler/collector.js';

let last: { key: string; rows: Record<string, PrMeta> } | undefined;
export function readMeta(path: string): Record<string, PrMeta> {
  try {
    const st = statSync(path);
    const key = JSON.stringify([path, st.ino, st.size, st.ctimeMs]);
    if (last?.key !== key) last = { key, rows: JSON.parse(readFileSync(path, 'utf8')) };
    return last.rows;
  } catch { return {}; }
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
