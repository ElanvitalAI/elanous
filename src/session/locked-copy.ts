/**
 * A locked copy of a person's own chats in their space at the member server, so that another device of the same person can read them while
 * this computer is off. Locked here with the keys of the vault (src/members/backup-crypto.ts): the server holds bytes it cannot open.
 * What the server can see: that there are copies, how many pieces, their sizes and times, names made of random letters. Never a word, a title,
 * a project or a person: those are inside the locked index of each chat.
 *
 *   chats/<copy id>/index     the locked index: which chat this is, its title and project, and its pieces in order
 *   chats/<copy id>/p-<n>     the locked words of one batch of new messages; a piece is written once and never again
 *   chats/switch              there while the copy is on, for all computers of the person: random letters. Its hash (the ticket) goes with every
 *                             piece, and the server takes none without it. Switching off on one computer takes it away: the others are off with it.
 *
 * Only new pieces are sent. Deleting a chat, or switching the copy off, deletes its pieces at the server (DELETE under chats/ only).
 * Reading never writes: a device that reads a copy cannot answer in it.
 */
import { createHash, randomUUID } from 'node:crypto';
import { decryptMemberBackup, encryptMemberBackup, type BackupSenderKeyPair } from '../members/backup-crypto.js';

/** The keys the vault of this person already has on this computer. */
export interface CopyKeys { readonly recovery: { readonly publicKey: Uint8Array; readonly secretKey: Uint8Array }; readonly sender: BackupSenderKeyPair }
/** One request to the files door of the signed-in person: `path` is what follows /v1/members/files (or the company's own road). */
export type CopyCall = (method: 'GET' | 'PUT' | 'DELETE', path: string, init?: { readonly headers?: Record<string, string>; readonly body?: Uint8Array }) => Promise<Response>;
/** What of one message may leave this computer: who spoke, the words, when. */
export interface CopyWords { readonly role: 'user' | 'assistant'; readonly text: string; readonly at: string }
export interface CopyChat { readonly id: string; readonly title: string; readonly projectId?: string; readonly updatedAt: string; readonly words: readonly CopyWords[] }

interface PieceRow { readonly name: string; readonly id: string; readonly sha256: string; readonly count: number }
/** What this computer remembers of one copy, so that only what is new is sent. */
export interface CopyKept { readonly copyId: string; readonly sent: number; readonly pieces: readonly PieceRow[]; readonly index: { readonly sha256: string; readonly generation: number } | null;
  /** When the chat was last changed and how many rows it had when it was copied whole: the same again means that its file need not be read. */ readonly seen?: string }
export type CopyState = Readonly<Record<string, CopyKept>>;
interface Index { readonly version: 1; readonly chat: string; readonly title: string; readonly projectId?: string; readonly updatedAt: string; readonly count: number; readonly pieces: readonly PieceRow[] }

export const COPY_KIND = 'chat-copy';
// not-policy: one piece stays far under the wire limit of an envelope (8 MiB) so that a phone on a weak line gets it whole
export const PIECE_BYTES = 512 * 1024;
const sha = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const text = (value: unknown): Uint8Array => new TextEncoder().encode(JSON.stringify(value));
const etag = (sha256: string): Record<string, string> => ({ 'if-match': `"${sha256}"` });

export type CopyOutcome =
  | { readonly outcome: 'copied'; readonly kept: CopyKept; readonly sentBytes: number; readonly newPieces: number }
  | { readonly outcome: 'full'; readonly kept: CopyKept; readonly needBytes: number }
  /** The person switched the copy off on another computer: the server took nothing. */
  | { readonly outcome: 'switched-off'; readonly kept: CopyKept }
  /** The door is not open for this person, the sign-in ended, or the server has no such place: nothing was sent. */
  | { readonly outcome: 'closed'; readonly kept: CopyKept | null; readonly status: number };

async function lock(value: unknown, id: string, generation: number, keys: CopyKeys): Promise<Uint8Array> {
  return text(await encryptMemberBackup(text(value), keys.recovery.publicKey, keys.sender, { id, generation, dataKind: COPY_KIND }));
}
/** Opens only what was locked as a piece of a chat copy under this very id: an entry of the vault, or a piece locked under another id, is refused.
 * The kind and the id are part of what the sender signed, and the id is bound into the locked bytes themselves. */
