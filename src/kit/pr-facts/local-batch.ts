import { mainReceiptBudget } from '../../land-graph/main-receipt-budget.js';
/**
 * JUDGE-FACTS-LOCAL-BATCH — a merged PR's signing facts come from the local git mirror, many PRs per pass.
 *
 * S: 12-22 11:16 KST — 671 of 684 unsigned cells said «Waiting for PR facts» on every tick. 784 of the 846 unread PRs had no
 *    `landed` row in the land ledger (the train and direct merges write none), so no job was ever submitted for them and no
 *    row could be cached: 637 cells could never be judged. The rest cost one GraphQL read and one fleet job per PR although
 *    5 077 PR metas were already cached on this host.
 * C: a merged PR never changes. Its head, own diff and scenes are in git; only title/body/labels need GitHub, once, many PRs per call.
 * A: after the tick has signed what was ready, one pass (bounded by judging.yaml pr_facts_cache.local_batch_sec) fetches the
 *    pull refs in one git call and publishes rows into the signing cache in short locked chunks. Without a ledger row the head
 *    is GitHub's merged head AND must equal the fetched pull ref — anything else stays unread.
 * 세 얼굴: 관측 = desk event `facts-local` / 판단 근거 = pull ref ⊕ PR meta ⊕ judging.yaml / 수복과 인계 = an unread PR is retried next tick.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { runGhCliWithResult } from '../../git-fs/gh-cli.js';
import { collectPrFacts, type CollectorDeps, type PrMeta } from '../../judge-butler/collector.js';
import { writeTickRecord } from '../tick-clock/progress.js';
import type { DeskStore } from '../gate-desk/index.js';
import { SHA40 } from '../smart-merge/delta.js';
import { judgeMirror } from './judge-mirror.js';
import { judgeLimits, readMetaPr, writeMetaPr } from './meta-batch.js';
import type { signingCache } from './sign-cache.js';
import { receiptDeltaVerdict } from './worker.js';
import { evidencePrRefs } from '../../release-loop/green-triage.js';
import { bindsCell } from '../../land-graph/cell-link.js';
import { bindingOf } from '../../land-graph/pr-binding.js';
import { loadPrFactsCachePolicy } from './sign-cache.js';

const CHUNK = 15; // not-policy: PRs per sign-cache lock (the desk breaks a lock held for 30 s)
const REFS_PER_FETCH = 400; // not-policy: pull refs on one git command line
const KEEP_MS = 30 * 86_400_000; // not-policy: a kept answer of git, made again when it is gone
const AGAIN_MS = 3_600_000; // not-policy: a PR tried in vain keeps its place again after this time
const WINDOW = 400; // not-policy: PRs one pass looks at, one fetch of pull refs

/** The part of the list that this pass looks at: in the caller's order, the PRs that were tried in vain within the hour behind the others. On 12-29 every pass checked all
 *  2,100 PRs again; that took the whole pass, and one packet of 15 went out. */
function window(all: readonly number[], late: (pr: number) => boolean, size: number): { wanted: number[]; rest: number[] } {
  if (all.length <= size) return { wanted: [...all], rest: [] };
  const order = [...all.filter(pr => !late(pr)), ...all.filter(late)];
  return { wanted: order.slice(0, size), rest: order.slice(size) };
}

type Rest = Omit<PrMeta, 'files'> & { readonly head: string; readonly base: string; readonly changedFiles: number };

/** What GitHub said about one batch · `refused` = it did not answer (cooldown · limit · failure): ask nothing more this pass. */
export interface MergedRead { readonly rows: ReadonlyMap<number, Rest>; readonly refused: boolean }

/** JUDGE-FACTS-GRAPHQL-BATCH: many merged PRs in one GraphQL call. One REST call per PR sent 60–200 calls in a row, which
 *  kept asking after GitHub had begun to refuse (12-22 19:55 KST: 200 asked, none read). Files come from git. */
