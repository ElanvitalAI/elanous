import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sodium from 'libsodium-wrappers';
import { openVaultItem, type VaultCard, type VaultItem } from '../members/vault-items.js';
import { copyMark, fileMarkOf, lockFile, mergeCopies, openCopy, openFile, sealCopy } from './copy.js';
import { SavedStore } from './store.js';

const dirs: string[] = [];
afterEach(() => { for (const one of dirs.splice(0)) rmSync(one, { recursive: true, force: true }); });
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 1, 2, 3, 4]);
async function card(): Promise<VaultCard> {
  await sodium.ready; const box = sodium.crypto_box_keypair(), sign = sodium.crypto_sign_keypair();
  return { vault: 'v1', recoverySecret: box.privateKey, recoveryPublic: box.publicKey, senderPrivate: sign.privateKey, senderPublic: sign.publicKey };
}
/** A made-up server: it holds what it is given and knows nothing else. */
class Shelf { rows = new Map<string, { row: VaultItem; n: number }>(); files = new Map<string, Uint8Array>(); n = 0; sent = 0;
  text(): string { return JSON.stringify([...this.rows.values()]) + [...this.files.values()].map((one) => Buffer.from(one).toString('latin1') + Buffer.from(one).toString('utf8')).join(''); } }
class Device {
  readonly store: SavedStore; heard = 0;
  constructor(readonly keys: VaultCard, readonly shelf: Shelf, clock?: () => Date) { const dir = mkdtempSync(join(tmpdir(), 'saved-copy-')); dirs.push(dir); this.store = new SavedStore(dir, clock); }
  private async file(name: string): Promise<void> { if (this.store.fileFor(name)) return; const sha = name.slice(0, 64); this.store.bringFile(name, await openFile(this.keys, sha, this.shelf.files.get(fileMarkOf(this.keys, sha))!)); }
  /** Hears first, then tells: once more is always enough. */
  async sync(): Promise<void> {
    for (const { row, n } of [...this.shelf.rows.values()].sort((a, b) => a.n - b.n)) if (n > this.heard) {
      const one = await openCopy(this.keys, row, async (mark) => this.shelf.files.get(mark)!);
      if ('page' in one && one.page.picture) await this.file(one.page.picture);
      this.store.takeCopy(one);
    }
    const { things, gone } = this.store.toCopy();
    for (const { id, version } of things) {
      const one = this.store.copy(id), { row, files } = await sealCopy(this.keys, one, { epoch: 'e', seen: 0 }), picture = one.page.picture && this.store.fileFor(one.page.picture);
      for (const file of [...files, ...(picture ? [await lockFile(this.keys, picture)] : [])]) this.shelf.files.set(file.mark, file.bytes);
      this.shelf.rows.set(row.mark, { row, n: ++this.shelf.n }); this.shelf.sent += 1; this.store.copied(id, version, one.times);
    }
    for (const one of gone) { const { row } = await sealCopy(this.keys, one, { epoch: 'e', seen: 0 }); this.shelf.rows.set(row.mark, { row, n: ++this.shelf.n }); this.shelf.sent += 1; this.store.told(one); }
    this.heard = this.shelf.n;
  }
  all(): unknown { return this.store.list({ limit: 200 }).things.map((one) => [one.id, one.title, one.tags, one.note, this.store.body(one.id), one.picture]).sort((a, b) => (String(a[0]) < String(b[0]) ? -1 : 1)); } // 출처: #61043 — more things than this test ever saves
}
async function two(): Promise<{ a: Device; b: Device; shelf: Shelf; settle: () => Promise<void> }> {
  const keys = await card(), shelf = new Shelf(), a = new Device(keys, shelf), b = new Device(keys, shelf);
  return { a, b, shelf, settle: async () => { for (let n = 0; n < 3; n += 1) { await a.sync(); await b.sync(); } } };
}

