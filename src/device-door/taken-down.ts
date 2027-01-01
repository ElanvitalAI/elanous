// A reversible visibility record, separate from the runner's request and its output.
// A later write by the runner cannot accidentally put a hidden request back on a screen.
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const validId = (id: string): boolean => /^[a-f0-9-]{36}$/u.test(id);
const folder = (root: string): string => join(root, 'taken-down');
const file = (root: string, id: string): string => join(folder(root), `${id}.json`);

/** Read afresh at each look, including changes made by another process. */
export function isTakenDown(root: string, id: string): boolean {
  if (!validId(id)) return false;
  try {
    const value: unknown = JSON.parse(readFileSync(file(root, id), 'utf8'));
    if (typeof value !== 'object' || value === null || !('down' in value) || typeof value.down !== 'boolean') throw new Error('invalid visibility record');
    return value.down;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

/** Set visibility without changing or deleting the request itself. */
export function setTakenDown(root: string, id: string, down: boolean): void {
  if (!validId(id)) throw new Error('invalid exec request id');
  mkdirSync(folder(root), { recursive: true, mode: 0o700 });
  const temp = join(folder(root), `${randomUUID()}.tmp`);
  writeFileSync(temp, JSON.stringify({ down }) + '\n', { flag: 'wx', mode: 0o600 });
  renameSync(temp, file(root, id));
}

import type { ExecRequest, ExecRequestStore } from '../exec-requests/store.js';
import { GUEST_DEEDS } from '../exec-requests/on-the-wall.js';
import { GUEST_BOOK_GRAPH, guestBookFile } from '../exec-requests/guest-book.js';

/** Only guest deeds originating on a device may be suppressed through this door. */
export function guestRequest(w: ExecRequest): boolean {
  return w.from === 'device' && w.seats.some((s) => GUEST_DEEDS.includes(s.graphId));
}

export function takeDown(root: string, store: ExecRequestStore, id: string, down = true): boolean {
  const w = store.get(id);
  if (!w || !guestRequest(w) || isTakenDown(root, id) === down) return false;
  if (down && w.seats.some((s) => s.graphId === GUEST_BOOK_GRAPH && s.status !== 'done' && s.status !== 'failed')) return false;
  // The generated HTML is the printable book. Hide rather than remove its original line.
  const book = guestBookFile(root);
  try {
    let page = readFileSync(book, 'utf8');
    const marker = `<!-- taken-down:${id} -->`;
    const start = page.indexOf(marker);
    if (start >= 0) { const end = page.indexOf(marker, start + marker.length); if (end < 0) throw new Error('invalid guest book marker'); page = page.slice(0, start) + page.slice(end + marker.length); }
    if (down) {
      const selectors = w.seats.filter((s) => s.graphId === GUEST_BOOK_GRAPH && s.runId).map((s) => `p[data-run="${[...s.runId].map((c) => `\\${c.codePointAt(0)!.toString(16)} `).join('')}"]`);
      if (selectors.length) page += `${marker}<style>${selectors.join(',')}{display:none!important}</style>${marker}\n`;
    }
    const tmp = `${book}.${randomUUID()}.tmp`;
    writeFileSync(tmp, page, { flag: 'wx', mode: 0o600 }); renameSync(tmp, book);
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  setTakenDown(root, id, down);
  return true;
}
