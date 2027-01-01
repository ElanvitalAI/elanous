/**
 * SAVED-THINGS — the copy of one kept thing for the person's other devices: what it holds, how two of them become one, and how it is locked.
 * Nothing here talks to a server. A server that keeps these sees a mark, a size and a time: neither a title, a tag, an address nor a word.
 * The lock is the one of the vault (src/members/vault-items.ts), opened by the same recovery card. (내부 문서 `SAVED-THINGS` §2)
 */
import { createHash, createHmac } from 'node:crypto';
import sodium from 'libsodium-wrappers';
import { makeVaultItem, openVaultItem, vaultNameKey, vaultNameMark, type VaultCard, type VaultItem } from '../members/vault-items.js';
import type { Reading, SavedKind, WentTo } from './store.js';

/** Times of the fields that were ever changed; a field without one is as old as the thing. */
export type Times = Readonly<Record<string, string>>;
export interface SavedCopy {
  v: 1; id: string; kind: SavedKind; address: string | null; savedAt: string; topAt: string; door: string; times: Times;
  title: string; ownTitle: boolean; tags: string[]; summary: string | null; note: string; body: string; state: 'here' | 'away'; awayAt: string | null;
  /** What its page said, or its one file. */
  page: { site: string | null; who: string | null; length: number | null; reading: Reading; missing: string | null; picture: string | null };
  from: { id: string; words: string }[]; went: WentTo[];
}
/** It was deleted for good, or became one with another thing. */
export interface SavedGone { v: 1; id: string; gone: string }

const OWN_WORDS: ReadonlySet<string> = new Set(['note', 'idea', 'sound']), CONTENT = ['title', 'tags', 'note', 'body'] as const;
const timeOf = (one: SavedCopy, field: string): string => one.times[field] ?? (field === 'tags' ? one.times.read : undefined) ?? one.savedAt;
/** The last time a person changed what it says. Reading its page again is no change. */
export const changedAt = (one: SavedCopy): string => CONTENT.reduce((last, field) => (one.times[field] && one.times[field]! > last ? one.times[field]! : last), one.savedAt);
const after = (at: string): string => new Date(Date.parse(at) + 1).toISOString();
const by = <T>(list: readonly T[], key: (one: T) => string): T[] => [...new Map(list.map((one) => [key(one), one])).values()];

/**
 * Two copies become one, the same one on every device, whoever does it. Field by field the later one stays. Words written on both sides since
 * they last agreed both stay, the later ones on top. Putting away does not win over a change made after it.
 * `agreed`: the times both had. Null: they never met, two saves of one address.
 */
export function mergeCopies(mine: SavedCopy, theirs: SavedCopy, agreed: Times | null): SavedCopy {
  // The same moment on both sides still has one winner everywhere.
  const later = (field: string): SavedCopy => { const a = timeOf(mine, field), b = timeOf(theirs, field); return a === b ? (JSON.stringify(mine) > JSON.stringify(theirs) ? mine : theirs) : a > b ? mine : theirs; };
  const times: Record<string, string> = {};
  for (const field of new Set([...Object.keys(mine.times), ...Object.keys(theirs.times)])) times[field] = [mine.times[field] ?? '', theirs.times[field] ?? ''].sort()[1]!;
  const words = (field: 'note' | 'body'): string => {
    const win = later(field), lose = win === mine ? theirs : mine, a = win[field].trim(), b = lose[field].trim();
    const wrote = (one: SavedCopy): boolean => (agreed ? timeOf(one, field) > (agreed[field] ?? one.savedAt) : !!one[field].trim());
    if (a === b || !wrote(mine) || !wrote(theirs) || !b || a.includes(b)) return win[field];
    times[field] = after(timeOf(win, field));
    return b.includes(a) ? lose[field] : `${a}\n\n---\n\n${b}`;
  };
  const read = later('read'), written = OWN_WORDS.has(mine.kind), body = written ? words('body') : read.body || mine.body || theirs.body, note = words('note');
  const named = mine.ownTitle === theirs.ownTitle ? later(mine.ownTitle ? 'title' : written ? 'body' : 'read') : mine.ownTitle ? mine : theirs;
  const put = later('state'), changed = [changedAt(mine), changedAt(theirs)].sort()[1]!, away = put.state === 'away' && !(changed > timeOf(put, 'state'));
  if (put.state === 'away' && !away) times.state = after(changed);
  return {
    v: 1, id: mine.id < theirs.id ? mine.id : theirs.id, kind: mine.kind, address: mine.address ?? theirs.address, door: mine.savedAt <= theirs.savedAt ? mine.door : theirs.door,
    savedAt: [mine.savedAt, theirs.savedAt].sort()[0]!, topAt: [mine.topAt, theirs.topAt].sort()[1]!, times,
    title: named.title, ownTitle: named.ownTitle, tags: agreed ? later('tags').tags : by([...mine.tags, ...theirs.tags].sort(), (one) => one.toLowerCase()), summary: later('summary').summary ?? mine.summary ?? theirs.summary,
    note, body, state: away ? 'away' : 'here', awayAt: away ? put.awayAt : null, page: read.page,
    from: by([...mine.from, ...theirs.from].sort((a, b) => (a.id + a.words < b.id + b.words ? -1 : 1)), (one) => one.id),
    went: by([...mine.went, ...theirs.went].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0)), (one) => `${one.way}\n${one.ref}`),
  };
}