test('a day of one device stands on the other, and the server sees no word of it', async () => {
  const { a, b, shelf, settle } = await two();
  const long = `긴 글 ${'가마의 불꽃 '.repeat(20_000)}`;
  const page = a.store.save({ address: 'https://clay.example/secret-page' }).thing; a.store.took(page.id, { how: 'read', title: '청자의 푸른빛', who: '흙방', text: long, tags: ['도자기'], picture: { bytes: PNG, type: 'image/png' } });
  const note = a.store.save({ text: '전시 입구\n물레 소리' }).thing, idea = a.store.keepIdea({ title: '불의 온도로 걷는 전시', body: '온도 순서로 걸어요.', from: [{ id: page.id, words: '가마의 불꽃' }] });
  a.store.wentOut(idea.id, 'chat', 'chat-1', '동선 짜기'); a.store.save({ picture: { bytes: Uint8Array.from([...PNG, 9]), name: '선반.png', drawn: true } });
  await settle();
  expect(b.all()).toEqual(a.all()); expect(b.store.list().total).toBe(4);
  expect(Buffer.from(b.store.fileFor(b.store.copy(page.id).page.picture!)!).equals(Buffer.from(PNG))).toBe(true);
  expect(b.store.body(page.id)).toBe(a.store.body(page.id));
  const there = b.store.piece(idea.id); expect([there.from.map((one) => [one.title, one.words, one.who]), there.went.map((one) => one.ref)]).toEqual([[['청자의 푸른빛', '가마의 불꽃', '흙방']], ['chat-1']]);
  for (const word of ['청자', '전시', '물레', 'clay.example', 'secret-page', '도자기', '가마', '흙방', page.id, note.id, Buffer.from(PNG).toString('latin1')]) expect(shelf.text()).not.toContain(word);
  // Nothing changed: nothing is sent.
  const sent = shelf.sent; await settle(); expect(shelf.sent).toBe(sent);
});

test('changes on both sides: other fields come together, and words written on both sides both stay', async () => {
  const { a, b, settle } = await two();
  const id = a.store.save({ text: '첫 줄' }).thing.id; await settle();
  a.store.change(id, { tags: ['전시'] }); b.store.change(id, { title: '새 이름' }); await settle();
  expect(b.all()).toEqual(a.all()); expect([a.store.thing(id).title, a.store.thing(id).tags]).toEqual(['새 이름', ['전시']]);
  a.store.change(id, { body: '컴퓨터에서 쓴 글' }); await new Promise((done) => setTimeout(done, 5)); b.store.change(id, { body: '휴대폰에서 쓴 글' }); await settle(); // wait-reason: the second device writes a few ms later, so the later one is known
  expect(b.all()).toEqual(a.all()); expect(a.store.body(id)).toBe('휴대폰에서 쓴 글\n\n---\n\n컴퓨터에서 쓴 글');
  // One side only, afterwards: no second round of joining.
  b.store.change(id, { body: '정리한 글' }); await settle(); expect([a.store.body(id), b.store.body(id)]).toEqual(['정리한 글', '정리한 글']);
});

test('putting away travels, but never wins over a later change; gone for good stays gone', async () => {
  const { a, b, settle } = await two();
  const id = a.store.save({ text: '하나' }).thing.id, other = a.store.save({ text: '둘' }).thing.id; await settle();
  a.store.many([id, other], 'away'); await new Promise((done) => setTimeout(done, 5)); b.store.change(id, { note: '이건 아직 써요' }); await settle(); // wait-reason: the second device writes a few ms later, so the later one is known
  expect([a.store.thing(id).state, b.store.thing(id).state, a.store.thing(other).state, b.store.thing(other).state]).toEqual(['here', 'here', 'away', 'away']);
  b.store.many([other], 'remove'); await settle();
  expect([a, b].map((one) => { try { one.store.thing(other); return 'there'; } catch { return 'gone'; } })).toEqual(['gone', 'gone']);
  await settle(); expect(a.store.list({ away: true }).total).toBe(0);
});

