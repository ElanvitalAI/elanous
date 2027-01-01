import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'bun:test';
import { instantAppsPolicy, translate, wavOf, type AbilityDeps } from './abilities.js';
import { handleInstantApps } from './routes.js';
import { instantAppSays } from './says.js';
import { createInstantAppStore } from './store.js';
import { readInstantAiUsage } from './ai-usage.js';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const page = (words: string) => `<!doctype html><html><head><title>t</title></head><body>${words}</body></html>`;
const deps = (answer: AbilityDeps['answer']): AbilityDeps => ({ policy: instantAppsPolicy(), answer, speak: async () => null });
function world(answer: AbilityDeps['answer'] = async () => 'en\nHello') {
  const root = mkdtempSync(join(tmpdir(), 'instant-apps-')); dirs.push(root);
  const store = createInstantAppStore(root, { pageBytes: 4096, versions: 3 });
  const call = (method: string, path = '', body?: unknown) => handleInstantApps(new Request(`http://x/v1/instant-apps${path}`, { method, ...(body ? { body: JSON.stringify(body) } : {}) }), store, deps(answer));
  return { store, call };
}

test('an app is kept, changed by a new page, and goes back to an older one', async () => {
  const { store, call } = world();
  expect((await (await call('POST', '', { slug: 'translator', title: '실시간 번역기', html: page('one') })).json()).app).toMatchObject({ title: '실시간 번역기', current: 1 });
  await call('POST', '', { slug: 'translator', title: '', html: page('two') });
  expect(store.page('translator')).toContain('two');
  // The first answer drawn again when the chat is opened later.
  expect((await (await call('POST', '', { slug: 'translator', title: 'x', html: page('one') })).json())).toMatchObject({ added: false, version: 1, app: { current: 2, title: '실시간 번역기' } });
  await call('POST', '/translator/use', { version: 1 });
  expect((await (await call('GET', '/translator')).json()).page).toContain('one');
  expect((await call('POST', '/translator/use', { version: 9 })).status).toBe(404);
});

test('an invalid or unavailable requested version never falls back to the live page', async () => {
  const { call } = world();
  await call('POST', '', { slug: 'a', title: 'A', html: page('live') });
  for (const version of ['', '0', 'unknown', '-1', '1.5', '999']) {
    const response = await call('GET', `/a?v=${version}`);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: 'version-unavailable' });
  }
  expect((await (await call('GET', '/a?v=1')).json()).page).toContain('live');
});

test('an app is listed with the line and the picture of its own page, and nothing is made up', async () => {
  const { call } = world();
  const head = (extra: string) => `<!doctype html><html><head><title>t</title>${extra}</head><body></body></html>`;
  await call('POST', '', { slug: 'word-cards', title: '단어 카드', html: head(`<meta content='하루 "열 개" &amp; 복습' name="description">`) });
  await call('POST', '', { slug: 'plain', title: 'P', html: head('<meta name="elanous-icon" content="rocket">') });
  const { apps } = await (await call('GET')).json();
  expect(apps.find((one: { slug: string }) => one.slug === 'word-cards')).toMatchObject({ about: '하루 "열 개" & 복습', icon: 'cards' });
  const none = apps.find((one: { slug: string }) => one.slug === 'plain');
  expect([none.about, none.icon]).toEqual([undefined, undefined]);
  await call('POST', '', { slug: 'plain', title: 'P', html: head('<meta name="elanous-icon" content="money"><meta name="description" content="새 줄">') });
  expect((await (await call('GET')).json()).apps[0]).toMatchObject({ slug: 'plain', about: '새 줄', icon: 'money' });
  expect(instantAppSays('', 'constructor', true)).toEqual({ icon: 'listen' });
  expect([...instantAppSays(head(`<meta name="description" content="${'가'.repeat(200)}">`), 'x', false).about!]).toHaveLength(80);
});

test('half a page, a large one and a name that is a path are refused', async () => {
  const { call } = world();
  for (const [slug, html] of [['a', '<html>half'], ['a', page('x'.repeat(5000))], ['../a', page('x')]]) expect((await call('POST', '', { slug, title: 't', html })).status).toBe(400);
  expect((await call('GET', '/..%2f..%2fsecret')).status).toBe(404);
});

