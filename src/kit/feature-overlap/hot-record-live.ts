// kit/feature-overlap/hot-record-live — the live readers of the ONE overlap record (hot-record.ts) for REVIEW-LOOP (③c):
// «smart-merge 예상: auto|semantic» from the registry 3-way merge of this PR's head against each EARLIER in-flight PR's head on
// their shared hot files. Bounded git (fetch pull/<N>/head · show · merge-base) · every failure → that pair is skipped (null).
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { noLazyFetchEnv } from '../../git-fs/no-lazy-fetch.js';
import { mergeRegistry } from '../smart-merge/registry-merge.js';
import { appendHotRow, readHotRows, reviewForecast } from './hot-record.js';

const T = 30_000; // not-policy: git timeout of one bounded read
const PAIR_MAX = 6; // not-policy: pairs read per review save (the save path must stay short)
function git(cwd: string, args: string[], env: NodeJS.ProcessEnv = process.env): string | null {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', timeout: T, maxBuffer: 64 << 20, env });
  return r.status === 0 ? r.stdout : null;
}
/** Is the commit here? On a partial clone (the HQ's) a plain `cat-file -e` starts a fetch of its own for one that is not. */
const isHere = (repo: string, sha: string): boolean => git(repo, ['cat-file', '-e', `${sha}^{commit}`], noLazyFetchEnv()) !== null;
/** One pair verdict: registry files by key (mergeRegistry) · other text files by git merge-file (clean = auto). */
export function pairVerdict(path: string, base: string, mine: string, other: string): 'auto' | 'semantic' | null {
  const r = mergeRegistry(path, base, mine, other);
  if (r.ok) return 'auto';
  if (r.semantic) return 'semantic';
  // unparsable side / a non-append hunk: the land ladder may still merge it another way → unknown, never a guessed semantic
  if (/\.(json|ya?ml)$/i.test(path)) return null;
  const dir = mkdtempSync(join(tmpdir(), 'pair-verdict-'));
  try {
    const [a, b, c] = ['mine', 'base', 'other'].map(n => join(dir, n));
    writeFileSync(a!, mine); writeFileSync(b!, base); writeFileSync(c!, other);
    const m = spawnSync('git', ['merge-file', '-p', a!, b!, c!], { encoding: 'utf8', timeout: T });
    return m.status === 0 ? 'auto' : 'semantic';
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

/** Review-time forecast for `pr@head` (writes the record's `review` row) · null = the PR has no record. Never throws. */
export function liveReviewForecast(stateRoot: string, repo: string, pr: number, head: string, now = new Date()): { forecast: 'auto' | 'semantic'; finding: string | null } | null {
  try {
    const hotRows = readHotRows(stateRoot);
    if (!hotRows.length) return null;
    const heads = new Map<number, string | null>();
    const headOf = (n: number): string | null => {
      // Asking for the name costs one line; a fetch walks every ref, even for a head that is here (never FETCH_HEAD: another fetch would swap it).
      if (!heads.has(n)) {
        const now = git(repo, ['ls-remote', 'origin', `refs/pull/${n}/head`])?.split('\t')[0]?.trim() || null;
        const here = now !== null && (isHere(repo, now) || git(repo, ['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', 'origin', now]) !== null);
        heads.set(n, here ? now : null);
      }
      return heads.get(n)!;
    };
    const show = (ref: string, path: string) => git(repo, ['show', `${ref}:${path}`]) ?? '';
    // The pinned head comes from the PR API — the review checkout may not have it: fetch it once (else every pair's merge-base
    // fails, is skipped, and the forecast reads «auto» on zero compared pairs). ⛔ Only when a pair is actually compared: a PR
    // with no record (or no shared hot file) touches no git at all — on a blob:none promisor clone `cat-file -e <missing>`
    // lazily fetches from the network, and every review save (and every self-review unit test) paid that 30s+ round trip.
    let headReady = false;
    const ensureHead = (): void => {
      if (headReady) return;
      headReady = true;
      if (!isHere(repo, head)) git(repo, ['fetch', '--quiet', '--no-tags', 'origin', `pull/${pr}/head`]);
    };
    // a bound on the review save path: at most PAIR_MAX pairs are read (each ≤ 3 bounded git calls) — the rest are unknown
    let calls = 0;
    const r = reviewForecast(hotRows, pr, (path, other) => {
      if (++calls > PAIR_MAX) return null;
      ensureHead();
      const oh = headOf(other);
      if (!oh) return null;
      const base = git(repo, ['merge-base', head, oh])?.trim();
      if (!base) return null;
      return pairVerdict(path, show(base, path), show(head, path), show(oh, path));
    }, now);
    if (!r) return null;
    appendHotRow(stateRoot, r.row);
    return { forecast: r.forecast, finding: r.finding };
  } catch { return null; }
}
