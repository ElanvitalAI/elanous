import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { actionFolders } from './list.js';
import { runAction, type ActionHands } from './run.js';

const folders = { ...actionFolders(), mine: join(mkdtempSync(join(tmpdir(), 'no-own-')), 'none') };
function desk(answer: (path: string) => Response = () => Response.json({ id: 'chat-1', again: false })) {
  const calls: { path: string; body: any }[] = []; let at = 1_000_000;
  const hands: ActionHands = { inside: async (path, body) => { calls.push({ path, body }); return answer(path); }, waits: () => 2, runs: () => 1, asks: { ask: async () => { throw new Error('no action of ours asks'); }, askScript: async () => { throw new Error('no script here'); }, wake() {}, stop() {} } };
  return { calls, pass: (ms: number) => { at += ms; }, press: (action: unknown, more: object = {}, lang: 'ko' | 'en' = 'ko') => runAction({ action, ...more }, hands, { lang, folders, now: () => at }) };
}

test('a second tap within seconds is one, later it is a new press, and one number is one press for good', async () => {
  const d = desk(), text = `milk ${crypto.randomUUID()}`, once = crypto.randomUUID();
  const [a, b] = await Promise.all([d.press('keep', { with: { text }, once }), d.press('keep', { with: { text }, once: crypto.randomUUID() })]);
  expect(a).toEqual({ status: 200, body: { ok: true, said: '갈무리에 넣었어요' } }); expect(b).toEqual(a); expect(d.calls).toHaveLength(1);
  d.pass(6_000); await d.press('keep', { with: { text }, once }); expect(d.calls).toHaveLength(1);
  await d.press('keep', { with: { text } }); expect(d.calls).toHaveLength(2);
});

test('a new send-out press asks again after its previous approval', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'action-fresh-'));
  writeFileSync(join(folder, 'send.yaml'), 'version: action@1\nid: send\ntitle: { ko: 보내기, en: Send }\nkind: send-out\nrun:\n  work: { ko: 보내기, en: Send }\n');
  let asks = 0;
  const hands: ActionHands = {
    inside: async () => { throw new Error('not used'); }, waits: () => 0, runs: () => 0,
    asks: { ask: async () => ({ status: 409, body: { error: 'needs-yes', ask: { runId: `question-${++asks}` } } }), askScript: async () => { throw new Error('no script here'); }, wake() {}, stop() {} },
  };
  try {
    const options = { lang: 'ko' as const, folders: { ours: folder, mine: join(folder, 'missing') }, now: () => 1_000_000 };
    const first = await runAction({ action: 'send' }, hands, options);
    const second = await runAction({ action: 'send' }, hands, options);
    expect(first.body.ask).toEqual({ runId: 'question-1' });
    expect(second.body.ask).toEqual({ runId: 'question-2' });
  } finally { rmSync(folder, { recursive: true, force: true }); }
});

test('what failed may be pressed again at once', async () => {
  let up = false; const d = desk(() => up ? Response.json({ again: false }) : Response.json({ error: 'failed' }, { status: 500 })), press = { with: { text: `bread ${crypto.randomUUID()}` }, once: crypto.randomUUID() };
  expect((await d.press('keep', press)).status).toBe(502); up = true;
  expect((await d.press('keep', press)).body.ok).toBe(true); expect(d.calls).toHaveLength(2);
});

test('only words and one web address come with a press, and the address loses its keys', async () => {
  const d = desk(), at = crypto.randomUUID();
  for (const bad of [{ file: 'x' }, { text: 1 }, { link: 'javascript:alert(1)' }, ['x'], 'x']) expect((await d.press('keep', { with: bad })).status).toBe(400);
  expect((await d.press('keep', { with: { text: 'a'.repeat(8001) } })).status).toBe(413);
  expect((await d.press('ask', { with: { link: 'https://a.example.test/' } })).body.error).toBe('needs-text');
  for (const bad of [undefined, '', 5]) expect((await d.press(bad)).status).not.toBe(200);
  expect((await d.press('keep', { once: 'short' })).status).toBe(400); expect((await d.press('unknown')).status).toBe(404); expect(d.calls).toEqual([]);
  await d.press('keep', { with: { text: 'why', link: `https://a.example.test/${at}?token=abc&page=2` } });
  expect(d.calls.at(-1)).toEqual({ path: '/v1/saved', body: { address: `https://a.example.test/${at}?page=2`, quote: 'why', door: 'action' } });
  expect((await d.press('ask', { with: { text: at, link: 'https://a.example.test/' } })).body.open).toBe('/app/chat/?session=chat-1');
  expect(d.calls.at(-1)!.body).toMatchObject({ to: { kind: 'new' }, said: at, ring: true, things: [{ kind: 'page', title: 'a.example.test', url: 'https://a.example.test/' }] });
});

test('a phone press cannot include a script or other creation fields', async () => {
  const d = desk();
  expect(await d.press('status', { script: '#!/bin/sh\necho hello' })).toEqual({ status: 400, body: { error: 'bad-action' } });
  expect(d.calls).toEqual([]);
});

test('the state is one short line in the language of the phone, made anew each time', async () => {
  const d = desk(); expect((await d.press('status')).body).toEqual({ ok: true, said: '기다리는 물음 2개 · 하는 일 1개' }); expect((await d.press('status', {}, 'en')).body.said).toBe('2 waiting for you · 1 running');
});
