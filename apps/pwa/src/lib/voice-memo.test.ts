// SAVED-THINGS — a voice memo from the recorder's bytes to the words under it, with the real door and store.
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSavedApi } from '../../../../src/nexus/api/saved';
import { savedFiles } from '../../../../src/saved/files';
import { drawAll, PAPER } from '../components/saved/SketchPad';
import { bringFolder, saveThing } from './saved-client';
import { saveSharedScraps, type ShareFetch } from './share-scraps';
import { beingWritten, wavOf, wordsProblem, writeDown } from './voice-memo';

const dirs: string[] = [];
afterEach(() => { for (const one of dirs.splice(0)) rmSync(one, { recursive: true, force: true }); });
const config = { baseUrl: 'https://here.test', token: 'daemon-token' };
function here(speech: (bytes: number, lang: string) => Response) {
  const dir = mkdtempSync(join(tmpdir(), 'voice-memo-')); dirs.push(dir);
  const api = createSavedApi({ dir, guard: async () => null, transcript: async () => null }), heard: number[] = [];
  const fetcher: ShareFetch = async (url, init) => {
    const ask = new Request(String(url), init);
    if (new URL(ask.url).pathname === '/v1/voice/transcribe') { const form = await ask.formData(), audio = form.get('audio') as Blob; heard.push(audio.size); return speech(heard.length, String(form.get('lang'))); }
    const bytes = await ask.arrayBuffer(), headers = new Headers(ask.headers); if (init?.body) headers.set('content-length', String(bytes.byteLength));
    return api.handle(new Request(ask.url, { method: ask.method, headers, ...(init?.body ? { body: bytes } : {}) }));
  };
  return { api, fetcher, heard };
}
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 9]);

test('a memo is kept first; its words come only when asked, in pieces the speech door takes', async () => {
  const { api, fetcher, heard } = here((n, lang) => Response.json({ transcript: `${lang} ${n}번째 말` }));
  const second = new Uint8Array(32_000).fill(3), file = wavOf(Array.from({ length: 330 }, () => second));
  const { thing } = await saveThing(config, { file, seconds: 330, title: '', door: 'key' }, fetcher);
  expect(thing).toMatchObject({ kind: 'sound', length: 330, title: '', picture: false }); expect(heard).toEqual([]);
  const sound = await fetcher('https://here.test/v1/saved/sound?id=' + thing.id);
  expect([sound.headers.get('content-type'), (await sound.arrayBuffer()).byteLength]).toEqual(['audio/wav', 44 + 330 * 32_000]);
  const work = writeDown(config, thing.id, 'ko', fetcher); expect(beingWritten(thing.id)).toBe(true); await work;
  expect(heard).toEqual([300 * 32_000, 30 * 32_000]); expect(beingWritten(thing.id)).toBe(false);
  expect(api.store.piece(thing.id)).toMatchObject({ title: 'ko 1번째 말', body: 'ko 1번째 말\n\nko 2번째 말', kind: 'sound' });
  // The same sound again is the same memo, though its words changed.
  expect((await saveThing(config, { file, seconds: 330, title: '', door: 'key' }, fetcher)).again).toBe(true);
  expect(api.store.list({ q: '2번째' }).total).toBe(1);
});

test('no speech service, or no speech: the sound is still there and the page says so', async () => {
  const off = here(() => Response.json({ error: 'stt-unavailable' }, { status: 503 })), quiet = here(() => Response.json({ transcript: ' ' }));
  for (const [one, said] of [[off, 'check the speech service'], [quiet, 'No speech was heard']] as const) {
    const { thing } = await saveThing(config, { file: wavOf([new Uint8Array(640)]), seconds: 1, title: '', door: 'key' }, one.fetcher);
    const error = await writeDown(config, thing.id, 'ko', one.fetcher).then(() => null, (e: unknown) => e);
    expect(wordsProblem(error)).toContain(said); expect(one.api.store.sound(thing.id)).not.toBeNull(); expect(one.api.store.body(thing.id)).toBe('');
  }
});

