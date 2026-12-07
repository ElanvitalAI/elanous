import { SHA40 } from '../smart-merge/delta.js';
import { launchKey, submit, type DeskStore, type JobKinds } from '../gate-desk/index.js';
import type { CellIn, PrFacts } from '../../judge-butler/done-when.js';
import { collectPrFacts, type CollectorDeps, type ImmutableRead } from '../../judge-butler/collector.js';
import { prFactsJobParams, readVerifiedEnvelope, type PrFactsInput } from './envelope.js';

export function createPrFactsPort(d: {
  home: string;
  inputs: () => Pick<PrFactsInput, 'policyHash' | 'build' | 'main'> | null;
  desk: () => { store: DeskStore; kinds: JobKinds };
  by: string;
  prefetchMax: number;
  log: (outcome: string, row: { pr: number; head: string; old: string | null }) => void;
}): NonNullable<CollectorDeps['envelope']> {
  let prefetched = 0;
  return (pr, head, old, prefetch) => {
    const current = d.inputs();
    if (!current || !SHA40.test(current.build) || !SHA40.test(head) || (old && !SHA40.test(old))) return undefined;
    const result = readVerifiedEnvelope(d.home, { ...current, pr, head, old });
    d.log(result.status === 'reject' ? `reject:${result.why}` : result.status, { pr, head, old });
    if (result.status === 'hit') return result.envelope.result;
    if (prefetch && prefetched >= d.prefetchMax) return undefined;
    try {
      const { store, kinds } = d.desk();
      const kind = kinds.kinds.get('pr-facts');
      if (!kind) return undefined;
      const params = prFactsJobParams({ ...current, pr, head, old });
      const existing = store.read(launchKey(kind, params));
      // A corrupt/deleted result gets one repair offer. Running and failed jobs belong to the desk's retry policy.
      const regate = 'envelope-repair';
      if (!existing || (existing.status === 'done' && existing.params.regate !== regate)) {
        if (prefetch) prefetched++;
        submit(store, kinds, { kind: kind.id, by: d.by, params: existing ? { ...params, regate } : params }, Date.now());
      }
    } catch { /* desk failure cannot prevent the local read */ }
    return undefined;
  };
}

export function createFreshFacts(d: CollectorDeps, refs: (cell: CellIn) => Iterable<number>):
    (cell: CellIn, previous?: ReadonlyMap<number, PrFacts>) => ReadonlyMap<number, PrFacts> {
  const attempts = new WeakMap<ReadonlyMap<number, PrFacts>, Map<string, ImmutableRead>>();
  return (cell, previous) => {
    const reuse = previous && attempts.get(previous);
    const facts = reuse || new Map<string, ImmutableRead>();
    const result = collectPrFacts(refs(cell), d, { facts, reread: !!reuse });
    attempts.set(result, facts);
    return result;
  };
}