const NAME = 'saved/', FILE = 'saved-file/';
/** A place of its own under the same card: what belongs here is no key of the vault, and no key of the vault is a kept thing. */
const cardHere = (card: VaultCard): VaultCard => ({ ...card, vault: `${card.vault}:saved` });
/** How the server finds a row again. Only the card can say which thing it is. */
export const copyMark = (card: VaultCard, id: string): string => vaultNameMark(card.recoverySecret, cardHere(card).vault, NAME + id);

/** Longer text goes as a file of its own, so a row stays small. */
const BODY_BYTES = 120_000;
export const isLongBody = (copy: Pick<SavedCopy, 'body'>): boolean => Buffer.byteLength(JSON.stringify(copy.body)) > BODY_BYTES;
export type Sealed = { row: VaultItem; /** Files that must be there before the row: the long text of it. */ files: LockedFile[] };
export interface LockedFile { mark: string; bytes: Uint8Array }

const shaOf = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const fileMark = (card: VaultCard, sha: string): string => vaultNameMark(card.recoverySecret, cardHere(card).vault, FILE + sha);
const fileKey = (card: VaultCard, sha: string): Uint8Array => createHmac('sha256', vaultNameKey(card.recoverySecret, cardHere(card).vault)).update(`elanous-saved-file-key@1\0${sha}`).digest();
/** A file is locked by a key only the card can make again from its content, so the same picture is one file and is sent once. */
export async function lockFile(card: VaultCard, bytes: Uint8Array): Promise<LockedFile> {
  await sodium.ready; const sha = shaOf(bytes), mark = fileMark(card, sha), nonce = sodium.randombytes_buf(sodium.crypto_aead_xchacha20poly1305_ietf_NPUBBYTES);
  return { mark, bytes: Buffer.concat([nonce, sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(bytes, Buffer.from(mark), null, nonce, fileKey(card, sha))]) };
}
export async function openFile(card: VaultCard, sha: string, locked: Uint8Array): Promise<Uint8Array> {
  await sodium.ready; const cut = sodium.crypto_aead_xchacha20poly1305_ietf_NPUBBYTES;
  const bytes = sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(null, locked.subarray(cut), Buffer.from(fileMark(card, sha)), locked.subarray(0, cut), fileKey(card, sha));
  if (shaOf(bytes) !== sha) throw new Error('SAVED_FILE_INVALID');
  return bytes;
}
/** What the server calls the file of this content. */
export const fileMarkOf = fileMark;

export async function sealCopy(card: VaultCard, one: SavedCopy | SavedGone, at: { epoch: string; seen: number }): Promise<Sealed> {
  const place = cardHere(card), name = NAME + one.id;
  // A thing that is gone still says when: a change made after that brings it back.
  if ('gone' in one || !isLongBody(one)) return { row: await makeVaultItem(place, { name, value: JSON.stringify(one), ...at }), files: [] };
  const body = Buffer.from(one.body);
  return { row: await makeVaultItem(place, { name, value: JSON.stringify({ ...one, body: '', long: shaOf(body) }), ...at }), files: [await lockFile(card, body)] };
}
/** `file` brings a locked file by its mark. A row that is not what it says it is, is refused. */
export async function openCopy(card: VaultCard, row: VaultItem, file: (mark: string) => Promise<Uint8Array>): Promise<SavedCopy | SavedGone> {
  const { name, value } = await openVaultItem(cardHere(card), row, 'present'), read = JSON.parse(value ?? 'null') as (SavedCopy & { long?: string }) | SavedGone | null;
  if (!read || read.v !== 1 || name !== NAME + read.id) throw new Error('SAVED_COPY_INVALID');
  if ('gone' in read || !read.long) return read;
  const { long, ...copy } = read; return { ...copy, body: Buffer.from(await openFile(card, long, await file(fileMark(card, long)))).toString('utf8') };
}
