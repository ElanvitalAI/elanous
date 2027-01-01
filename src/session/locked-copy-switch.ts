/**
 * The switch of the locked copy on one computer («대화 사본을 내 공간에»). Off until the person turns it on; turning it off removes every copy
 * at the server. Which chats go: the person's own conversations only. Never a room, another member's words, scheduled or system work,
 * or what a tool read or wrote (files, terminals, places of keys): of a chat only who spoke, the words, and when.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { forAnotherDevice, transcriptForAnotherDevice } from './leaves-the-computer.js';
import { isHarnessSessionOrigin, isMissionSession, type SerializedMessage, type SessionMeta } from './index.js';
import { systemChat } from './whose-chat.js';
import { isAnothersChat } from './chat-owner.js';
import { copyChat, forgetAllCopies, forgetCopy, openSwitch, weighCopies, type CopyCall, type CopyChat, type CopyKept, type CopyKeys, type CopyState, type CopyWords } from './locked-copy.js';

/** Conversations a person started themselves on this computer or from their own phone. Messengers are left out: other people write there. */
const OWN_SOURCES: ReadonlySet<string> = new Set(['pwa', 'native', 'tui', 'voice', 'cli']);
/** Rows that a clock, a tool, another program or a messenger wrote. */
const NOT_A_PERSON: ReadonlySet<string> = new Set(['scheduled', 'llm-tool', 'daemon-api', 'telegram', 'discord']);
export function isOwnChat(meta: SessionMeta): boolean {
  return OWN_SOURCES.has(meta.source) && !isHarnessSessionOrigin(meta.origin) && !isMissionSession(meta) && !meta.rotatedArchiveOf
    && !NOT_A_PERSON.has(meta.sourceKind ?? '') && !systemChat(meta) && !isAnothersChat(meta); // a web chat visitor's words are theirs
}

/** What of a chat may leave: the words of the person and of the answer, with anything that looks like a key masked. Tool rows and system rows stay here. */
export function wordsThatMayLeave(messages: readonly SerializedMessage[]): CopyWords[] {
  const out: CopyWords[] = [];
  const projected = transcriptForAnotherDevice(messages);
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i]!;
    if ((message.role !== 'user' && message.role !== 'assistant') || message.goalInterim || !message.content.trim()) continue;
    out.push({ role: message.role, text: projected[i]!.content, at: message.ts });
  }
  return out;
}

interface Kept { readonly version: 1; readonly on: boolean; readonly onSince?: string; readonly chats: CopyState;
  /** The hash of the person's switch at the server when this computer was switched on: with another one there, this «on» is over. */ readonly ticket?: string;
  /** When this computer learned that the person had switched the copy off on another one. */ readonly offElsewhereAt?: string;
  /** The person said «off» here and the server has not let go of everything yet: nothing is sent, and each round takes away what is left. */ readonly leaving?: boolean;
  /** How often taking the rest away was tried again by itself, and when it is due next. */ readonly leavingTries?: number; readonly leavingNextAt?: string;
  /** The public half of the vault this computer locks with. */ readonly vault?: string;
  /** When words last went up. */ readonly lastCopyAt?: string; /** Why the last round stopped, if it did: bytes that were lacking in the space, or what the door answered (503: nobody answered). */ readonly needBytes?: number; readonly closed?: number }
const EMPTY: Kept = { version: 1, on: false, chats: {} };
export function readCopySwitch(path: string): Kept {
  if (!existsSync(path)) return EMPTY;
  try {
    const value = JSON.parse(readFileSync(path, 'utf8')) as Kept;
    return value?.version === 1 && typeof value.on === 'boolean' && value.chats && typeof value.chats === 'object' ? value : EMPTY;
  } catch { return EMPTY; }
}
function write(path: string, value: Kept): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(`${path}.new`, JSON.stringify(value), { mode: 0o600 });
  renameSync(`${path}.new`, path);
}

