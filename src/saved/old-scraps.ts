/** SAVED-THINGS — the old scraps list (a line file) is read in once. Only a computer with ONE person's rows: on a server of many, each row waits for its own person. */
import { loadIntakeLedger } from '../intake-plane/items.js';
import type { SavedStore } from './store.js';

export function takeOldScraps(store: SavedStore, instanceRoot: string): number {
  if (store.choice('old-scraps')) return 0;
  let rows; try { rows = [...loadIntakeLedger(instanceRoot).items.values()].filter((item) => item.absorb?.schema === 'absorb/v0' && ['text', 'web', 'x', 'youtube'].includes(item.absorb.kind)); } catch { return 0; }
  let count = 0;
  if (new Set(rows.map((item) => item.memberId ?? '')).size <= 1) for (const { absorb } of rows) {
    const address = absorb!.kind === 'text' ? null : absorb!.raw.url ?? null, body = absorb!.kind === 'text' ? absorb!.raw.text ?? '' : absorb!.extractedBody ?? '';
    // The old card's points and tags were page furniture («jump», «https»); only what was read comes along.
    if (store.bring({ title: absorb!.card?.title && !/^https?:/.test(absorb!.card.title) ? absorb!.card.title : '', address, body, at: absorb!.createdAt }, 'old-scraps')) count += 1;
  }
  store.choose('old-scraps', new Date().toISOString());
  return count;
}
