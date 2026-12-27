// Situation: a captain receives independent work under a time-limited lease.
// Complication: overlapping writes, failed bodies, and a lost lease can spoil results.
// Question: how can it place work without asking for each piece?
// Answer: group conflicting paths, bound concurrency, renew before starts, and settle or retry each result.
import { envelopeId, readReceipt, type GridReceipt, type WorkEnvelope } from './envelope.js';

export interface ChunkLease { readonly batch: string; readonly captain: string; readonly until: number; readonly envelopes: readonly WorkEnvelope[] }
export interface GridAnswer { readonly envelope: string; readonly reply: string; /** it had no body yet: it is given out again when the others of its group are settled */ readonly later?: true }
type MaybePromise<T> = T | Promise<T>;
/** `lost` = the body went away before it answered: the piece is given out again and nothing is taken off its tries */
type Settlement = 'taken' | 'said' | 'again' | 'stuck' | 'late' | 'lost';
/** Pieces that write the same files hang together: their work goes one after the other and never side by side. */
export function sameFileGroups(items: readonly WorkEnvelope[]): WorkEnvelope[][] {
  const groups: WorkEnvelope[][] = [];
  const overlaps = (a: string, b: string) => a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
  for (const item of items) {
    const matches = groups.filter(g => item.kind !== 'part-lists' && g[0]?.kind !== 'part-lists' && item.gives !== 'ops-action' && g[0]?.gives !== 'ops-action' && !item.measurement && !g[0]?.measurement && (g[0]?.verb ?? 'make') === (item.verb ?? 'make') && (g[0]?.gives ?? 'code') === (item.gives ?? 'code') && g[0]?.from?.pr === item.from?.pr && g.some(e => e.write.some(a => item.write.some(b => overlaps(a.replace(/\/+$/u, ''), b.replace(/\/+$/u, ''))))));
    const merged = [item];
    for (const g of matches) { merged.unshift(...g); groups.splice(groups.indexOf(g), 1); }
    groups.push(merged);
  }
  return groups;
}
export async function runCaptain(args: {
  lease: ChunkLease; places: number; batch: (group: readonly WorkEnvelope[]) => MaybePromise<readonly GridAnswer[]>;
  now: () => number; renew: () => MaybePromise<number | null>; settle: (receipt: GridReceipt) => MaybePromise<Settlement>;
  have?: ReadonlySet<string>;
}): Promise<{ done: number; said: number; stuck: number; stopped: 'lease-lost' | null }> {
  const { lease, batch, now, renew, settle, have } = args;
  const unique = new Set<string>();
  const items = lease.envelopes.filter(e => { const id = envelopeId(e); if (unique.has(id)) return false; unique.add(id); return true; });
  // A finished piece still holds the others together: both go on from its commit, so they may not run side by side.
  const groups = sameFileGroups(items).map(g => g.filter(e => !have?.has(envelopeId(e)))).filter(g => g.length);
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
    const later = group.filter(e => answers.some(a => a.later && a.envelope === envelopeId(e)));
    for (const item of group.filter(e => !later.includes(e))) {
      const id = envelopeId(item), answer = answers.find(a => a.envelope === id);
      const result = await settle(readReceipt(item, answer?.reply ?? ''));
      if (result === 'late') { stopped = 'lease-lost'; continue; }
      if (result === 'taken') done++;
      else if (result === 'said') said++;
      else if (result === 'stuck') stuck++;
      else if (result === 'lost') await execute([item], retry);
      else if (result === 'again') {
        if (retry) stuck++;
        else await execute([item], true);
      }
    }
    if (later.length) await execute(later, retry);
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
