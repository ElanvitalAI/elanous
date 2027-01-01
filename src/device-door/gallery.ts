// Selection for the wall is deliberately separate from the ordinary work list.
// Its input must be the current, authoritative wall view, not a cache of files:
// removing a drawing from that view must remove it from the next selection.
import type { Device } from './device-list.js';
import { whatItSees, type RawWork } from './what-it-sees.js';

/** Pick at most one completed drawing after `after`, wrapping at the end.
 * `since` is the start of the current evening, supplied by the caller.
 * Returns nothing while any work is active, or if this device cannot see answers.
 */
export function nextWallDrawing(work: readonly RawWork[], device: Pick<Device, 'may' | 'titles' | 'answers' | 'says'>, since: number, after?: string) {
  if (!device.may.includes('see') || !device.answers || work.some((w) => w.status === 'planning' || w.status === 'running')) return undefined;
  const drawings = work.filter((w) => w.status === 'done' && w.start >= since && !!w.picture)
    .slice().sort((a, b) => a.start - b.start || a.id.localeCompare(b.id));
  if (!drawings.length) return undefined;
  const at = drawings.findIndex((w) => w.id === after);
  const chosen = drawings[(at + 1) % drawings.length]!;
  // Use the same redaction and device-rights rules as the ordinary door.
  return whatItSees([chosen], [], device).find((w) => w.i === chosen.id && w.result?.kind === 'poster');
}

/** A wall request is local, authorized afresh, and reads the current store each time. */
export async function handleWall(m: Record<string, unknown>, device: Device | null, sources: { work(all?: boolean): Promise<readonly RawWork[]> }, tell: (message: Record<string, unknown>) => void, now: number): Promise<boolean> {
  if (m.k !== 'wall') return false;
  if (!device || device.outside || !device.may.includes('see') || !device.answers) return true;
  if (typeof m.token !== 'number' || !Number.isSafeInteger(m.token) || m.token < 0) return true;
  const today = new Date(now); today.setHours(0, 0, 0, 0);
  const after = typeof m.after === 'string' && m.after.length <= 128 ? m.after : undefined; // not-policy: a work id is short
  const work = await sources.work(true);
  tell({ k: 'wall', item: nextWallDrawing(work, device, today.getTime(), after) ?? null, token: m.token });
  return true;
}
