import { mkdirSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { readMeta } from './meta-batch.js';
import type { PrFactsEnvelope } from './envelope.js';
import { createHash } from 'node:crypto';
import { collectPrFacts, type CollectorDeps, type PrMeta } from '../../judge-butler/collector.js';
import { joinSceneCovers } from '../review-loop/proof.js';
import { BUTLER_SEAT } from '../../judge-butler/memory.js';
import type { PrFacts } from '../../judge-butler/done-when.js';
import { submit, type DeskStore, type JobKinds } from '../gate-desk/index.js';
import { prFactsJobParams } from './envelope.js';
import { batchMeta } from './meta-batch.js';
import { judgeMirror } from './judge-mirror.js';
import { receiptDeltaVerdict } from './worker.js';

type Cache = NonNullable<CollectorDeps['signingCache']>;
export function fleetFacts(d: { cache: Cache; sources: CollectorDeps; store: DeskStore; kinds: JobKinds;
  build: string | null; policyHash: string | null; main: string | null; version: string; eventCell?: string;
  /** `served` = a validated row was returned and only its refresh is due (the cell need not wait for it). */
  pending(pr: number, served?: boolean): void }) {
  return (prs: Iterable<number>, sweep = false, mode: 'submit' | 'cache-only' | 'enqueue' = 'submit'): Map<number, PrFacts> => d.store.withLock('facts-submit', () => {
    const jobs: Record<string, string>[] = [];
    const result = d.store.withLock('sign-cache', () => {
      if (sweep) d.cache.beginPass();
      const out = new Map<number, PrFacts>();
      for (const pr of new Set(prs)) {
        if (mode !== 'enqueue') {
          const tier = d.cache.tier(pr, d.sources);
          const row = d.cache.cached(pr, d.sources, tier === 'reuse');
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
      if (sweep) d.cache.flush(true);
      return out;
    });
    for (const params of jobs) submit(d.store, d.kinds, { kind: 'pr-facts', by: BUTLER_SEAT, params }, Date.now());
    return joinSceneCovers(result, d.sources);
  });
}

/** The executor snapshots HQ-owned ledger inputs; the body derives facts and never signs. */
export function snapshotSources(d: CollectorDeps, pr: number, head: string) {
  return { receipt: d.receipt(pr, head), older: d.olderReceiptHead?.(pr, head) ?? null,
    security: d.security(pr, head), review: d.contractReview?.(pr, head),
    terra: d.terra?.(pr, head) ?? null, postLand: d.securityPostLand?.() ?? false };
}
export async function collectFleetFacts(pr: number, head: string, source: ReturnType<typeof snapshotSources>, repo: string,
  metadata = batchMeta, mirror = judgeMirror(repo, [pr], repo)) {
  const batch = await metadata(repo, [pr], {}, 1, 1, Infinity, undefined, undefined, () => head, mirror.paths);
  const meta = batch.get(pr);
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
  const file = join(d.cacheDir, 'pr-meta.json');
  mkdirSync(d.cacheDir, { recursive: true });
  writeFileSync(file + '.tmp', JSON.stringify({ ...readMeta(file), [e.pr]: row.meta }));
  renameSync(file + '.tmp', file);
  if (cache.publishRules(row.rules, () => { cache.begin(e.pr)(row.facts, true); return true; }) !== true) return false;
  cache.flush(true);
  return true;
}
