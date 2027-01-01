// The page's own diary, the real listener with the real key of a phone, the real store and the real command. Made up: the browser around the page (its small
// store, its events), the network that is there or not, and Apple. The rows «a notice came» are written by the phone app from build 12 on: here they are handed in
// at the same door as it will do.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { claimPhoneInvite, listPhones, makePhoneInvite } from '../../../auth/phone-keys.js';
import { phoneDo, phoneLogs, phoneStatus } from '../../../cli/phone-diary.js';
import { LogStore } from '../../../mss/logging/log-store.js';
import { NoticeLedger, type NoticeRow } from '../../../notices/notice-ledger.js';
import { ordersOf } from '../../../phone-diary/store.js';
import { PHONE_DIARY_PATH, type DiaryAnswer } from '../../../phone-diary/words.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext } from '../types.js';
import { shareWorld } from './share-needs-the-key.js';

const pwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
// Loaded by path, as the other scenes do: the root type check must not reach into the web app's pages.
const page = (file: string) => pwa(fileURLToPath(new URL(`../../../../apps/pwa/src/lib/${file}`, import.meta.url)));
const PRIVATE = 'grandmothers-recipe', SHA = 'abcdef0123456789';
const rest = (ms: number) => Bun.sleep(ms);
const until = async (yes: () => boolean, what: string) => { for (let n = 0; n < 300; n += 1) { if (yes()) return; await rest(20); } throw new Error(`not in time: ${what}`); };

/** The phone: one small store that outlives the app, and an app that can be started, put away and killed. */
function phoneOf(send: (body: string) => Promise<DiaryAnswer | 'refused' | null>) {
  const memory = new Map<string, string>(), names = ['window', 'document', 'navigator', 'BroadcastChannel', 'setInterval'] as const, marks = new Set(['data-phone-app', 'data-phone-draw']);
  const before = names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const), put = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  const localStorage = { getItem: (key: string) => memory.get(key) ?? null, setItem: (key: string, value: string) => { memory.set(key, value); }, removeItem: (key: string) => { memory.delete(key); }, key: (at: number) => [...memory.keys()][at] ?? null, get length() { return memory.size; } };
  const lines = new Set<{ onmessage?: (event: { data: unknown }) => void }>(), beats = new Set<ReturnType<typeof setInterval>>(), every = globalThis.setInterval, net = { onLine: true };
  let reloads = 0, unsaved = false;
  const { PhoneDiary, startPhoneDiary } = page('phone-diary.ts'), { debugLog, setPageTap } = page('debug.ts');
  const kill = () => { lines.clear(); for (const beat of beats) clearInterval(beat); beats.clear(); setPageTap(null); };
  const start = (path = '/') => {
    const window = Object.assign(new EventTarget(), { localStorage, location: { reload: () => { reloads += 1; } }, webkit: { messageHandlers: { elanousPhone: { postMessage() {} } } } });
    const document = Object.assign(new EventTarget(), { visibilityState: 'visible', documentElement: { hasAttribute: (name: string) => marks.has(name) } });
    window.addEventListener('elanous:unsaved-check', (event) => { if (unsaved) event.preventDefault(); });
    put('window', window); put('document', document); put('navigator', net);
    put('BroadcastChannel', class { onmessage?: (event: { data: unknown }) => void; constructor() { lines.add(this); } postMessage(data: unknown) { for (const line of lines) if (line !== this) line.onmessage?.({ data }); } close() { lines.delete(this); } });
    put('setInterval', (...all: Parameters<typeof setInterval>) => { const beat = every(...all); beats.add(beat); return beat; });
    const diary = new PhoneDiary(localStorage, send), run = startPhoneDiary(diary, setPageTap);
    run.screen(path);
    return { diary, window, document, screen: run.screen, hide() { document.visibilityState = 'hidden'; document.dispatchEvent(new Event('visibilitychange')); }, show() { document.visibilityState = 'visible'; document.dispatchEvent(new Event('visibilitychange')); } };
  };
  const end = () => { kill(); for (const [name, was] of before) if (was) Object.defineProperty(globalThis, name, was); else Reflect.deleteProperty(globalThis, name); };
  return { start, kill, end, debugLog, net, memory, reloads: () => reloads, type: (on: boolean) => { unsaved = on; } };
}