export interface CopySwitchDeps {
  /** Where this computer keeps what it sent (no words in it: copy ids, counts and hashes of locked bytes). */
  readonly path: string;
  readonly keys: CopyKeys;
  readonly call: CopyCall;
  readonly chats: () => readonly SessionMeta[];
  readonly load: (id: string) => { readonly meta: SessionMeta; readonly messages: readonly SerializedMessage[] } | null;
  readonly now?: () => Date;
}
export interface CopyRun { readonly on: boolean; readonly copied: number; readonly newPieces: number; readonly sentBytes: number; readonly removed: number;
  /** The space is full: copying stopped, the computer works on. How many bytes the next piece needed. */ readonly full?: number;
  /** The person switched the copy off on another computer: it is off here too. */ readonly elsewhere?: boolean;
  /** The door did not take the request (not signed in, not open for this person): nothing was sent. */ readonly closed?: number }

/** Null: it is on. A number: what the door answered, and nothing is switched on. */
export async function turnCopyOn(deps: Pick<CopySwitchDeps, 'path' | 'now' | 'call'> & Partial<Pick<CopySwitchDeps, 'keys'>>): Promise<number | null> {
  if (readCopySwitch(deps.path).leaving && !(await finishOff(deps)).off) return 503; // the «off» before it is finished first, so that no old copy stays beside the new ones
  const opened = await openSwitch(deps.call);
  if ('closed' in opened) return opened.closed;
  const kept = readCopySwitch(deps.path);
  if (!kept.on || kept.ticket !== opened.ticket) write(deps.path, { ...EMPTY, on: true, onSince: (deps.now?.() ?? new Date()).toISOString(), ticket: opened.ticket, ...(deps.keys ? { vault: Buffer.from(deps.keys.recovery.publicKey).toString('base64') } : {}) });
  return null;
}
/** The switch at the server is not the one this computer was switched on with: off here too, and it is remembered why. What was sent is gone there already. */
export function offElsewhere(path: string, now: Date = new Date()): void { write(path, { ...EMPTY, offElsewhereAt: now.toISOString() }); }

/** One round: new words of own chats go up, and copies of chats that are gone here (or are no longer own chats) are removed there. Does nothing while off. */
export async function runCopy(deps: CopySwitchDeps): Promise<CopyRun> {
  let kept = readCopySwitch(deps.path);
  if (!kept.on) return { on: false, copied: 0, newPieces: 0, sentBytes: 0, removed: 0 };
  if (kept.leaving) { const gone = await finishOff(deps); return { on: !gone.off, copied: 0, newPieces: 0, sentBytes: 0, removed: gone.removed }; }
  const off = { on: false, copied: 0, newPieces: 0, sentBytes: 0, removed: 0 };
  // Switched on before the vault was written down here: without it the card cannot tell the copies of another vault.
  if (!kept.vault) { kept = { ...kept, vault: Buffer.from(deps.keys.recovery.publicKey).toString('base64') }; write(deps.path, kept); }
  const own = new Map(deps.chats().filter(isOwnChat).map(meta => [meta.id, meta]));
  let copied = 0, newPieces = 0, sentBytes = 0, removed = 0;
  const save = (chats: CopyState, more: Partial<Kept> = {}) => { kept = { ...kept, ...more, chats }; write(deps.path, kept); };
  /** `eln chat-copy off` runs in a process of its own: a round that is under way must not switch the copy on again. */
  const stillOn = () => { const now = readCopySwitch(deps.path); return now.on && !now.leaving; };
  for (const [id, was] of Object.entries(kept.chats)) {
    if (own.has(id)) continue;
    const gone = await forgetCopy({ copyId: was.copyId, call: deps.call });
    removed += gone.removed;
    if (gone.left === 0) { const { [id]: _, ...rest } = kept.chats; save(rest); }
  }
  for (const [id, meta] of own) {
    const seen = `${meta.updatedAt} ${meta.messageCount}`;
    if (kept.chats[id]?.seen === seen) continue; // unchanged since it was copied whole: its file is not read
    const loaded = deps.load(id);
    if (!loaded) continue;
    const words = wordsThatMayLeave(loaded.messages);
    let was: CopyKept | null = kept.chats[id] ?? null;
    if (was && words.length < was.sent) { // earlier words were taken out here: the copy starts anew, so that nothing removed stays there
      const gone = await forgetCopy({ copyId: was.copyId, call: deps.call });
      removed += gone.removed;
      if (gone.left) continue;
      const { [id]: _, ...rest } = kept.chats; save(rest); was = null;
    }
    if (was && words.length === was.sent && was.index) { save({ ...kept.chats, [id]: { ...was, seen } }); continue; } // nothing new: nothing is sent
    if (!words.length) continue;
    if (!stillOn()) return off;
    const chat: CopyChat = { id, title: forAnotherDevice({ role: 'user', ts: '', content: meta.title }).content, ...(meta.projectId ? { projectId: meta.projectId } : {}), updatedAt: meta.updatedAt, words };
    const done = await copyChat({ chat, kept: was, keys: deps.keys, call: deps.call, ticket: kept.ticket ?? '' });
    if (!stillOn()) { if (done.kept) await forgetCopy({ copyId: done.kept.copyId, call: deps.call }); return off; } // switched off while this one went up
    if (done.outcome === 'switched-off') { offElsewhere(deps.path, deps.now?.()); return { ...off, elsewhere: true }; }
    if (done.kept) save({ ...kept.chats, [id]: done.outcome === 'copied' ? { ...done.kept, seen } : done.kept }, done.outcome === 'copied' ? { lastCopyAt: (deps.now?.() ?? new Date()).toISOString() } : {});
    if (done.outcome === 'copied') { copied += 1; newPieces += done.newPieces; sentBytes += done.sentBytes; continue; }
    if (done.outcome === 'closed' && done.status === 412 && done.kept) { // a piece is there that this computer does not remember (an answer was lost): this copy starts anew next round
      if ((await forgetCopy({ copyId: done.kept.copyId, call: deps.call })).left === 0) { const { [id]: _, ...rest } = kept.chats; save(rest); }
      continue;
    }
    save(kept.chats, done.outcome === 'full' ? { needBytes: done.needBytes, closed: undefined } : { needBytes: undefined, closed: done.status });
    return done.outcome === 'full' ? { on: true, copied, newPieces, sentBytes, removed, full: done.needBytes } : { on: true, copied, newPieces, sentBytes, removed, closed: done.status };
  }
  if (kept.needBytes !== undefined || kept.closed !== undefined) save(kept.chats, { needBytes: undefined, closed: undefined });
  return { on: true, copied, newPieces, sentBytes, removed };
}