test('one address saved on two devices is one thing, with both quotes, tags and ideas', async () => {
  const { a, b, settle } = await two();
  const one = a.store.save({ address: 'https://clay.example/a', quote: '첫 문장', tags: ['불'] }).thing; a.store.took(one.id, { how: 'read', title: '유약', text: '본문', picture: { bytes: PNG, type: 'image/png' } });
  await new Promise((done) => setTimeout(done, 5)); // wait-reason: the second device writes a few ms later, so the later one is known
  const two2 = b.store.save({ address: 'https://clay.example/a', quote: '둘째 문장', tags: ['흙'] }).thing; b.store.took(two2.id, { how: 'read', title: '유약', text: '본문', picture: { bytes: PNG, type: 'image/png' } });
  const idea = b.store.keepIdea({ title: '색 견본', body: '봉투에 담아요.', from: [{ id: two2.id, words: '본문' }] });
  await settle();
  expect(b.all()).toEqual(a.all()); expect([a.store.list({ kind: 'page' }).total, a.store.list({ kind: 'page' }).things[0]!.id]).toEqual([1, one.id]);
  const kept = a.store.thing(one.id); expect([kept.note.includes('첫 문장'), kept.note.includes('둘째 문장'), kept.tags.includes('불') && kept.tags.includes('흙'), !!a.store.picture(one.id), !!b.store.picture(one.id)]).toEqual([true, true, true, true, true]);
  expect([a, b].map((dev) => dev.store.piece(idea.id).from.map((from) => from.id))).toEqual([[one.id], [one.id]]);
});

test('two devices that join at the same time write the same; the order does not matter', () => {
  const dir = mkdtempSync(join(tmpdir(), 'saved-copy-')); dirs.push(dir); const store = new SavedStore(dir), id = store.save({ text: '처음' }).thing.id, base = store.copy(id);
  const x = { ...base, body: '가', times: { body: '2026-12-28T10:00:00.000Z' }, savedAt: '2026-12-01T00:00:00.000Z' }, y = { ...x, body: '나', times: { body: '2026-12-28T10:00:00.000Z' } };
  expect(mergeCopies(x, y, {})).toEqual(mergeCopies(y, x, {})); expect(mergeCopies(x, y, {}).body.split('\n\n---\n\n').sort()).toEqual(['가', '나']);
});

test('another card opens nothing; a row in another place or a changed file is refused', async () => {
  const keys = await card(), dir = mkdtempSync(join(tmpdir(), 'saved-copy-')); dirs.push(dir); const store = new SavedStore(dir), one = store.copy(store.save({ text: '비밀 생각' }).thing.id);
  const { row } = await sealCopy(keys, one, { epoch: 'e', seen: 0 }), none = async (): Promise<Uint8Array> => { throw new Error('no file'); };
  expect(row.mark).toBe(copyMark(keys, one.id)); expect(await openCopy(keys, row, none)).toEqual(one);
  await expect(openCopy(await card(), row, none)).rejects.toThrow();
  await expect(openVaultItem(keys, row, 'present')).rejects.toThrow('VAULT_ITEM_VAULT_INVALID'); // never a key of the vault
  const locked = await lockFile(keys, PNG), sha = new Bun.CryptoHasher('sha256').update(PNG).digest('hex'), broken = Uint8Array.from(locked.bytes); broken[broken.length - 1]! ^= 1;
  expect(Buffer.from(await openFile(keys, sha, locked.bytes)).equals(Buffer.from(PNG))).toBe(true); await expect(openFile(keys, sha, broken)).rejects.toThrow();
  expect(() => store.bringFile(`${'0'.repeat(64)}.png`, PNG)).toThrow('SAVED_FILE_INVALID'); expect(() => store.bringFile('../x.png', PNG)).toThrow('SAVED_FILE_INVALID');
});

test('there is no door: the copy module names no address and asks nobody', () => {
  const text = readFileSync(new URL('./copy.ts', import.meta.url), 'utf8'); expect(/fetch|https?:|WebSocket|node:http/.test(text)).toBe(false);
});
