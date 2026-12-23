// Situation: a captain receives independent work under a time-limited lease.
// Complication: overlapping writes, failed bodies, and a lost lease can spoil results.
// Question: how can it place work without asking for each piece?
// Answer: group conflicting paths, bound concurrency, renew before starts, and settle or retry each result.
import { envelopeId, readReceipt, type GridReceipt, type WorkEnvelope } from './envelope.js';

export interface ChunkLease { readonly batch: string; readonly captain: string; readonly until: number; readonly envelopes: readonly WorkEnvelope[] }
export interface GridAnswer { readonly envelope: string; readonly reply: string }
type MaybePromise<T> = T | Promise<T>;
type Settlement = 'taken' | 'said' | 'again' | 'stuck' | 'late';
export async function runCaptain(args: {
  lease: ChunkLease; places: number; batch: (group: readonly WorkEnvelope[]) => MaybePromise<readonly GridAnswer[]>;
  now: () => number; renew: () => MaybePromise<number | null>; settle: (receipt: GridReceipt) => MaybePromise<Settlement>;
  have?: ReadonlySet<string>;
}): Promise<{ done: number; said: number; stuck: number; stopped: 'lease-lost' | null }> {
  const { lease, batch, now, renew, settle, have } = args;
  const unique = new Set<string>();
  const items = lease.envelopes.filter(e => { const id = envelopeId(e); if (have?.has(id) || unique.has(id)) return false; unique.add(id); return true; });
  const groups: WorkEnvelope[][] = [];
  const overlaps = (a: string, b: string) => a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
  for (const item of items) {
    const matches = groups.filter(g => g[0]?.from?.pr === item.from?.pr && g.some(e => e.write.some(a => item.write.some(b => overlaps(a.replace(/\/+$/u, ''), b.replace(/\/+$/u, ''))))));
    const merged = [item];
    for (const g of matches) { merged.unshift(...g); groups.splice(groups.indexOf(g), 1); }
    groups.push(merged);
  }
  let until = lease.until, duration = Math.max(0, until - now()), stopped: 'lease-lost' | null = null, done = 0, said = 0, stuck = 0, next = 0;
  let renewal: Promise<boolean> | undefined;
  const canStart = async (): Promise<boolean> => {
    if (stopped) return false;
    const time = now();
    if (time >= until || until - time < duration / 2) {
      if (!renewal) renewal = (async () => {
        const value = await renew();
        if (value === null || value <= now()) { stopped = 'lease-lost'; return false; }
        duration = value - now(); until = value; return true;
      })().finally(() => { renewal = undefined; });
      if (!await renewal) return false;
    }
    return !stopped;
  };
  const execute = async (group: readonly WorkEnvelope[], retry: boolean): Promise<void> => {
    if (!await canStart()) return;
    let answers: readonly GridAnswer[];
    try { answers = await batch(group); } catch { answers = []; }
    for (const item of group) {
      const id = envelopeId(item), answer = answers.find(a => a.envelope === id);
      const result = await settle(readReceipt(item, answer?.reply ?? ''));
      if (result === 'late') { stopped = 'lease-lost'; continue; }
      if (result === 'taken') done++;
      else if (result === 'said') said++;
      else if (result === 'stuck') stuck++;
      else if (result === 'again') {
        if (retry) stuck++;
        else await execute([item], true);
      }
    }
  };
  const worker = async () => {
    while (!stopped) {
      const group = groups[next++]; if (!group) return;
      await execute(group, false);
    }
  };
  const places = Number.isFinite(args.places) ? Math.max(0, Math.floor(args.places)) : 0;
  await Promise.all(Array.from({ length: Math.min(places, groups.length) }, worker));
  return { done, said, stuck, stopped };
}
