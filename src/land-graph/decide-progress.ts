import { join } from 'node:path';
import { dirtyItems, readTickProgress, writeTickProgress, type TickProgress } from '../kit/loop-tick-budget/index.js';
import type { DecideCacheEntry } from './incremental-decide.js';
import type { PrInfo } from './land-graph.js';

// The durable verdict cache is authoritative, including after a crash between the two writes.
// Same-head changes (holds, receipts, base, finisher) are resolved lazily in the ordered pass.
export function decideProgress(home: string, prs: readonly PrInfo[], entries: Record<string, DecideCacheEntry>,
  tickId: string, clock: () => number, report: (error: string) => void) {
  const file = join(home, 'tick-progress.json');
  const done: Record<string, string> = {};
  const items = prs.map(({ number, head }, rank) => {
    const key = String(number);
    if (entries[key]) done[key] = entries[key].head;
    return { key, fingerprint: head, rank };
  });
  const pending = new Set(dirtyItems(items, { done }).map(i => i.key));
  const stamp = () => new Date(clock()).toISOString();
  const startedAt = stamp();
  const p: TickProgress = {
    v: 1, tickId, startedAt, heartbeatAt: startedAt, cursor: null, done,
    processed: 0, dirty: pending.size, deferred: pending.size, deferredTicks: readTickProgress(file)?.deferredTicks ?? 0,
  };
  function save() {
    p.deferred = pending.size;
    p.dirty = p.processed + p.deferred;
    try { writeTickProgress(file, p); }
    catch (e) { report(`decide progress write failed: ${String(e).slice(0, 120)}`); }
  }
  save();
  return {
    headDirty: (key: string) => pending.has(key),
    mark(key: string) { pending.add(key); delete done[key]; },
    begin(key: string) { p.cursor = key; save(); },
    finish(entry: DecideCacheEntry) {
      const key = String(entry.pr);
      pending.delete(key);
      done[key] = entry.head;
      p.processed++;
      p.heartbeatAt = stamp();
      p.cursor = null;
      save();
    },
    end() {
      p.cursor = null;
      p.endedAt = stamp();
      p.deferredTicks = pending.size ? p.deferredTicks + 1 : 0;
      save();
    },
  };
}
