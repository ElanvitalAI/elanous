// OPS-VALUES-LEDGER-DOORS — the cache snapshot checksum (one small file so a reviewer sees it whole · r1c).
// Covers rev ⊕ fetchedAt ⊕ source ⊕ every value row (canonical key order at every depth · rows sorted by key): a hand edit of any of
// them — including moving a stale snapshot's time forward — changes the checksum. It detects edits; it is not a signature.
import { createHash } from 'node:crypto';
import type { OpsCache } from './index.js';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const canon = (v: unknown): unknown => isObj(v) ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canon(v[k])])) : Array.isArray(v) ? v.map(canon) : v;

export function snapshotPayload(c: Pick<OpsCache, 'rev' | 'fetchedAt' | 'source' | 'values'>) {
  const rows = [...c.values].sort((a, b) => a.key.localeCompare(b.key)).map(canon);
  return { rev: c.rev, fetchedAt: c.fetchedAt, source: c.source, values: rows };
}

export function cacheChecksum(c: Pick<OpsCache, 'rev' | 'fetchedAt' | 'source' | 'values'>): string {
  return createHash('sha256').update(JSON.stringify(snapshotPayload(c))).digest('hex').slice(0, 32);
}