async function computer(ctx: SimWorldScenarioContext) {
  const root = ctx.universeRoot, w = await shareWorld(root), claimed = claimPhoneInvite(makePhoneInvite().code, 'Test phone')!;
  const logs = join(root, 'service-logs.db'), notices = join(root, 'notices.db'), deps = { logs, notices };
  const post = (key: string, body: string) => fetch(w.shared + PHONE_DIARY_PATH, { method: 'POST', headers: { authorization: `Bearer ${key}` }, body });
  let network = true, posts = 0;
  const road = async (body: string): Promise<DiaryAnswer | 'refused' | null> => { if (!network) return null; posts += 1; const r = await post(claimed.key, body); return r.ok ? await r.json() as DiaryAnswer : 'refused'; };
  /** Every file this computer wrote, looked through for a word that must be nowhere. */
  const holds = (word: string, dir = root): boolean => readdirSync(dir).some((name) => { const at = join(dir, name), what = statSync(at); return what.isDirectory() ? holds(word, at) : what.isFile() && readFileSync(at).includes(word); });
  return { ...w, id: claimed.phone.id, key: claimed.key, ownerKey: w.key, deps, logs, notices, post, road, holds, posts: () => posts, setNetwork: (on: boolean) => { network = on; },
    said: (what?: string) => phoneLogs({ since: '1h', ...(what ? { what } : {}) }, deps).text, status: () => phoneStatus({}, deps).text };
}
const scene = (id: string, title: string, run: (c: Awaited<ReturnType<typeof computer>>, phone: ReturnType<typeof phoneOf>) => Promise<void>): SimWorldScenario => ({ id, title, async run(ctx) {
  const c = await computer(ctx), phone = phoneOf(c.road);
  try { await run(c, phone); return { ok: true }; } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error), id); } finally { phone.end(); c.stop(); }
} });

