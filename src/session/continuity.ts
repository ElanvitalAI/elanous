// CHATS-DRAFT-FOLLOWS · CHATS-READ-PLACE-FOLLOWS · CHATS-LAST-CHAT-OPENS — what of a chat goes along to the person's next device: the words not sent
// yet, where they stopped reading, and which chat was the last. One small file per chat beside its transcript, on the computer the chat lives on and
// nowhere else: not in the transcript (no model reads it), not in the backup of the chats, and gone with the chat. An empty draft stays written down,
// so that the other devices learn that the words were sent or cleared.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ChatDraft } from '../maturity/draft-follows.js';
import { parsePlace, seenFurther, type ReadPlace } from '../maturity/read-place.js';

const ID = /^[A-Za-z0-9][A-Za-z0-9._:@-]{0,199}$/u;
const file = (root: string, id: string): string => join(root, 'continuity', `${encodeURIComponent(id)}.json`);

/** The chat is written down on this computer. */
export const chatIsHere = (root: string, id: string): boolean => ID.test(id) && existsSync(join(root, `${id}.jsonl`));

interface Kept { draft?: ChatDraft; place?: ReadPlace }
function read(root: string, id: string): Kept {
  if (!ID.test(id)) return {};
  try { return (JSON.parse(readFileSync(file(root, id), 'utf8')) ?? {}) as Kept; } catch { return {}; }
}
function write(root: string, id: string, next: Kept): void {
  const path = file(root, id), fresh = `${path}.${process.pid}.new`;
  mkdirSync(join(root, 'continuity'), { recursive: true, mode: 0o700 });
  writeFileSync(fresh, JSON.stringify({ ...read(root, id), ...next }), { mode: 0o600 });
  renameSync(fresh, path);
}

export const readPlace = (root: string, id: string): ReadPlace | null => parsePlace(read(root, id).place);
/** Two devices never fight about this: the last one to be read on says where, and what was seen on one was seen. */
export const writePlace = (root: string, id: string, place: ReadPlace): void => write(root, id, { place: seenFurther(readPlace(root, id), place) });

/** CHATS-LAST-CHAT-OPENS — the chat the person looked at or wrote in last, on whichever device, not before `since`. Every opening leaves its place here,
 *  so the time of the small file is the time of that look: an answer nobody saw, or a chat of the computer's own work, does not count. */
export function lastLooked(root: string, since: number, mine: (id: string) => boolean): string | null {
  let names: string[];
  try { names = readdirSync(join(root, 'continuity')); } catch { return null; }
  const looks = names.filter((name) => name.endsWith('.json')).flatMap((name) => {
    try { const at = statSync(join(root, 'continuity', name)).mtimeMs; return at >= since ? [{ at, id: decodeURIComponent(name.slice(0, -5)) }] : []; } catch { return []; }
  });
  return looks.sort((a, b) => b.at - a.at).find(({ id }) => chatIsHere(root, id) && mine(id))?.id ?? null;
}

export function readDraft(root: string, id: string): ChatDraft | null {
  const { draft } = read(root, id);
  return draft && typeof draft.text === 'string' && Number.isInteger(draft.rev) ? draft : null;
}

/** Written only on top of what the device has seen (`rev`, 0 = nothing); null = another device was faster, nothing changed. */
export function writeDraft(root: string, id: string, next: ChatDraft): ChatDraft | null {
  if ((readDraft(root, id)?.rev ?? 0) !== next.rev) return null;
  const draft: ChatDraft = { ...next, rev: next.rev + 1 };
  write(root, id, { draft });
  return draft;
}

export function forgetContinuity(root: string, ids: Iterable<string>): void {
  for (const id of ids) if (ID.test(id)) rmSync(file(root, id), { force: true });
}
