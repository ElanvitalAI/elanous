// kit/work-pull/autopark-live — WIP-GUARD-AUTOPARK live reads (대표 12-01 06:1x «작업 완료 뒤 다음 배정이 빠르게 안 된다»): the
// open-PR snapshot FILE (kit/gh-governor — read as it lies, never refreshed: no gh call on this path), the local PR refs
// (`git for-each-ref <prefix>` in the local-git-latest checkout · default ~/elanous-hq/latest refs/remotes/pr), and the park
// marks (one park row per cell ⊕ PR ⊕ head in `<state>/steward/auto-park.jsonl`).
// 세 얼굴: 관측 = auto-park rows (work-next.jsonl ⊕ auto-park.jsonl) · 판단 근거 = cell-wait.ts autoParkOf · 수복과 인계 = a new
// head / red receipt / FAIL verdict makes the cell active again (no park) · unreadable sources = no park (the pre-fix WIP 1).
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { readLocalGitLatestState, readOpenPrSnapshotFile, type SnapshotTarget } from '../gh-governor/open-pr-snapshot.js';
import type { ParkPr } from './autopark.js';

/** The gh target (`--repo <slug>` · cwd) as the snapshot keys it (the same mapping as open-pr-pages readAllOpenPrs). */
export function snapshotTargetOf(target: { readonly cwd?: string; readonly args: readonly string[] }): SnapshotTarget {
  const slug = target.args[0] === '--repo' ? target.args[1] ?? null : null;
  return { slug, ...(target.cwd ? { cwd: target.cwd } : {}) };
}

/** Open PRs by number from the snapshot FILE · an absent / unreadable file = empty (nothing parks). */
export function readLocalOpenPrs(stateRoot: string, target: { readonly cwd?: string; readonly args: readonly string[] }): ReadonlyMap<number, ParkPr> {
  const out = new Map<number, ParkPr>();
  const f = readOpenPrSnapshotFile(stateRoot, snapshotTargetOf(target));
  for (const pr of f?.prs ?? []) {
    if (typeof pr.number !== 'number') continue;
    out.set(pr.number, { number: pr.number, head: typeof pr.headRefOid === 'string' ? pr.headRefOid : null, draft: pr.isDraft !== false }); // unknown draft flag = not ready (never parks)
  }
  return out;
}

export const DEFAULT_LATEST_CHECKOUT = join(homedir(), 'elanous-hq/latest');
export const DEFAULT_PR_REF_PREFIX = 'refs/remotes/pr';

/** `git for-each-ref` output → PR number → head sha (refs `<prefix>/<N>` only). */
export function parsePrRefs(text: string, prefix: string = DEFAULT_PR_REF_PREFIX): Map<number, string> {
  const out = new Map<number, string>();
  const p = prefix.replace(/\/+$/u, '');
  for (const line of text.split('\n')) {
    const [sha, ref] = line.trim().split(/\s+/u);
    if (!sha || !ref || !/^[0-9a-f]{40}$/iu.test(sha) || !ref.startsWith(`${p}/`)) continue;
    const n = ref.slice(p.length + 1);
    if (/^\d+$/u.test(n)) out.set(Number(n), sha.toLowerCase());
  }
  return out;
}

/** The local PR heads, read once on first use (one `git for-each-ref` · 5 s) · no checkout / git error = none. */
export function localParkHeads(stateRoot: string, target: { readonly cwd?: string; readonly args: readonly string[] }): () => ReadonlyMap<number, string> {
  let heads: Map<number, string> | undefined;
  return () => {
    if (heads) return heads;
    heads = new Map();
    try {
      const st = readLocalGitLatestState(stateRoot, snapshotTargetOf(target));
      const repo = st?.repo ?? DEFAULT_LATEST_CHECKOUT;
      const prefix = st?.prRefPrefix ?? DEFAULT_PR_REF_PREFIX;
      if (!existsSync(repo)) return heads;
      // WORK-NEXT-GIT-SINGLE-FLIGHT — one for-each-ref shared by every hand's poll (kit/git-read-cache · TTL pr_refs).
      const read = (): string | null => {
        const r = spawnSync('git', ['-C', repo, 'for-each-ref', '--format=%(objectname) %(refname)', prefix], { encoding: 'utf8', timeout: 5_000 });
        return r.status === 0 ? String(r.stdout) : null;
      };
      let out: string | null;
      try {
        const kit = require('../git-read-cache/index.js') as typeof import('../git-read-cache/index.js');
        out = kit.sharedRead(`pr-refs:${repo}:${prefix}`, { ttlMs: kit.gitReadTtlMs('pr_refs') }, read);
      } catch { out = read(); }
      if (out !== null) heads = parsePrRefs(out, prefix);
    } catch { /* no local refs → the snapshot head decides */ }
    return heads;
  };
}

export const autoParkMarksPath = (stateRoot: string): string => join(stateRoot, 'steward', 'auto-park.jsonl');

/** First time this cell ⊕ PR ⊕ head parks → append its mark and return true · seen before (or unwritable) → false. */
export function markAutoPark(path: string, row: { readonly at: string; readonly seat: string; readonly cell: string; readonly pr: number; readonly head12: string; readonly wait: string; readonly owner: string; readonly readyAt?: string }): boolean {
  try {
    if (existsSync(path)) {
      for (const line of readFileSync(path, 'utf8').split('\n')) {
        if (!line) continue;
        try { const r = JSON.parse(line) as { cell?: unknown; pr?: unknown; head12?: unknown }; if (r.cell === row.cell && r.pr === row.pr && r.head12 === row.head12) return false; } catch { /* torn line */ }
      }
    }
    mkdirSync(dirname(path), { recursive: true });
    appendFileSync(path, `${JSON.stringify(row)}\n`);
    return true;
  } catch { return false; }
}