test('the microphone is remembered per app, and put-away fails closed without owner approval', async () => {
  const { store, call } = world();
  await call('POST', '', { slug: 'a', title: 'A', html: page('1') });
  expect(store.read('a')?.allowed).toBeUndefined();
  await call('POST', '/a/allow', { ability: 'microphone', on: true });
  await call('POST', '', { slug: 'a', title: 'A', html: page('2') });
  expect(store.read('a')?.allowed).toEqual(['microphone']);
  expect((await call('POST', '/a/allow', { ability: 'files', on: true })).status).toBe(400);
  expect((await call('POST', '/a/put-away', {})).status).toBe(403);
  expect(store.list().map(app => app.slug)).toEqual(['a']);
});

test('two people share one page: the answer says which language it is in, and a quick model that fails hands over to the own one', async () => {
  const asked: (string | undefined)[] = [];
  const slow = deps(async (_, { provider }) => { asked.push(provider); if (provider) throw new Error('busy'); return 'en\nWhere is the station?'; });
  expect(await translate(slow, { text: '역이 어디예요?', between: ['ko', 'en'] })).toEqual({ text: 'Where is the station?', to: 'en' });
  expect(asked).toEqual([...slow.policy.quickProviders, undefined]);
  expect(await translate(deps(async () => 'Hello there'), { text: '안녕', to: 'en' })).toEqual({ text: 'Hello there', to: 'en' });
  expect(await translate(slow, { text: 'x' })).toBeNull();
});

test('provider attempts are counted separately per instant app, including retries', async () => {
  const root = mkdtempSync(join(tmpdir(), 'instant-ai-')); dirs.push(root);
  const store = createInstantAppStore(root, { pageBytes: 4096, versions: 3 });
  store.save('a', 'A', page('a')); store.save('b', 'B', page('b'));
  const policy = { ...instantAppsPolicy(), quickProviders: ['one', 'two'] };
  const body = JSON.stringify({ text: 'hi' });
  const result = await handleInstantApps(new Request('http://x/v1/instant-apps/a/ask', { method: 'POST', body }), store,
    { policy, answer: async (_, opts) => { if (opts.provider) throw new Error('unavailable'); return 'answer'; }, speak: async () => null });
  expect(result.status).toBe(200);
  expect(readInstantAiUsage(root, 'a')).toMatchObject({ calls: 3, source: 'instant-app ask/translate provider attempts', sentBytes: Buffer.byteLength(body), sentSource: 'instant-app ask/translate request bytes' });
  expect(readInstantAiUsage(root, 'b')).toBeNull();
});

test('unreadable usage ledger returns unreadable marker instead of throwing or reporting zero', () => {
  const corruptRoot = mkdtempSync(join(tmpdir(), 'instant-ai-corrupt-')); dirs.push(corruptRoot);
  writeFileSync(join(corruptRoot, 'ai-usage.sqlite'), 'corrupted-bytes', 'utf8');
  expect(readInstantAiUsage(corruptRoot, 'a')).toEqual({ unreadable: true, source: 'instant-app ask/translate provider attempts' });

  const emptyDbRoot = mkdtempSync(join(tmpdir(), 'instant-ai-empty-db-')); dirs.push(emptyDbRoot);
  writeFileSync(join(emptyDbRoot, 'ai-usage.sqlite'), '', 'utf8');
  expect(readInstantAiUsage(emptyDbRoot, 'a')).toEqual({ unreadable: true, source: 'instant-app ask/translate provider attempts' });
});

test('no voice service is said, so the page uses the voice of the device', async () => {
  const { call } = world();
  await call('POST', '', { slug: 'a', title: 'A', html: page('1') });
  expect((await call('POST', '/a/speak', { text: 'hi' })).status).toBe(503);
  expect(Buffer.from(wavOf(new Uint8Array(4), 24000, 1)).toString('latin1', 0, 4)).toBe('RIFF');
});
