// Read only completed guest-book results, with visibility checked again on every request.
import { ExecRequestStore } from '../exec-requests/store.js';
import { GUEST_BOOK_GRAPH, NOT_SHOWN, NO_WORDS } from '../exec-requests/guest-book.js';
import type { Device } from './device-list.js';
import { isTakenDown } from './taken-down.js';

export function nextBookLine(root: string, after?: string) {
  const lines = new ExecRequestStore(root).list().filter((w) =>
    w.from === 'device' && w.status === 'done' && w.seats.length === 1 &&
    w.seats[0]?.graphId === GUEST_BOOK_GRAPH && w.seats[0]?.status === 'done' &&
    !!w.summary && w.summary !== NOT_SHOWN && w.summary !== NO_WORDS && !isTakenDown(root, w.id),
  ).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  if (!lines.length) return null;
  const line = lines[(lines.findIndex((w) => w.id === after) + 1) % lines.length]!;
  return { id: line.id, text: line.summary };
}

export async function handleBookLines(m: Record<string, unknown>, device: Device | null, root: string | undefined, sources: { work(all?: boolean): Promise<readonly { status: string }[]> }, tell: (message: Record<string, unknown>) => void): Promise<boolean> {
  if (m.k !== 'book-lines') return false;
  if (!root || !device || device.outside || !device.may.includes('see') || !device.answers || typeof m.token !== 'number' || !Number.isSafeInteger(m.token) || m.token < 0) return true;
  const work = await sources.work(true);
  const active = work.some((w) => w.status === 'planning' || w.status === 'running');
  const after = typeof m.after === 'string' ? m.after : undefined;
  tell({ k: 'book-lines', item: active ? null : nextBookLine(root, after), busy: active, token: m.token });
  return true;
}