export function mergedPrsAtOnce(cwd: string, prs: readonly number[], run: typeof runGhCliWithResult = runGhCliWithResult): MergedRead {
  const rows = new Map<number, Rest>();
  const fields = prs.map(n => `p${n}:pullRequest(number:${n}){number state headRefOid headRefName baseRefOid baseRefName title body changedFiles additions deletions labels(first:100){nodes{name}}}`);
  try {
    const r = run(['api', 'graphql', '-F', 'owner={owner}', '-F', 'repo={repo}', '-f', `query=query($owner:String!,$repo:String!){repository(owner:$owner,name:$repo){${fields.join(' ')}}}`], { cwd, timeoutMs: 30_000 });
    // gh exits 1 when one alias is unknown and still prints the others: the data decides, not the exit code.
    const data = r.refused ? null : JSON.parse(r.stdout.toString('utf8') || 'null')?.data?.repository;
    if (!data) return { rows, refused: true };
    for (const pr of prs) {
      const p = data[`p${pr}`];
      if (p?.number !== pr || p.state !== 'MERGED' || !SHA40.test(p.headRefOid) || !SHA40.test(p.baseRefOid) ||
          !Number.isSafeInteger(p.changedFiles) || !Number.isSafeInteger(p.additions) || !Number.isSafeInteger(p.deletions) ||
          typeof p.headRefName !== 'string' || typeof p.baseRefName !== 'string' || typeof p.body !== 'string' || typeof p.title !== 'string' ||
          !Array.isArray(p.labels?.nodes) || !p.labels.nodes.every((l: { name?: unknown }) => typeof l?.name === 'string')) continue;
      rows.set(pr, { head: p.headRefOid, headRef: p.headRefName, base: p.baseRefOid, baseRef: p.baseRefName, title: p.title, body: p.body, state: 'MERGED',
        labels: (p.labels?.nodes ?? []).map((l: { name: string }) => l.name), changedFiles: p.changedFiles, additions: p.additions, deletions: p.deletions });
    }
    return { rows, refused: false };
  } catch { return { rows, refused: true }; }
}

export interface LocalFactsDeps {
  readonly store: Pick<DeskStore, 'withLock' | 'event'>;
  /** Opened again under each lock: another publisher may have written the cache file. */
  open(): { cache: ReturnType<typeof signingCache>; sources: CollectorDeps };
  readonly metaFile: string;
  readonly repo: string;
  readonly budgetMs: number;
  /** PRs GitHub may be asked for in one pass. */
  readonly restMax: number;
  readonly mirror?: (prs: number[]) => ReturnType<typeof judgeMirror>;
  readonly merged?: (prs: readonly number[]) => MergedRead;
  /** PRs per GitHub call (land-gh-reads.yaml judge_batch_size). */
  readonly perCall?: number;
  /** PRs per sign-cache lock. */
  readonly chunk?: number;
  /** PRs one pass looks at. */
  readonly window?: number;
  readonly now?: () => number;
  readonly undoRoot?: () => string;
}

/** Landed text is mutable even when its head and signing facts are unchanged. */
export function dueLandedText(d: LocalFactsDeps, sources: CollectorDeps, wanted?: ReadonlySet<number>, late: () => boolean = () => false): number[] {
  const cells = sources.cells;
  if (!cells) return [];
  const policy = loadPrFactsCachePolicy(), now = (d.now ?? Date.now)();
  const meta: Record<number, PrMeta | undefined> = {};
  const candidates = new Set<number>();
  for (const cell of cells) {
    if (late()) break; // the rest is due again in the next round
    if (cell.status !== 'yellow') continue;
    for (const pr of evidencePrRefs(cell.evidence ?? '')) {
      if (wanted && !wanted.has(pr)) continue;
      const row = meta[pr] ??= readMetaPr(d.metaFile, pr);
      if (!sources.merged.has(pr) || !row?.head || !row.files || row.body === undefined ||
          (sources.landedHead(pr) ?? row.head) !== row.head || now - (row.textReadAt ?? 0) <= policy.landedTextRefreshMin * 60_000) continue; // source: #55043
      const binding = bindingOf(pr, row, { cells, ...(sources.pipelineCells ? { pipeline: sources.pipelineCells } : {}),
        ...(sources.trail ? { trail: sources.trail } : {}), ...(sources.policy ? { policy: sources.policy } : {}) });
      if (binding && !bindsCell(binding, cell.id, sources.policy?.bases).ok) candidates.add(pr);
    }
  }
  return [...candidates].sort((a, b) => (meta[a]?.textReadAt ?? 0) - (meta[b]?.textReadAt ?? 0) || a - b).slice(0, policy.landedTextRefreshMax);
}

/** Collect in the caller's order until the budget ends. Unfinished PRs are simply asked again by the next tick.
 *  Slow answers never empty a pass: what GitHub said is saved and published after each call, its reads start only in the first half of
 *  the budget, and one chunk of the PRs already read goes out even when the budget is gone. A PR tried in vain is put after others
 *  for an hour (written to `facts-tried.json`) when the list is longer than one pass looks at; the callers put it behind the ones not tried since (read-order.ts, facts-reader.ts), so the end of the list is reached. */