/** An «off» of before goes on. The person may have switched the copy on again on another computer since: that newer word stays, and only this computer is off. */
export async function finishOff(deps: Pick<CopySwitchDeps, 'path' | 'call'>): Promise<{ readonly off: boolean; readonly removed: number }> {
  const there = await weighCopies(deps.call);
  if (!there?.ticket || there.ticket === readCopySwitch(deps.path).ticket) return await turnCopyOff(deps);
  write(deps.path, EMPTY);
  return { off: true, removed: 0 };
}
/** A wake of the service: the unfinished «off» goes on by itself, with waits that double from `waitMs` up to `longestMs`. Null: nothing was due. */
export async function retryOff(deps: Pick<CopySwitchDeps, 'path' | 'call'> & { readonly now: Date; readonly waitMs: number; readonly longestMs: number }): Promise<{ readonly off: boolean } | null> {
  const kept = readCopySwitch(deps.path);
  if (!kept.leaving || (kept.leavingNextAt && deps.now.getTime() < Date.parse(kept.leavingNextAt))) return null;
  const gone = await finishOff(deps).catch(() => ({ off: false }));
  if (gone.off) return { off: true };
  const tries = (kept.leavingTries ?? 0) + 1, wait = Math.min(deps.longestMs, deps.waitMs * 2 ** Math.min(tries - 1, 30));
  const now = readCopySwitch(deps.path);
  if (now.leaving) write(deps.path, { ...now, leavingTries: tries, leavingNextAt: new Date(deps.now.getTime() + wait).toISOString() });
  return { off: false };
}
/** The «off» is written down: nothing is sent any more, and the rounds take away what the server still has. */
export function leaveLater(path: string): void { write(path, { ...readCopySwitch(path), on: true, leaving: true }); }
/** Turning it off: everything at the server goes first; only when the server lists nothing is the switch off and the memory here empty. */
export async function turnCopyOff(deps: Pick<CopySwitchDeps, 'path' | 'call'>): Promise<{ readonly off: boolean; readonly removed: number; readonly stillThere: number }> {
  const gone = await forgetAllCopies({ call: deps.call });
  if (gone.stillThere !== 0) leaveLater(deps.path);
  if (gone.stillThere !== 0) return { off: false, removed: gone.removed, stillThere: gone.stillThere };
  write(deps.path, EMPTY);
  return { off: true, removed: gone.removed, stillThere: 0 };
}