export const simWorldScenarios: readonly SimWorldScenario[] = [
  scene('PHONE-DIARY-LIFT', 'A connection lost in the lift stands at its own minute with its reason, although it was told later; before the person switches it on nothing is told', async (c, phone) => {
    const app = phone.start('/term/');
    await rest(500);
    assert.equal(c.posts(), 1, 'one question after the start, and then silence');
    assert.match(c.said(), /보낸 기록은 없어요/); assert.ok(app.diary.rows().length >= 2, 'the phone has its own diary all the same');
    app.diary.choose(true); await until(() => c.said().includes('터미널'), 'told after the switch');

    phone.debugLog('webterm.acp.state', { state: 'OPEN' });
    c.setNetwork(false); phone.net.onLine = false; app.window.dispatchEvent(new Event('offline'));
    phone.debugLog('webterm.acp.state', { state: 'CLOSED', reason: `socket closed: 1006: ${PRIVATE}` });
    phone.debugLog('webterm.acp.state', { state: 'FAILED', reason: 'socket error before open — daemon unreachable or refused (x)' });
    await app.diary.flush(); assert.ok(!c.said().includes('연결 끊김'), 'nothing can be told in the lift');
    c.setNetwork(true); phone.net.onLine = true; app.window.dispatchEvent(new Event('online')); phone.debugLog('webterm.acp.state', { state: 'OPEN' });
    await until(() => c.said('연결').includes('다시 연결됨'), 'told afterwards');
    const told = c.said('연결').split('\n').filter((line) => line.includes('연결'));
    assert.equal(told.length, 2); assert.match(told[0]!, /연결 끊김 · 까닭 통신이 없음$/); assert.match(told[1]!, /다시 연결됨 .*시도 2/);

    // The same rows again, and rows with words in them: nothing twice, and no word in any file here.
    const rows = app.diary.rows(), count = c.said().split('\n').length;
    await c.post(c.key, JSON.stringify({ now: Date.now(), rows })); assert.equal(c.said().split('\n').length, count, 'the same rows are there once');
    const bad = { book: 'aaaaaaaaaaaa', n: 1, at: Date.now() };
    await c.post(c.key, JSON.stringify({ now: Date.now(), rows: [{ ...bad, what: 'screen', to: 'chat', text: PRIVATE }, { ...bad, n: 2, what: PRIVATE }, { ...bad, n: 3, what: 'screen', to: PRIVATE }, { ...bad, n: 4, what: 'error', of: 'page', kind: PRIVATE, where: PRIVATE }] }));
    assert.ok(!c.holds(PRIVATE), 'a word of a person is in no file'); assert.ok(![...phone.memory.values()].join().includes(PRIVATE), 'nor on the phone');
    // Only a phone has a diary, and only its own.
    assert.equal((await c.post(c.ownerKey, '{"rows":[]}')).status, 403); assert.equal((await c.post('elp_wrong', '{"rows":[]}')).status, 401);
    app.diary.clear(); assert.equal(app.diary.rows().length, 0);
  }),
  scene('PHONE-DIARY-CUT-WHILE-DRAWING', 'An app that ends while a drawing is made says so at its next start, and drawing can be switched off from the computer until the repair is there', async (c, phone) => {
    const first = phone.start(); first.diary.choose(true); await rest(500);
    first.diary.begin('draw'); first.diary.fault('page', Object.assign(new TypeError(PRIVATE), { stack: `TypeError: ${PRIVATE}\n at x (https://pc.invalid/app/_next/static/chunks/1234-${SHA}.js:7:4242)` }));
    phone.kill();
    const again = phone.start(); await until(() => c.said('오류').includes('갑자기 꺼짐'), 'told at the next start');
    assert.match(c.said('오류'), /갑자기 꺼짐 · 하던 일 그리기 · 쓰던 중에 꺼짐/); assert.match(c.said('오류'), new RegExp(`오류 · 화면 쪽 · TypeError · 자리 1234-${SHA}\\.js:7:4242`));
    assert.match(c.status(), /최근 문제\n.*갑자기 꺼짐/); assert.ok(!c.holds(PRIVATE), 'the text of the fault is in no file');

    // Put away in peace and ended there by iOS: no fault.
    again.hide(); await rest(50); phone.kill(); const third = phone.start(); await rest(500); await third.diary.flush();
    assert.equal(c.said('오류').split('갑자기 꺼짐').length, 2, 'still one');

    // From the computer: only what is on the list, each once, and written down on both sides.
    for (const [act, of] of [['screenshot'], ['microphone'], ['press', 'send'], ['off', 'finger'], ['off'], ['reload', 'draw']] as const) assert.equal(phoneDo(act, of, {}, c.deps).code, 1, `${act} is no order`);
    assert.equal(phoneDo('off', 'draw', {}, c.deps).code, 0); await third.diary.flush(); assert.deepEqual(third.diary.offs(), ['draw']);
    assert.equal(ordersOf(c.id)[0]!.end, 'done'); assert.match(c.status(), /기능 끄기 · 그리기: 했음/); assert.match(c.said('시킨일'), /컴퓨터가 시킨 일 .*기능 끄기 · 됨/);
    assert.ok(third.diary.rows().some((row: { what: string }) => row.what === 'order'), 'the person sees it in the app');
    // A page with words not sent yet is not opened again under the person's hands.
    phone.type(true); phoneDo('reload', undefined, {}, c.deps); await third.diary.flush(); assert.equal(phone.reloads(), 0); assert.match(c.status(), /화면 다시 열기: 쓰던 글이 있어 하지 않음/);
    // Typed while the order is on its way: nothing was there when the phone asked, and the answer is still «typing».
    phone.type(false); phoneDo('reload', undefined, {}, c.deps); const onItsWay = third.diary.flush(); phone.type(true); await onItsWay; await rest(2_200);
    assert.equal(phone.reloads(), 0, 'typed in between: the page stays'); assert.equal(ordersOf(c.id).at(-1)?.end, 'typing');
    // Loaded again in the very step that asked; what is typed after it finds no reload still to come.
    phone.type(false); phoneDo('reload', undefined, {}, c.deps); await third.diary.flush(); assert.equal(phone.reloads(), 1, 'without a wait in which something could be typed');
    phone.type(true); await third.diary.flush(); await rest(2_200); assert.equal(phone.reloads(), 1, 'once'); assert.equal(ordersOf(c.id).at(-1)?.end, 'done'); phone.type(false);
    phoneDo('state', undefined, {}, c.deps); await third.diary.flush(); assert.match(c.status(), /꺼 둔 기능 그리기/);
    // The person's «off» ends it all: nothing is told and nothing is asked.
    third.diary.choose(false); const posts = c.posts(); phoneDo('state', undefined, {}, c.deps); await third.diary.flush(); assert.equal(c.posts(), posts);
  }),
  scene('PHONE-DIARY-NOTICE-NEVER-SHOWED', 'A notice this computer sent and the phone never wrote down stands out; a phone that cannot tell is not accused; the chat of the same minute shows no word', async (c, phone) => {
    const now = Date.now(), ledger = new NoticeLedger(c.notices), minutes = (n: number) => now - n * 60_000;
    const rang = (key: string, kind: string, at: number): NoticeRow => ({ key, kind, place: 'chat', url: `/app/?chat=${PRIVATE}`, name: PRIVATE, n: 1, deadline: null, at, over_at: null, over_why: null, cleared: 0, step: 'done', due: null, device: null, rang_at: at, phoned: 1, opened_at: null, called_at: null, apple_at: null, apple_why: null, answered_device: null, late_at: null, late_device: null });
    ledger.put(rang('one', 'approval', minutes(20))); ledger.put(rang('two', 'answer_done', minutes(10))); ledger.close();
    const store = new LogStore(c.logs);
    store.insertBatch([{ surface: 'nexus', rec: { ts: new Date(minutes(11)).toISOString(), category: 'acp.session', event: 'prompt-start', data: { preview: PRIVATE } } as never }, { surface: 'nexus', rec: { ts: new Date(minutes(10)).toISOString(), category: 'acp.session', event: 'prompt-end', data: { sessionId: PRIVATE } } as never }]);
    store.close();
    assert.equal(c.said('알림').split('도착했는지는 아직 모름').length, 3, 'a phone that never writes «it came» is not accused');
    const app = phone.start(); app.diary.choose(true); await rest(500);
    await c.post(c.key, JSON.stringify({ now, rows: [{ book: 'bbbbbbbbbbbb', n: 1, at: minutes(20) + 2_000, what: 'notice.got', kind: 'question' }] }));
    const all = c.said(), lines = all.split('\n');
    assert.match(lines.find((line) => line.includes('보냄 · 물음'))!, /휴대폰에 도착함/); assert.match(c.said('오류'), /소식 · 휴대폰에는 온 기록이 없음/);
    assert.ok(lines.findIndex((line) => line.includes('답이 끝남')) > lines.findIndex((line) => line.includes('물음이 옴')), 'the chat stands in the same line of time');
    assert.ok(!all.includes(PRIVATE) && !c.status().includes(PRIVATE), 'no word of the chat and no name of the notice');
    assert.equal(listPhones().length, 1); assert.match(c.status(), /지금 앞에 떠 있음/);
  }),
];
