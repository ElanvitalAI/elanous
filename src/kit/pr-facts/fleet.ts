import { join } from 'node:path';
import { batchMeta, readMetaPr, writeMetaPr } from './meta-batch.js';
import type { PrFactsEnvelope } from './envelope.js';
import { createHash } from 'node:crypto';
import { collectPrFacts, type CollectorDeps, type PrMeta } from '../../judge-butler/collector.js';
import { joinSceneCovers } from '../review-loop/proof.js';
import { BUTLER_SEAT } from '../../judge-butler/memory.js';
import type { PrFacts } from '../../judge-butler/done-when.js';
import { submit, type DeskStore, type JobKinds } from '../gate-desk/index.js';
import { prFactsJobParams } from './envelope.js';
import { judgeMirror } from './judge-mirror.js';
import { receiptDeltaVerdict } from './worker.js';
import { loadPrFactsCachePolicy } from './sign-cache.js';
import { withReceiptRound } from '../../land-graph/receipt-evidence.js';

type Cache = NonNullable<CollectorDeps['signingCache']>;
export function fleetFacts(d: { cache: Cache; sources: CollectorDeps; store: DeskStore; kinds: JobKinds;
  build: string | null; policyHash: string | null; main: string | null; version: string; eventCell?: string;
  /** `served` = a validated row was returned and only its refresh is due (the cell need not wait for it). */
  pending(pr: number, served?: boolean): void;
  priority?: ReadonlySet<number>; final?: boolean; deadline?: number; now?: () => number; observeSweep?: (row: { checked: number; deadlineLeft: number }) => void }) {
  const read = (prs: Iterable<number>, sweep = false, mode: 'submit' | 'cache-only' | 'enqueue' = 'submit'): Map<number, PrFacts> => {
    // Reading the saved rows takes no desk lock. The facts reader holds it while it asks git, longer than a judge waits, and the wait ended the whole
    // round (12-26). A save merges the rows of both writers under its own lock, and the last read before a signature asks every answer again.
    const locked = <T>(key: string, fn: () => T): T => (mode === 'cache-only' ? fn() : d.store.withLock(key, fn));
    const collect = () => locked('facts-submit', () => {
    const jobs: Record<string, string>[] = [];
    const result = locked('sign-cache', () => {
      // A pass is one full round. One-cell runs (95–190 an hour on 12-28) counted too, so «once per 60 passes» came every 20–40 min and each round
      // asked 1,200–1,500 unchanged pull requests again.
      if (sweep && !d.eventCell) d.cache.beginPass();
      const out = new Map<number, PrFacts>();
      const all = [...new Set(prs)];
      const cursor = sweep && mode === 'cache-only' ? d.cache.sweepCursor() : undefined;
      const start = cursor === undefined ? -1 : all.indexOf(cursor);
      const rotated = start > 0 ? [...all.slice(start), ...all.slice(0, start)] : all;
      const order = sweep && mode === 'cache-only' && d.priority ? [...rotated.filter(pr => d.priority!.has(pr)), ...rotated.filter(pr => !d.priority!.has(pr))] : rotated;
      const sliced = sweep && mode === 'cache-only';
      const policy = sliced ? loadPrFactsCachePolicy() : undefined, clock = d.now ?? Date.now;
      let sliceRows = 0, sliceAt = sliced ? clock() : 0;
      let firstLeft: number | undefined, checked = 0, deadlineLeft = 0;
      for (let index = 0; index < order.length; index++) {
        const pr = order[index]!;
        if (policy && sliceRows && (sliceRows >= policy.sweepSliceRows || clock() - sliceAt >= policy.sweepSliceSec * 1000)) {
          d.cache.setSweepCursor(firstLeft ?? pr);
          d.cache.flushSlice();
          sliceRows = 0; sliceAt = clock();
        }
        sliceRows++;
        if (mode !== 'enqueue') {
          const expired = sweep && mode === 'cache-only' && d.deadline !== undefined && (d.now ?? Date.now)() >= d.deadline;
          const tier = d.cache.tier(pr, d.sources, expired);
          if (expired && tier !== 'reuse') {
            firstLeft ??= pr; deadlineLeft++; d.pending(pr); continue;
          }
          if (tier !== 'reuse') checked++;
          const row = d.final ? d.cache.lookup(pr, d.sources, true) : d.cache.cached(pr, d.sources, tier === 'reuse');
          if (row) out.set(pr, row);
          if (tier === 'reuse' && row) continue;
          d.pending(pr, !!row);
          // During signing even constructing a job (generation token + desk lock) can wait.
          if (mode === 'cache-only') continue;
        }
        const head = d.sources.landedHead(pr);
        if (!head || !d.build || !d.policyHash || !d.main) continue;
        const token = factsToken(d.cache, pr);
        jobs.push({
          version: d.version, ...prFactsJobParams({ pr, head, old: null, build: d.build, policyHash: d.policyHash, main: d.main, factsToken: token }),
          ...(d.eventCell ? { eventCell: d.eventCell } : {}),
        });
      }
      if (sweep) {
        if (mode === 'cache-only') { d.cache.setSweepCursor(firstLeft); d.observeSweep?.({ checked, deadlineLeft }); }
        d.cache.flush(true);
      }
      return out;
    });
    for (const params of jobs) submit(d.store, d.kinds, { kind: 'pr-facts', by: BUTLER_SEAT, params }, Date.now());
    return joinSceneCovers(result, d.sources);
    });
    return sweep && !d.final ? withReceiptRound(collect) : collect();
  };
  if (!d.eventCell) return read;
  // ONE-CELL-RUN-READS-BEHIND-A-BUSY-LOCK: the facts reader holds the lock longer than a one-cell run waits, and the run ended without an answer. Its event
  // was gone with it (12-28 21:20–21:40: 20 of 48 runs). It now reads the saved rows, as the full round does; the last read before a signature stays the same.
  return (prs: Iterable<number>, sweep = false, mode: 'submit' | 'cache-only' | 'enqueue' = 'submit'): Map<number, PrFacts> => {
    const asked = [...prs];
    try { return read(asked, sweep, mode); }
    catch (e) {
      if (mode !== 'submit' || !/^gate-desk: lock \S+ busy$/u.test(e instanceof Error ? e.message : '')) throw e;
      return read(asked, false, 'cache-only');
    }
  };
}