async function open<T>(body: Uint8Array, id: string, keys: CopyKeys): Promise<T> {
  const envelope = JSON.parse(new TextDecoder().decode(body)) as { dataKind?: unknown };
  if (envelope.dataKind !== COPY_KIND) throw new Error('not a chat copy');
  const plain = await decryptMemberBackup(envelope, keys.recovery, { id, minGeneration: 1, trustedSenderPublicKey: keys.sender.publicKey });
  const held = JSON.parse(new TextDecoder().decode(plain)) as T & { purpose?: unknown };
  if (held.purpose !== COPY_KIND) throw new Error('not a chat copy');
  return held;
}

/** The messages after the ones already sent, cut into pieces. A single message larger than a piece gets a piece of its own. */
function batches(words: readonly CopyWords[]): CopyWords[][] {
  const out: CopyWords[][] = []; let now: CopyWords[] = [], size = 0;
  for (const word of words) {
    const bytes = Buffer.byteLength(word.text, 'utf8') + 64;
    if (now.length && size + bytes > PIECE_BYTES) { out.push(now); now = []; size = 0; }
    now.push(word); size += bytes;
  }
  if (now.length) out.push(now);
  return out;
}

/** Sends what is new of one chat. What was sent before is never sent again; a chat whose earlier words changed is copied anew by the caller (forget, then copy). */
export async function copyChat(input: { readonly chat: CopyChat; readonly kept: CopyKept | null; readonly keys: CopyKeys; readonly call: CopyCall; readonly ticket: string }): Promise<CopyOutcome> {
  const { chat, keys, call } = input;
  let kept: CopyKept = input.kept ?? { copyId: randomUUID(), sent: 0, pieces: [], index: null };
  let sentBytes = 0, newPieces = 0;
  const put = async (name: string, body: Uint8Array, seen: string | null): Promise<Response> => {
    const answer = await call('PUT', `/chats/${kept.copyId}/${name}`, { body, headers: { 'content-type': 'application/octet-stream', 'x-elanous-chat-copy': input.ticket, ...(seen ? etag(seen) : { 'if-none-match': '*' }) } });
    if (answer.ok) sentBytes += body.byteLength;
    return answer;
  };
  const stop = async (answer: Response): Promise<CopyOutcome> => {
    if (answer.status === 413) {
      const said = await answer.json().catch(() => ({})) as { needBytes?: number };
      return { outcome: 'full', kept, needBytes: Number(said.needBytes ?? 0) };
    }
    if (answer.status === 409 && (await answer.clone().json().catch(() => ({})) as { error?: string }).error === 'chat-copy-off') return { outcome: 'switched-off', kept };
    return { outcome: 'closed', kept, status: answer.status };
  };
  for (const batch of batches(chat.words.slice(kept.sent))) {
    const n = kept.pieces.length + 1, id = randomUUID(), name = `p-${n}`;
    const body = await lock({ purpose: COPY_KIND, chat: kept.copyId, n, words: batch }, id, 1, keys);
    const answer = await put(name, body, null);
    if (!answer.ok) return await stop(answer);
    kept = { ...kept, sent: kept.sent + batch.length, pieces: [...kept.pieces, { name, id, sha256: sha(body), count: batch.length }] };
    newPieces += 1;
  }
  // The index says which chat this is. It is written after its pieces, so a reader never sees a piece named that is not there.
  const generation = (kept.index?.generation ?? 0) + 1;
  const index: Index = { version: 1, chat: chat.id, title: chat.title, ...(chat.projectId ? { projectId: chat.projectId } : {}), updatedAt: chat.updatedAt, count: kept.sent, pieces: kept.pieces };
  const body = await lock({ purpose: COPY_KIND, copy: kept.copyId, ...index }, kept.copyId, generation, keys);
  const answer = await put('index', body, kept.index?.sha256 ?? null);
  if (!answer.ok) return await stop(answer);
  kept = { ...kept, index: { sha256: sha(body), generation } };
  return { outcome: 'copied', kept, sentBytes, newPieces };
}

