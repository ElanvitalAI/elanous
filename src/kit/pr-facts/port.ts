import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SHA40 } from '../smart-merge/delta.js';
import { launchKey, submit, type DeskStore, type JobKinds } from '../gate-desk/index.js';
import type { CellIn, PrFacts } from '../../judge-butler/done-when.js';
import { collectPrFacts, type CollectorDeps, type ImmutableRead } from '../../judge-butler/collector.js';
import { prFactsJobParams, readEnvelopeMain, readVerifiedEnvelope, type PrFactsInput } from './envelope.js';

export function createPrFactsPort(d: {
  home: string;
  inputs: () => Pick<PrFactsInput, 'policyHash' | 'build' | 'main'> | null;
  desk: () => { store: DeskStore; kinds: JobKinds };
  by: string;
  prefetchMax: number;
  /** The active generation owns the expensive diff until its receipt arrives. */
  pending?(pr: number): void;
  log: (outcome: string, row: { pr: number; head: string; old: string | null }) => void;
  /** Test seam: the atomic key-list write (temp + rename). */
  writeKeys?: (file: string, text: string) => void;
  /** SMART-RECEIPT-ONE stale-overlap: did main's changes `fromMain..toMain` touch the PR's own files? false = proven no — the
   *  facts measured on `fromMain` stand and no job is re-queued · true / null (unreadable) / absent = measure on the new main. */
  overlap?: (pr: number, head: string, fromMain: string, toMain: string) => boolean | null;
}): NonNullable<CollectorDeps['envelope']> {
  let prefetched = 0;
  // PR-FACTS-SUPERSEDE (12-08 17:1x live: 2003 queued for 278 PRs — the key carries the main ref, so every main move queued one more
  // job per open PR and the old ones never left · input-flood clamp on the test lane): a fresh submit for a PR cancels that PR's
  // still-queued jobs of older inputs. Queued only — running / done jobs keep the desk's own rules.
  // Every port shares ONE per-PR key list in the desk (`pr-facts-by-pr/<pr>.keys`, rewritten under the desk lock
  // `pr-facts-pr-<pr>`), so a submit sees the keys other ports added. A key whose cancel failed stays on the list and is retried
  // by the next submit for that PR. The first submit for a PR without a list seeds it from one desk scan (cached per port,
  // set only after the whole scan succeeded).
  let queuedByPr: Map<string, string[]> | null = null;
  const mine = new Map<string, Set<string>>();
  const seed = (store: DeskStore, pr: string): string[] => {
    if (!queuedByPr) {
      const scanned = new Map<string, string[]>();
      for (const j of store.open()) if (j.kind === 'pr-facts' && j.status === 'queued' && typeof j.params.pr === 'string') {
        const keys = scanned.get(j.params.pr) ?? []; keys.push(j.key); scanned.set(j.params.pr, keys);
      }
      queuedByPr = scanned;
    }
    return queuedByPr.get(pr) ?? [];
  };
  // Queued → cancelled under the job's own lock: a job the desk launched after the scan (running) is left to the desk.
  const cancelIfQueued = (store: DeskStore, key: string, nowMs: number): void => store.withLock(key, () => {
    const cur = store.read(key);
    if (cur?.status !== 'queued') return;
    const at = new Date(nowMs).toISOString();
    store.write({ ...cur, status: 'cancelled', updatedAt: at, endedAt: at });
    store.event({ ev: 'cancelled', key, why: 'pr-facts-superseded' });
  });
  const listFile = (store: DeskStore, pr: string): string => join(store.root, 'pr-facts-by-pr', `${pr}.keys`);
  const readList = (store: DeskStore, pr: string): string[] => {
    const file = listFile(store, pr);
    // A failed final write can leave a durable list behind without the key this port just reserved. Keep local
    // reservations in the next pass too, so a different next input can supersede that queued job immediately.
    const durable = existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean) : seed(store, pr);
    return [...new Set([...durable, ...(mine.get(pr) ?? [])])];
  };
  const writeList = (store: DeskStore, pr: string, keys: readonly string[]): void => {
    const file = listFile(store, pr);
    mkdirSync(join(store.root, 'pr-facts-by-pr'), { recursive: true });
    (d.writeKeys ?? ((path: string, text: string) => {
      const temp = `${path}.${process.pid}.tmp`;
      writeFileSync(temp, text);
      renameSync(temp, path);
    }))(file, [...new Set(keys)].join('\n') + '\n');
  };
  /** Called inside the per-PR lock (see the port body): cancel every listed key but `keep`; keys whose cancel failed stay listed. */
  const supersede = (store: DeskStore, pr: string, listed: readonly string[], keep: string, nowMs: number): void => {
    const left: string[] = [];
    for (const key of new Set(listed)) {
      if (key === keep) continue;
      try { cancelIfQueued(store, key, nowMs); } catch { left.push(key); }
    }
    writeList(store, pr, [...left, keep]);
  };
  /** The main this PR's facts are measured on: the envelope's / the listed job's main while main's changes since then miss the PR's
   *  files (`overlap` false) — else the current main. One answer per (pr · head · old · from · to) per port. */
  const basisMemo = new Map<string, string>();
  const basisOf = (current: Pick<PrFactsInput, 'policyHash' | 'main'>, pr: number, head: string, old: string | null): string => {
    if (!d.overlap) return current.main;
    let from = readEnvelopeMain(d.home, { pr, head, old, policyHash: current.policyHash });
    if (!from) {
      try {
        const { store } = d.desk();
        for (const key of readList(store, String(pr)).reverse()) {
          const j = store.read(key);
          if (j?.kind === 'pr-facts' && j.status !== 'cancelled' && j.status !== 'failed' && j.params.head === head && j.params.old === (old ?? 'none') &&
              j.params.policyHash === current.policyHash && typeof j.params.main === 'string' && SHA40.test(j.params.main)) { from = j.params.main; break; }
        }
      } catch { /* no desk = measure on the current main */ }
    }
    if (!from || from === current.main) return current.main;
    const k = `${pr}\0${head}\0${old}\0${from}\0${current.main}`;
    if (!basisMemo.has(k)) {
      let o: boolean | null;
      try { o = d.overlap(pr, head, from, current.main); } catch { o = null; }
      basisMemo.set(k, o === false ? from : current.main);
      d.log(o === false ? 'basis:kept' : o === true ? 'basis:stale-overlap' : 'basis:unmeasured', { pr, head, old });
    }
    return basisMemo.get(k)!;
  };
  return (pr, head, old, prefetch) => {
    const now0 = d.inputs();
    if (!now0 || !SHA40.test(now0.build) || !SHA40.test(head) || (old && !SHA40.test(old))) return undefined;
    const current = { ...now0, main: basisOf(now0, pr, head, old) };
    // Verify against the recorded basis first; a stale but authentic result must not
    // trigger a new job under the same key. The collector reads current facts locally.
    const recordedMain = readEnvelopeMain(d.home, { pr, head, old, policyHash: current.policyHash });
    const result = readVerifiedEnvelope(d.home, { ...current, main: recordedMain ?? current.main, pr, head, old });
    if (result.status === 'hit') {
      try {
        const { store, kinds } = d.desk();
        const kind = kinds.kinds.get('pr-facts');
        const key = kind && launchKey(kind, prFactsJobParams({ ...current, pr, head, old }));
        const job = key && store.read(key);
        if (job && job.key === result.envelope.jobKey && job.kind === 'pr-facts' && job.status === 'done' &&
            job.result?.rc === 0 && job.attempt === result.envelope.attempt && job.host === result.envelope.host) {
          if (current.main !== result.envelope.main) {
            d.log('stale:local-read', { pr, head, old });
            return undefined;
          }
          d.log('hit', { pr, head, old });
          return result.envelope.result;
        }
      } catch { /* An unavailable ledger cannot establish the current generation. */ }
      d.log('reject:generation', { pr, head, old });
    } else {
      d.log(result.status === 'reject' ? `reject:${result.why}` : result.status, { pr, head, old });
    }
    if (prefetch && prefetched >= d.prefetchMax) return undefined;
    try {
      const { store, kinds } = d.desk();
      const kind = kinds.kinds.get('pr-facts');
      if (!kind) return undefined;
      const params = prFactsJobParams({ ...current, pr, head, old });
      const key = launchKey(kind, params);
      // One serialized step per PR across every port and process: read · submit · supersede under the desk lock of this PR, so
      // no other submit for the PR can land between this submit and its supersede.
      store.withLock(`pr-facts-pr-${pr}`, () => {
        const existing = store.read(key);
        // A corrupt/deleted result gets one repair offer. Running and failed jobs belong to the desk's retry policy.
        const regate = 'envelope-repair';
        const now = Date.now();
        // A cancelled job (superseded by another input that has since gone back) is submitted again — the desk requeues it.
        if (!existing || existing.status === 'cancelled' || (existing.status === 'done' && existing.params.regate !== regate)) {
          // The key is put on the PR's list BEFORE the submit: a list write that fails stops here (nothing queued unlisted),
          // and once listed, a later failure leaves it on the list for the next submit to cancel.
          const listed = readList(store, String(pr));
          writeList(store, String(pr), [...listed, key]);
          mine.set(String(pr), new Set([...(mine.get(String(pr)) ?? []), key]));
          if (prefetch) prefetched++;
          const out = submit(store, kinds, { kind: kind.id, by: d.by, params: existing?.status === 'done' ? { ...params, regate } : params }, now);
          if (out.job.status === 'queued' || out.job.status === 'running') d.pending?.(pr);
          supersede(store, String(pr), listed, out.job.key, now);
        } else if (existing.status === 'running') {
          d.pending?.(pr);
        } else if (existing.status === 'queued') {
          d.pending?.(pr);
          // Already queued (listed by the reserve above): supersede again — idempotent — so older inputs' cancels catch up.
          const listed = readList(store, String(pr));
          supersede(store, String(pr), listed, key, now);
        }
      });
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
    const cache = d.signingCache;
    const wanted = [...new Set(refs(cell))];
    const hits = new Map<number, PrFacts>();
    const missing = wanted.filter(pr => {
      const hit = cache?.lookup(pr, d, !!previous);
      if (hit) hits.set(pr, hit);
      return !hit;
    });
    const result = new Map<number, PrFacts>();
    const reads = missing.length ? collectPrFacts(missing, d,
      { facts, reread: !cache && !!reuse }) : undefined;
    for (const pr of wanted) {
      const row = hits.get(pr) ?? reads?.get(pr);
      if (row) result.set(pr, row);
    }
    attempts.set(result, facts);
    return result;
  };
}
