// The resident pulse is synchronous. Use the kit's dirty ordering and durable cursor
// around each dispatch, with the pulse deadline (including observation time).
import { dirtyItems, readTickProgress, writeTickProgress, type TickProgress } from '../loop-tick-budget/index.js';
import type { dueSubAgents } from '../../guardian-agent/subagents.js';

type Due = ReturnType<typeof dueSubAgents>[number];

export function pulseBudget(file: string, at: string, start: number, budgetMs: number, clock: () => number, step: (name: string) => void = () => {}) {
  const previous = readTickProgress(file);
  // A completed dispatch is a spawn mark. Recover it even if the parent died
  // before merging its marks into guardian memory.
  const done = { ...previous?.done };
  const deferred: string[] = [];
  function* walk(due: Due[], beat: (count: number) => void, dispatched: (id: string) => boolean = () => true) {
    const dirty = dirtyItems(due.map((item, rank) => ({
      key: item.spec.id, fingerprint: at, rank, item,
    })), { done });
    const p: TickProgress = {
      v: 1, tickId: at, startedAt: new Date(start).toISOString(), heartbeatAt: new Date(start).toISOString(),
      done, cursor: null, processed: 0, dirty: dirty.length, deferred: dirty.length,
      deferredTicks: previous?.deferredTicks ?? 0,
    };
    for (const [index, { key, item, fingerprint }] of dirty.entries()) {
      if (clock() - start >= budgetMs) {
        deferred.push(...dirty.slice(index).map(i => i.key));
        break;
      }
      p.cursor = key;
      step(`sub:${key}`);
      writeTickProgress(file, p);
      yield item;
      p.cursor = null;
      if (!dispatched(key)) {
        deferred.push(key);
        continue;
      }
      done[key] = fingerprint;
      p.processed++;
      p.deferred--;
      p.heartbeatAt = new Date(clock()).toISOString();
      writeTickProgress(file, p);
      beat(p.processed);
    }
    p.deferred = deferred.length;
    p.deferredTicks = p.deferred ? p.deferredTicks + 1 : 0;
    p.endedAt = new Date(clock()).toISOString();
    writeTickProgress(file, p);
  }
  return { done, deferred, walk };
}