const SWITCH = 'chats/switch';
interface Listed { readonly path: string; readonly bytes: number; readonly sha256: string; readonly updatedAt: string }
async function listed(call: CopyCall, prefix: string): Promise<{ readonly files: Listed[]; readonly usedBytes: number; readonly limitBytes: number; readonly chatBytes: number; /** The ticket of the copy; null: it is off. */ readonly ticket: string | null } | number> {
  const answer = await call('GET', `?prefix=${prefix}`);
  if (!answer.ok) return answer.status;
  const said = await answer.json() as { files: Listed[]; usedBytes: number; limitBytes: number; parts?: { chats?: number } };
  return { files: said.files.filter(file => file.path !== SWITCH), ticket: said.files.find(file => file.path === SWITCH)?.sha256 ?? null, usedBytes: said.usedBytes, limitBytes: said.limitBytes, chatBytes: said.parts?.chats ?? 0 };
}

/** Takes every piece of one copy away at the server. `left`: pieces that could not be removed now (the caller tries again); 0 means the copy is gone there. */
export async function forgetCopy(input: { readonly copyId: string; readonly call: CopyCall }): Promise<{ readonly removed: number; readonly left: number }> {
  const all = await listed(input.call, `chats/${input.copyId}/`);
  if (typeof all === 'number') return { removed: 0, left: 1 }; // A failed listing cannot confirm that the prefix is empty.
  let removed = 0, left = 0;
  // The index goes first: from that moment no reader finds the chat, whatever happens to the pieces after it.
  for (const file of [...all.files].sort((a, b) => Number(b.path.endsWith('/index')) - Number(a.path.endsWith('/index')))) {
    const answer = await input.call('DELETE', `/${file.path}`, { headers: etag(file.sha256) });
    // 202: it no longer opens there but its bytes are not gone yet; it is asked again next round, and «not found» then means gone.
    if ((answer.ok && answer.status !== 202) || answer.status === 404) removed += 1; else left += 1;
  }
  return { removed, left };
}

/** Switches the copy on for this person, or joins the one another computer switched on. A number: what the door answered instead. */
export async function openSwitch(call: CopyCall): Promise<{ readonly ticket: string } | { readonly closed: number }> {
  for (let again = 0; ; again++) {
    const all = await listed(call, 'chats/');
    if (typeof all === 'number') return { closed: all };
    if (all.ticket) return { ticket: all.ticket };
    // Copies without a switch: an «off» that did not finish. They go first, so that they do not come back with the new «on».
    if (all.files.length && (await forgetAllCopies({ call })).stillThere !== 0) return { closed: 503 };
    const letters = new TextEncoder().encode(randomUUID()), answer = await call('PUT', `/${SWITCH}`, { body: letters, headers: { 'content-type': 'application/octet-stream', 'if-none-match': '*' } });
    if (answer.ok) return { ticket: sha(letters) };
    if (answer.status !== 412 || again) return { closed: answer.status }; // 412: another computer switched it on in this moment
  }
}
/** Is it off for the whole person now? The switch goes before the copies, so that no other computer puts a piece there meanwhile. */
async function closeSwitch(call: CopyCall): Promise<boolean> {
  const all = await listed(call, 'chats/');
  if (typeof all === 'number') return all === 404;
  if (!all.ticket) return true;
  const answer = await call('DELETE', `/${SWITCH}`, { headers: etag(all.ticket) });
  return answer.ok || answer.status === 404;
}

/** Switching the copy off: every copy of this person at the server goes, also ones this computer does not remember. `stillThere` is what the server lists afterwards. */
export async function forgetAllCopies(input: { readonly call: CopyCall }): Promise<{ readonly removed: number; readonly stillThere: number }> {
  if (!await closeSwitch(input.call)) return { removed: 0, stillThere: -1 };
  const all = await listed(input.call, 'chats/');
  if (typeof all === 'number') return { removed: 0, stillThere: all === 404 ? 0 : -1 }; // a sign-in that ended says nothing about what is there
  let removed = 0;
  for (const copyId of new Set(all.files.map(file => file.path.split('/')[1]!))) removed += (await forgetCopy({ copyId, call: input.call })).removed;
  const after = await listed(input.call, 'chats/');
  return { removed, stillThere: typeof after === 'number' ? -1 : after.files.length };
}

/** With whose vault a copy was locked: its index names that key in the open. One small file a copy, and what was seen once is not asked again. */
const lockedWith = new Map<string, string>();
/** How many copies at the server were locked with another vault than `publicKey`: a computer of this person that has a vault of its own. No copy is opened. */
export async function lockedWithAnother(call: CopyCall, copyIds: readonly string[], publicKey: string): Promise<number> {
  let others = 0;
  for (const copyId of copyIds) {
    if (!lockedWith.has(copyId)) {
      const answer = await call('GET', `/chats/${copyId}/index`).catch(() => null);
      const held = answer?.ok ? await answer.json().catch(() => null) as { recoveryPublicKey?: unknown } | null : null;
      if (typeof held?.recoveryPublicKey !== 'string') continue; // not whole yet, or no answer: nothing is said about it
      lockedWith.set(copyId, held.recoveryPublicKey);
    }
    if (lockedWith.get(copyId) !== publicKey) others += 1;
  }
  return others;
}

