/**
 * Worker entrypoint for `land-facts` GATE-DESK jobs (`bun src/land-graph/decide-facts-worker.ts <params-json>`).
 * Runs on eligible worker hosts (excluding HQ & fleet) to collect per-PR facts for HQ pure `decide(facts)` reduce.
 */
import { spawnSync } from 'node:child_process';
import { LAND_FACTS_BEGIN, LAND_FACTS_END, LAND_FACTS_SCHEMA, type CollectedPrFacts } from './decide-fanout.js';

export function collectGitFacts(input: { pr: number; head: string; fp: string; mainSha: string | null; base?: string; baseSha?: string }, repo: string, upstream?: string): CollectedPrFacts {
  const git = (...args: string[]) => spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
  const run = (...args: string[]) => {
    const result = git(...args);
    if (result.status !== 0) throw new Error(`git ${args[0]} failed: ${result.stderr.trim()}`);
    return result.stdout.trim();
  };
  if (!input.mainSha) throw new Error('main commit unavailable for land-facts');
  for (const sha of [input.mainSha, input.head]) {
    if (git('cat-file', '-e', `${sha}^{commit}`).status === 0) continue;
    if (upstream) {
      if (sha === input.head) git('fetch', '--no-tags', '-q', upstream, `refs/pull/${input.pr}/head`);
      if (git('cat-file', '-e', `${sha}^{commit}`).status !== 0) git('fetch', '--no-tags', '-q', upstream, sha);
    }
    run('cat-file', '-e', `${sha}^{commit}`);
  }
  let baseRef = input.mainSha;
  if (input.baseSha) {
    if (git('cat-file', '-e', `${input.baseSha}^{commit}`).status !== 0 && upstream) git('fetch', '--no-tags', '-q', upstream, input.baseSha);
    baseRef = run('rev-parse', '--verify', `${input.baseSha}^{commit}`);
  } else if (input.base && input.base !== 'main') {
    if (upstream) {
      run('fetch', '--no-tags', '-q', upstream, `refs/heads/${input.base}`);
      baseRef = run('rev-parse', 'FETCH_HEAD');
    } else {
      baseRef = run('rev-parse', '--verify', `${input.base}^{commit}`);
    }
  }
  const base = run('merge-base', baseRef, input.head);
  const diff = git('diff', '--name-only', '-z', base, input.head);
  if (diff.status !== 0) throw new Error(`git diff failed: ${diff.stderr.trim()}`);
  const files = diff.stdout.split('\0').filter(Boolean);
  return { schema: LAND_FACTS_SCHEMA, pr: input.pr, head: input.head, fp: input.fp, mainSha: input.mainSha,
    receipt: null, olderReceiptHead: null, focused: null, hold: null, security: [], collectedAt: new Date().toISOString(),
    git: { files } };
}

export function parseLandFactsParams(raw: string): {
  pr: number;
  head: string;
  fp: string;
  mainSha: string | null;
  base?: string;
  baseSha?: string;
} | null {
  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return null;
  }
  const pr = Number(obj.pr);
  const head = typeof obj.head === 'string' ? obj.head.trim() : '';
  const fp = typeof obj.fp === 'string' ? obj.fp.trim() : '';
  const mainSha = typeof obj.main === 'string' && obj.main !== 'none' && obj.main.trim() ? obj.main.trim() : null;
  if (!Number.isSafeInteger(pr) || pr < 1 || !head || !fp) return null;
  const base = typeof obj.base === 'string' && obj.base ? obj.base : undefined;
  const baseSha = typeof obj.base_sha === 'string' && obj.base_sha ? obj.base_sha : undefined;
  return { pr, head, fp, mainSha, base, baseSha };
}

if (import.meta.main) {
  (async () => {
    const input = parseLandFactsParams(process.argv[2] ?? '{}');
    if (!input) throw new Error('Invalid land-facts worker inputs');
    const identity = process.env.ELANOUS_GATE_REPOSITORY_IDENTITY;
    const upstream = identity && !identity.includes('://') ? `https://${identity}` : identity;
    const facts = collectGitFacts(input, process.cwd(), upstream);
    console.log([LAND_FACTS_BEGIN, JSON.stringify(facts), LAND_FACTS_END].join('\n'));
  })().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
}