test('words the person wrote while the sound was away stay', async () => {
  const one = here(() => { one.api.store.change(one.api.store.list().things[0]!.id, { body: '내가 쓴 말 [[선반]]' }); return Response.json({ transcript: '받아쓴 말' }); });
  const { thing } = await saveThing(config, { file: wavOf([new Uint8Array(640)]), seconds: 1, title: '', door: 'key' }, one.fetcher);
  await writeDown(config, thing.id, 'ko', one.fetcher);
  expect(one.api.store.piece(thing.id)).toMatchObject({ body: '내가 쓴 말 [[선반]]', links: [{ name: '선반', id: null }] });
});

test('a drawing and a memo go out as files and come back as they were', async () => {
  const one = here(() => new Response()), two = here(() => new Response());
  await saveThing(config, { file: new File([PNG], 'sketch.png', { type: 'image/png' }), drawn: true, title: '선반 배치', door: 'key' }, one.fetcher);
  const memo = (await saveThing(config, { file: wavOf([new Uint8Array(640)]), seconds: 48, title: '', door: 'key' }, one.fetcher)).thing;
  one.api.store.change(memo.id, { body: '관람 동선\n왼쪽으로 돌면 [[선반 배치]]', note: '다시 듣기' });
  const out = savedFiles(one.api.store, one.api.store.ids());
  expect(out.map((file) => file.name).sort()).toEqual(['관람 동선.md', '선반 배치.md', '손그림/선반 배치.png', '음성/관람 동선.wav']);
  const folder = out.map(({ name, bytes }) => { const file = new File([new Uint8Array(bytes)], name.split('/').pop()!); Object.defineProperty(file, 'webkitRelativePath', { value: `갈무리/${name}` }); return file; });
  expect(await bringFolder(config, folder, two.fetcher)).toEqual({ came: 2, same: 0 });
  const back = two.api.store.list().things, sound = back.find((thing) => thing.kind === 'sound')!;
  expect(back.find((thing) => thing.kind === 'sketch')).toMatchObject({ title: '선반 배치', picture: true });
  expect(sound).toMatchObject({ title: '관람 동선', length: 48, note: '다시 듣기' }); expect(two.api.store.body(sound.id)).toBe('관람 동선\n왼쪽으로 돌면 [[선반 배치]]');
  expect(await bringFolder(config, folder, two.fetcher)).toEqual({ came: 0, same: 2 });
  // Put away and deleted for good, its sound file goes too.
  const file = two.api.store.sound(sound.id)!.file; two.api.store.many([sound.id], 'away'); two.api.store.many([sound.id], 'remove'); expect(await Bun.file(file).exists()).toBe(false);
});

test('a voice memo shared from a phone stays here; it is not sent anywhere', async () => {
  const { api, fetcher, heard } = here(() => new Response());
  const m4a = new File([Uint8Array.from([0, 0, 0, 28, ...Buffer.from('ftypM4A '), 0, 0, 0, 0])], '새 녹음.m4a', { type: 'audio/x-m4a' });
  const result = await saveSharedScraps({ id: 's', title: '', text: '', url: '', files: [m4a], fileKeys: ['f'], combinedText: '' }, { baseUrl: config.baseUrl, daemonToken: config.token, fetcher });
  expect(result).toEqual({ saved: ['새 녹음.m4a'], failed: [] }); expect(api.store.list().things[0]).toMatchObject({ kind: 'sound', title: '새 녹음' }); expect(heard).toEqual([]);
});

test('a drawing is drawn on white paper, each line in its ink', () => {
  const did: string[] = [], pen = new Proxy({} as Record<string, unknown>, { get: (all, name: string) => all[name] ?? ((...at: number[]) => { did.push(`${name} ${at.join(' ')}`); }), set: (all, name: string, value) => { all[name] = value; if (/Style$/.test(name)) did.push(String(value)); return true; } });
  drawAll(pen as never, [{ ink: '#E5484D', points: [[1, 1], [5, 5], [9, 1]] }]);
  expect(did).toEqual(['#FFFFFF', `fillRect 0 0 ${PAPER.width} ${PAPER.height}`, '#E5484D', 'beginPath ', 'moveTo 1 1', 'quadraticCurveTo 5 5 7 3', 'lineTo 9 1', 'stroke ']);
});
