// SAVED-THINGS — the page's own functions against the real door and store of 갈무리.
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSavedApi } from '../../../../src/nexus/api/saved';
import { savedFiles } from '../../../../src/saved/files';
import { bringFolder, savedList, saveThing } from './saved-client';
import { keptHere, saveSharedScraps, type ShareFetch } from './share-scraps';
import type { SharedPayload } from './share-target-store';

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 1, 2, 3, 4]);
const dirs: string[] = [];
afterEach(() => { for (const one of dirs.splice(0)) rmSync(one, { recursive: true, force: true }); });
const config = { baseUrl: 'https://here.test', token: 'daemon-token' };
function here() {
  const dir = mkdtempSync(join(tmpdir(), 'saved-client-')); dirs.push(dir);
  const api = createSavedApi({ dir, guard: async () => null, transcript: async () => null, fetch: async () => new Response('', { status: 404 }) });
  const fetcher: ShareFetch = async (url, init) => { const ask = new Request(String(url), init); const bytes = await ask.arrayBuffer(); const headers = new Headers(ask.headers); if (init?.body) headers.set('content-length', String(bytes.byteLength)); return api.handle(new Request(ask.url, { method: ask.method, headers, ...(init?.body ? { body: bytes } : {}) })); };
  return { api, fetcher };
}
const shared = (files: File[], text = ''): SharedPayload => ({ id: 's1', title: '', text, url: '', files, fileKeys: files.map((_, n) => `f${n}`), combinedText: '' });

test('a list longer than 200 shows its last one', async () => {
  const { api, fetcher } = here();
  for (let n = 0; n < 201; n += 1) api.store.save({ text: `메모 ${n}` });
  const list = await savedList(config, { sort: 'new' }, 240, fetcher);
  expect([list.total, list.things.length, list.things.at(-1)!.title]).toEqual([201, 201, '메모 0']);
  expect((await savedList(config, {}, 60, fetcher)).things).toHaveLength(60);
}, 60_000); // 201 real writes: slow on a busy disk

test('an exported folder comes back whole: pictures, their memos and their tags', async () => {
  const one = here(), two = here();
  one.api.store.save({ picture: { bytes: PNG, name: '선반: 가을.png' }, quote: '아래 칸은 비워 둔다', tags: ['전시 준비'] });
  const page = one.api.store.save({ address: 'https://clay.example/a', quote: '고른 글' }).thing;
  one.api.store.took(page.id, { how: 'read', title: '청자', text: '본문', tags: ['도자기'], picture: { bytes: Uint8Array.from([...PNG, 5]), type: 'image/png' } });
  one.api.store.save({ text: '그냥 메모' });
  // A Mac hands file names over in pieces (NFD), and says where they lay in the folder.
  const folder = savedFiles(one.api.store, one.api.store.ids()).map(({ name, bytes }) => {
    const file = new File([new Uint8Array(bytes)], name.split('/').pop()!.normalize('NFD'), { type: name.endsWith('.png') ? 'image/png' : 'text/markdown' });
    Object.defineProperty(file, 'webkitRelativePath', { value: `갈무리/${name}`.normalize('NFD') }); return file;
  });
  expect(await bringFolder(config, folder, two.fetcher)).toEqual({ came: 3, same: 0 });
  const back = two.api.store.list().things;
  expect(back.find((thing) => thing.kind === 'picture')).toMatchObject({ title: '선반: 가을', note: '아래 칸은 비워 둔다', tags: ['전시 준비'], picture: true });
  expect(back.find((thing) => thing.kind === 'page')).toMatchObject({ title: '청자', note: '> 고른 글', tags: ['도자기'], picture: true });
  expect(await bringFolder(config, folder, two.fetcher)).toEqual({ came: 0, same: 3 });
});

test('shared sound and video take the members’ way, the rest is kept here', async () => {
  const { api, fetcher } = here(), scraps: string[] = [], done: string[] = [];
  const both: ShareFetch = async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path.startsWith('/v1/saved')) return fetcher(url, init);
    if (path === '/v1/members') return Response.json({ member: { id: 'm' }, appSlot: { appSlug: 'my-app' } });
    if (path.endsWith('/storage/uploads')) return Response.json({ url: 'https://here.test/upload/x' });
    if (path === '/upload/x') return new Response(null, { status: 201 });
    if (path === '/v1/scraps') { scraps.push(JSON.parse(String(init?.body)).kind); return Response.json({ id: `scrap-${scraps.length}` }, { status: 201 }); }
    throw new Error(`unexpected ${path}`);
  };
  const files = [new File([PNG], 'shelf.png'), new File(['s'], 'memo.m4a', { type: 'audio/mp4' }), new File(['v'], 'kiln.mov', { type: 'video/quicktime' }), new File(['h'], 'IMG_1.heic', { type: 'image/heic' }), new File(['?'], 'a.bin')];
  const result = await saveSharedScraps(shared(files, 'https://clay.example/a'), { baseUrl: config.baseUrl, daemonToken: config.token, fetcher: both, onSaved: (key) => { done.push(key); } });
  expect(scraps).toEqual(['voice', 'video', 'photo']);
  expect(done).toEqual(['url', 'file:0', 'file:1', 'file:2', 'file:3']);
  expect(result.failed).toEqual(['a.bin: 지원하지 않는 파일 형식입니다.']);
  expect(api.store.list().things.map((one) => one.kind).sort()).toEqual(['page', 'picture']);
  // A second try sends nothing twice, and the page finds the link it kept.
  await saveSharedScraps(shared(files, 'https://clay.example/a'), { baseUrl: config.baseUrl, daemonToken: config.token, fetcher: both, completedKeys: new Set(done) });
  expect(scraps).toHaveLength(3);
  const link = api.store.list({ kind: 'page' }).things[0]!;
  expect(await keptHere({ baseUrl: config.baseUrl, daemonToken: config.token, fetcher }, link.id)).toMatchObject({ id: link.id, kind: 'web', raw: { url: 'https://clay.example/a' } });
});

test('a picture is kept as a picture', async () => {
  const { fetcher } = here();
  expect((await saveThing(config, { file: new File([PNG], 'a.png', { type: 'image/png' }), door: 'page' }, fetcher)).thing.kind).toBe('picture');
});