/** How many chats have a copy and what they weigh, from the server's one list: no copy is opened. null: the server did not say. */
export async function weighCopies(call: CopyCall): Promise<{ readonly chats: number; readonly copyIds: readonly string[]; readonly bytes: number; readonly usedBytes: number; readonly limitBytes: number; readonly ticket: string | null } | null> {
  const all = await listed(call, 'chats/');
  if (typeof all === 'number') return null;
  const copyIds = [...new Set(all.files.map(file => file.path.split('/')[1]!))];
  return { chats: copyIds.length, copyIds, bytes: all.files.reduce((sum, file) => sum + file.bytes, 0), usedBytes: all.usedBytes, limitBytes: all.limitBytes, ticket: all.ticket };
}

export interface CopyListed { readonly copyId: string; readonly chat: string; readonly title: string; readonly projectId?: string; readonly updatedAt: string; readonly count: number; readonly bytes: number }
/** For a device that holds the vault of the same person: the chats that have a copy. A copy this device cannot open is left out and counted. */
export async function listCopies(input: { readonly keys: CopyKeys; readonly call: CopyCall }): Promise<{ readonly chats: CopyListed[]; readonly unreadable: number; readonly usedBytes: number; readonly limitBytes: number; readonly chatBytes: number } | { readonly closed: number }> {
  const all = await listed(input.call, 'chats/');
  if (typeof all === 'number') return { closed: all };
  const size = new Map<string, number>();
  for (const file of all.files) { const id = file.path.split('/')[1]!; size.set(id, (size.get(id) ?? 0) + file.bytes); }
  const chats: CopyListed[] = []; let unreadable = 0;
  for (const file of all.files.filter(file => file.path.endsWith('/index'))) {
    const copyId = file.path.split('/')[1]!;
    try {
      const answer = await input.call('GET', `/${file.path}`);
      if (!answer.ok) { unreadable += 1; continue; }
      const index = await open<Index & { copy: string }>(new Uint8Array(await answer.arrayBuffer()), copyId, input.keys);
      if (index.copy !== copyId) { unreadable += 1; continue; }
      chats.push({ copyId, chat: index.chat, title: index.title, ...(index.projectId ? { projectId: index.projectId } : {}), updatedAt: index.updatedAt, count: index.count, bytes: size.get(copyId) ?? 0 });
    } catch { unreadable += 1; }
  }
  chats.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return { chats, unreadable, usedBytes: all.usedBytes, limitBytes: all.limitBytes, chatBytes: all.chatBytes };
}

/** The words of one copy, in order, for reading only. `null`: the copy is not there, or it is not whole, or this device cannot open it. */
export async function readCopy(input: { readonly copyId: string; readonly keys: CopyKeys; readonly call: CopyCall }): Promise<{ readonly chat: string; readonly title: string; readonly words: CopyWords[] } | null> {
  const get = async (name: string): Promise<Uint8Array | null> => {
    const answer = await input.call('GET', `/chats/${input.copyId}/${name}`);
    return answer.ok ? new Uint8Array(await answer.arrayBuffer()) : null;
  };
  try {
    const at = await get('index');
    if (!at) return null;
    const index = await open<Index & { copy: string }>(at, input.copyId, input.keys), words: CopyWords[] = [];
    if (index.copy !== input.copyId) return null;
    for (const [order, piece] of index.pieces.entries()) {
      const body = await get(piece.name);
      // A piece that is not the one the index names (another one put in its place, or one from another chat) ends the reading.
      if (!body || sha(body) !== piece.sha256) return null;
      const held = await open<{ chat: string; n: number; words: CopyWords[] }>(body, piece.id, input.keys);
      if (held.chat !== input.copyId || held.n !== order + 1 || held.words.length !== piece.count) return null;
      words.push(...held.words);
    }
    return words.length === index.count ? { chat: index.chat, title: index.title, words } : null;
  } catch { return null; }
}