/** The landed PR's text and files as headquarters already keeps them, for a job that runs where GitHub may not be readable. */
function keptMeta(d: CollectorDeps, pr: number, head: string): PrMeta | null {
  if (!d.cacheDir) return null;
  const row = readMetaPr(join(d.cacheDir, 'pr-meta.json'), pr);
  return row?.head === head && row.files?.length && row.body !== undefined ? row : null;
}

/** The executor snapshots HQ-owned ledger inputs; the body derives facts and never signs. */
export function snapshotSources(d: CollectorDeps, pr: number, head: string) {
  return { meta: keptMeta(d, pr, head), receipt: d.receipt(pr, head), older: d.olderReceiptHead?.(pr, head) ?? null,
    security: d.security(pr, head), review: d.contractReview?.(pr, head),
    terra: d.terra?.(pr, head) ?? null, postLand: d.securityPostLand?.() ?? false };
}
export async function collectFleetFacts(pr: number, head: string, source: ReturnType<typeof snapshotSources>, repo: string,
  metadata = batchMeta, mirror = judgeMirror(repo, [pr], repo)) {
  // Half of the servers could not read GitHub, and every such job ended «unavailable or moved» (2026-12-28).
  const kept = source.meta?.head === head ? source.meta : null;
  const meta = kept ?? (await metadata(repo, [pr], {}, 1, 1, Infinity, undefined, undefined, () => head, mirror.paths)).get(pr);
  if (!meta || meta.head !== head) throw new Error('PR metadata unavailable or moved');
  const facts = collectPrFacts([pr], { merged: new Map([[pr, head]]), landedHead: () => head, prMeta: () => meta,
    receipt: () => source.receipt, olderReceiptHead: () => source.older, security: () => source.security,
    contractReview: () => source.review!, terra: () => source.terra, securityPostLand: () => source.postLand,
    ownChange: mirror.ownChange, receiptDelta: (n, old, h) => {
      const delta = mirror.delta(n, old, h);
      return delta && receiptDeltaVerdict({ receiptHead: old, head: h, ...delta });
    },
  }).get(pr);
  if (!facts?.files || facts.diffReadFailed) throw new Error('Incomplete fleet facts');
  return { facts, meta };
}
export const factsToken = (cache: Cache, pr: number) => createHash('sha256').update(cache.token(pr)).digest('hex');
export type SigningFacts = { facts: PrFacts; meta: PrMeta; rules?: import('./rule-reads.js').RuleReads };

/** Called under the shared cache lock and the desk's attempt fence. Late bodies cannot overwrite newer generations. */
export function publishFleetFacts(cache: Cache, d: CollectorDeps, e: PrFactsEnvelope): boolean {
  const row = e.result.signing;
  if (!row || !d.cacheDir || factsToken(cache, e.pr) !== e.factsToken || d.landedHead(e.pr) !== e.head ||
      row.facts.pr !== e.pr || row.facts.ledgerHead !== e.head || row.meta.head !== e.head || !row.facts.files || row.facts.diffReadFailed) return false;
  writeMetaPr(join(d.cacheDir, 'pr-meta.json'), e.pr, row.meta);
  if (cache.publishRules(row.rules, () => { cache.begin(e.pr, 'collect', () => e.main)(row.facts, true); return true; }) !== true) return false;
  cache.flush(true);
  return true;
}