export function collectLocalFacts(d: LocalFactsDeps, asked: Iterable<number>) {
  const now = d.now ?? Date.now, start = now();
  const mainLimit = mainReceiptBudget(now);
  const hasTime = (share = 1) => now() - start < d.budgetMs * share;
  const chunk = d.chunk ?? CHUNK;
  const mirrorOf = d.mirror ?? (prs => judgeMirror(d.repo, prs));
  const mergedOf = d.merged ?? (batch => mergedPrsAtOnce(d.repo, batch));
  const initial = d.open();
  const published = initial.cache;
  // Read the mirror's ref afresh for each collection pass (and each completed read). It may move during a batch fetch.
  const mainMirror = mirrorOf([]);
  const mainAt = () => mainMirror.main?.() ?? null;
  const ownChangeSettled = (then: string, landing: string | undefined) => !!mainMirror.settled?.(then, landing);
  const sources: CollectorDeps = { ...initial.sources, ownChangeMain: mainAt, ownChangeSettled };
  const triedFile = join(dirname(d.metaFile), 'facts-tried.json');
  let tried: Record<string, number> = {};
  try { tried = JSON.parse(readFileSync(triedFile, 'utf8')) as Record<string, number>; } catch { /* the first pass has no record */ }
  const attempt = new Set<number>();
  const all = [...new Set(asked)], late = (pr: number) => tried[pr] !== undefined && start - tried[pr]! < AGAIN_MS, { wanted, rest } = window(all, late, d.window ?? WINDOW);
  const wantedSet = new Set(wanted);
  const refresh = dueLandedText(d, sources, wantedSet), refreshSet = new Set(refresh);
  const prs = wanted.filter(pr => sources.merged.has(pr) && (refreshSet.has(pr) || !(published.tier(pr, sources) === 'reuse' && published.cached(pr, sources)))); // keep caller's priority order
  published.flushSlice(); // the selection pass may have earned receipt marks even when there is no work
  const stats = { asked: prs.length + rest.length, published: 0, rest: 0, calls: 0, refused: false, unread: 0 };

  /** `again` = read and saved, and due once more in the next round: the text that replaces a lost check may change (sign-cache.ts `tier`).
   *  They counted as unread, so every pass read them once more and the PRs behind them waited (12-28 23:58–00:28: 33 of 58). */
  const out = new Set<number>(), again = new Set<number>();
  const swept = new Set<string>();
  /** What git said about a landed PR, kept on disk. Its head never changes, and `settled` says that a later main cannot change the answer either. */
  const kept = <T>(kind: 'own-change' | 'receipt-delta', pr: number, key: string, mirror: ReturnType<typeof mirrorOf>, live: CollectorDeps, read: () => T | null, whole: (value: T) => boolean): T | null => {
    const main = mainAt();
    const same = (then: string | null) => !!then && (then === main || ownChangeSettled(then, live.merged.get(pr)));
    if (!main || (mirror.main && mirror.main() !== main && !same(main))) return null;
    const dir = join(dirname(d.metaFile), kind, createHash('sha256').update(d.repo).digest('hex')), file = join(dir, `${pr}-${key}.json`);
    try {
      const row = JSON.parse(readFileSync(file, 'utf8'));
      if (Date.now() - statSync(file).mtimeMs <= KEEP_MS && row?.version === 2 && row.pr === pr && row.head === key && typeof row.main === 'string' && same(row.main) && whole(row.text)) return row.text as T;
    } catch { /* missing or broken cache is retried */ }
    const value = read();
    if (value === null || ((mainAt() !== main || (mirror.main && mirror.main() !== main)) && !ownChangeSettled(main, live.merged.get(pr)))) return null;
    if (whole(value)) try {
      mkdirSync(dir, { recursive: true });
      // A text nobody made again for 30 days is dropped, looked for once a pass; it is read from git when it is asked for.
      if (!swept.has(dir)) { swept.add(dir); for (const old of readdirSync(dir)) if (Date.now() - statSync(join(dir, old)).mtimeMs > KEEP_MS) rmSync(join(dir, old), { force: true }); }
      writeTickRecord(file, { version: 2, pr, head: key, main, text: value });
    } catch { /* retry after a failed cache write */ }
    return value;
  };
  const publish = (batch: number[], mirror: ReturnType<typeof mirrorOf>) => {
    for (let i = 0; i < batch.length && (i === 0 || hasTime()); i += chunk) d.store.withLock('sign-cache', () => {
      const { cache, sources: live } = d.open();
      collectPrFacts(batch.slice(i, i + chunk), { ...live, ownChangeMain: mainAt, ownChangeSettled, mainReceiptBudget: mainLimit, signingCache: cache, deferMissingMeta: true, prMeta: () => null,
        ownChange: (pr, head) => {
          if (!Number.isSafeInteger(pr) || pr <= 0 || !SHA40.test(head)) return null;
          return kept('own-change', pr, head, mirror, live, () => mirror.ownChange(pr, head), text => typeof text === 'string');
        },
        receiptDelta: (pr, old, head) => {
          const delta = kept('receipt-delta', pr, `${old}-${head}`, mirror, live, () => mirror.delta(pr, old, head),
            facts => !!facts && typeof facts === 'object' && facts.ownDiffEqual !== null && facts.mainMergesOnly !== null && facts.ownFilesChanged !== null) ?? mirror.delta(pr, old, head);
          return delta && receiptDeltaVerdict({ receiptHead: old, head, ...delta });
        } });
      cache.flushRows();
      const seen = { ...live, ownChangeMain: mainAt, ownChangeSettled };
      for (const pr of batch.slice(i, i + chunk)) if (cache.tier(pr, seen) === 'reuse') out.add(pr);
        else if (cache.cached(pr, seen)?.mainReceiptProof) { out.add(pr); again.add(pr); }
        else attempt.add(pr);
    });
  };

  const meta: Record<string, PrMeta | undefined> = {};
  for (const pr of prs) meta[pr] = readMetaPr(d.metaFile, pr);
  const complete = (pr: number) => { const m = meta[pr]; return !!m?.head && !!m.files && m.body !== undefined && (sources.landedHead(pr) ?? m.head) === m.head; };
  const known = prs.filter(pr => !refreshSet.has(pr) && complete(pr));
  const readFromGitHub = (cold: number[], share: number) => {
    const wanted = cold.slice(0, d.restMax - stats.rest), perCall = d.perCall ?? judgeLimits().size;
    for (let i = 0; i < wanted.length && hasTime(share) && !stats.refused; i += perCall) {
      const batch = wanted.slice(i, i + perCall), answer = mergedOf(batch), read = new Map<number, Rest>();
      stats.calls++; stats.rest += batch.length;
      for (const pr of batch) attempt.add(pr);
      stats.refused = answer.refused; // one refusal ends the pass: the next tick asks again
      for (const [pr, row] of answer.rows) if ((sources.landedHead(pr) ?? (refreshSet.has(pr) ? meta[pr]?.head : row.head)) === row.head && typeof row.body === 'string') read.set(pr, row);
      if (!read.size) continue;
      const mirror = mirrorOf([...read.keys()]);
      const fresh: Record<string, PrMeta> = {};
      for (const [pr, row] of read) {
        const files = mirror.head(pr) === row.head ? mirror.paths(row.base!, row.head) : null;
        if (files && files.length === row.changedFiles) fresh[pr] = { ...row, files, textReadAt: now() };
      }
      if (Object.keys(fresh).length) {
        d.store.withLock('sign-cache', () => {
          for (const prKey of Object.keys(fresh)) {
            const pr = Number(prKey);
            if (JSON.stringify(readMetaPr(d.metaFile, pr)) !== JSON.stringify(meta[pr])) delete fresh[prKey];
            else writeMetaPr(d.metaFile, pr, fresh[prKey]!);
          }
        });
        publish(Object.keys(fresh).map(Number), mirror);
      }
    }
  };
  // GitHub first: a few calls. After the cached PRs it got nothing in 7 of 14 passes on 12-22, whenever those used the whole budget.
  readFromGitHub(prs.filter(pr => refreshSet.has(pr) || !complete(pr)), 0.5);
  const moved: number[] = [];
  for (let i = 0; i < known.length && (i === 0 || hasTime()); i += REFS_PER_FETCH) {
    const group = known.slice(i, i + (hasTime() ? REFS_PER_FETCH : chunk)), mirror = mirrorOf(group);
    const verified = group.filter(pr => mirror.head(pr) === meta[pr]!.head);
    for (const pr of group) if (!verified.includes(pr)) { moved.push(pr); attempt.add(pr); }
    publish(verified, mirror);
  }
  readFromGitHub(moved, 1);
  stats.published = out.size;
  const at = now();
  mkdirSync(dirname(triedFile), { recursive: true });
  // Kept only for PRs that will be asked for again: a published or gone PR starts fresh.
  writeTickRecord(triedFile, Object.fromEntries([...prs.filter(pr => !out.has(pr) || again.has(pr)), ...rest].flatMap(pr => (attempt.has(pr) || again.has(pr) ? [[pr, at]] : tried[pr] ? [[pr, tried[pr]]] : []))));
  stats.unread = stats.asked - stats.published;
  d.store.event({ ev: 'facts-local', ...stats, ms: now() - start });
  const queued = new Set(prs);
  return { ...stats, more: rest.some(pr => !late(pr)), completed: [...out, ...wanted.filter(pr => sources.merged.has(pr) && !queued.has(pr))] };
}
