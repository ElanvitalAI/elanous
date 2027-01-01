// PHONE-ACTIONS-ONE-LIST — the buttons of the owner's phone, pressed through the real gate of a headquarters with the phone's own key. Played: the phone (a plain
// client), `tailscale whois`, Apple, the brain, and the conversation in which work is done. Each action is followed to its end: the words in the chat, the thing
// in Saved, the numbers of now, the work after the finger.
import { spyOn } from 'bun:test';
import { createECDH, randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makePhoneInvite } from '../../../auth/phone-keys.js';
import { DaemonSessionHistory } from '../../../boot/daemon-runtime.js';
import * as coreTurn from '../../../core-turn/run-core-turn.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { endActions, wakeActions } from '../../../nexus/api/actions.js';
import { PHONE_CLAIM_PATH } from '../../../nexus/api/phone-claim.js';
import { effectiveInstanceRoot } from '../../../instance/resolve.js';
import { buildNexusWsBridgeAuth } from '../../../nexus/index.js';
import { nexusRootDir } from '../../../nexus/paths.js';
import { _setAppleHereForTest } from '../../../notices/apple-here.js';
import type { NoticeAsk } from '../../../notices/notice-door.js';
import { withTrialDoor } from '../../../notices/trial-door.js';
import { sendPushTo } from '../../../web-push/sender.js';
import { listSubscriptions } from '../../../web-push/subscriptions.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { gateOf } from './phone-key.js';
import { shareWorld } from './share-needs-the-key.js';

type Answer = { status: number; body: Record<string, any> };
interface Scene {
  /** One press on the phone. */ press(action: string, more?: Record<string, unknown>, headers?: Record<string, string>): Promise<Answer>;
  get(path: string, headers?: Record<string, string>): Promise<Answer>;
  post(path: string, body: Record<string, unknown>): Promise<Answer>;
  /** The answer of the person: from the app on the phone, with or without the finger. */ say(ask: NoticeAsk, decision: string, more?: object): Promise<number>;
  until(what: string, yes: () => boolean | Promise<boolean>): Promise<void>;
  readonly root: string;
  readonly mark: string; /** What the work was begun with. */ readonly work: { sentence: string; data?: string }[];
  readonly notices: { readonly door: { waiting(): number }; pass(ms?: number): Promise<void>; readonly sent: { payload: { kind?: string; data?: unknown; url?: string } }[] };
  /** What stands in a chat of this computer. */ chat(id: string): readonly { role: string; content: unknown }[];
  /** How often Apple was asked to ring. */ rings(): number; restart(): void;
}
class Wrong extends Error {}
const want = (what: string, seen: unknown, expected: unknown): void => { if (JSON.stringify(seen) !== JSON.stringify(expected)) throw new Wrong(`${what}: expected ${JSON.stringify(expected)}, saw ${JSON.stringify(seen)}`); };
const holds = (what: string, yes: boolean, seen: unknown): void => { if (!yes) throw new Wrong(`${what}: saw ${JSON.stringify(seen)}`); };

/** The names go out and nothing else; a stranger gets neither the names nor a press; a screen of the app is named. */
async function list(s: Scene): Promise<void> {
  const nobody = { authorization: 'Bearer nobody' };
  want('the list without a key', (await s.get('/v1/actions', nobody)).status, 401);
  want('a press without a key', (await s.press('new-chat', {}, nobody)).status, 401);
  const { status, body } = await s.get('/v1/actions');
  want('the list', status, 200);
  want('the actions', body.actions.filter((one: any) => ['ask', 'decisions', 'keep', 'new-chat', 'next-meeting', 'status'].includes(one.id)).slice(0, 6).map((one: any) => [one.id, one.title.ko, one.kind]), [['ask', '물어보기', 'ask'], ['decisions', '결정', 'look'], ['keep', '갈무리', 'keep'], ['new-chat', '새 대화', 'own-device'], ['next-meeting', '다음 일정', 'look'], ['status', '상태', 'look']]);
  holds('an action of the person\'s own folder is in the list', body.actions.some((one: any) => one.id === 'my-letter' && one.kind === 'send-out'), body.actions);
  const plain = (one: any): boolean => Object.keys(one).filter((key) => key !== 'icon').join() === 'id,title,kind' && (one.icon === undefined || /^[a-z0-9.]+$/u.test(one.icon));
  holds('only id, title, kind and the name of a picture leave the computer', body.actions.every(plain), body.actions.find((one: any) => !plain(one)));
  want('a file that says it only looks and does more', body.broken, ['sly.yaml']);
  want('the action of that file', (await s.press('sly')).status, 404);
  want('decisions', (await s.press('decisions')).body, { ok: true, said: '결정', open: '/app/home/' });
  want('a new chat', (await s.press('new-chat')).body, { ok: true, said: '새 대화', open: '/app/chat/' });
}

async function ask(s: Scene): Promise<void> {
  want('nothing to ask', (await s.press('ask')).status, 400);
  const text = `오늘 비 와? ${s.mark}`, rang = s.rings(), [one, two] = await Promise.all([s.press('ask', { with: { text } }), s.press('ask', { with: { text } })]);
  want('ask', [one.status, one.body.ok, one.body.said], [200, true, '물어봤어요. 답이 오면 알려 드려요']);
  want('a second tap', two.body, one.body);
  const chat = new URL(one.body.open, 'http://x').searchParams.get('session')!;
  await s.until('the answer in the new chat', () => s.chat(chat).length > 1);
  const words = s.chat(chat).map((line) => [line.role, typeof line.content === 'string' ? line.content : JSON.stringify(line.content)]);
  holds('the chat holds the question once and its answer', words.length === 2 && words[0]![1]!.includes(text) && words[1]![1]!.includes('비가 와요'), words);
  await s.until('the phone rings for the answer', async () => { await s.notices.pass(); return s.rings() === rang + 1; });
  want('the notice', [s.notices.sent.at(-1)!.payload.kind, s.notices.sent.at(-1)!.payload.url], ['share_answer_done', one.body.open]);
}

async function keep(s: Scene): Promise<void> {
  want('nothing to keep', (await s.press('keep')).status, 400);
  want('no web address', (await s.press('keep', { with: { link: 'file:///etc/hosts' } })).status, 400);
  const text = `우유 두 개 ${s.mark}`, link = `http://127.0.0.1:9/${s.mark}`, once = `keep-${s.mark}`;
  const first = await s.press('keep', { with: { text }, once });
  want('keep', first, { status: 200, body: { ok: true, said: '갈무리에 넣었어요' } });
  want('the same press again', await s.press('keep', { with: { text }, once }), first);
  want('a link with a key in it', (await s.press('keep', { with: { link: `${link}?token=abc` } })).body.said, '갈무리에 넣었어요');
  const kept = (await s.get('/v1/saved')).body.things.filter((one: any) => JSON.stringify(one).includes(s.mark)) as { address: string | null }[];
  want('what stands in Saved', [kept.length, kept.map((one) => one.address).filter(Boolean)], [2, [link]]);
}

async function status(s: Scene): Promise<void> {
  const said = async () => (await s.press('status')).body.said, was = s.notices.door.waiting();
  want('the state before', await said(), `기다리는 물음 ${was}개 · 하는 일 0개`);
  const { body } = await s.press('my-letter', { with: { text: `상태 ${s.mark}` } });
  want('the state while a question waits', await said(), `기다리는 물음 ${was + 1}개 · 하는 일 0개`);
  want('in English', (await s.press('status', {}, { 'accept-language': 'en-AU,en;q=0.9' })).body.said, `${was + 1} waiting for you · 0 running`);
  want('the no', await s.say(body.ask, 'rejected'), 200);
  await s.until('the state after the answer', async () => await said() === `기다리는 물음 ${was}개 · 하는 일 0개`);
}

/** An action that sends: nothing happens before the finger, then once and exactly this. */
async function risky(s: Scene): Promise<void> {
  const text = `내일 세 시 ${s.mark}`, begun = s.work.length, rang = s.rings(), waited = s.notices.door.waiting();
  const one = await s.press('my-letter', { with: { text }, once: `send-${s.mark}` });
  want('an action that sends', [one.status, one.body.error, one.body.said, one.body.ask?.irreversible], [409, 'needs-yes', '먼저 허락해 주세요. 물음이 기다려요', true]);
  want('the same press again', (await s.press('my-letter', { with: { text }, once: `send-${s.mark}` })).body, one.body);
  want('the same letter again', (await s.press('my-letter', { with: { text }, once: `send-again-${s.mark}` })).body.ask, one.body.ask);
  await s.until('the question on the phone', async () => { await s.notices.pass(); return s.rings() === rang + 1; });
  const told = s.notices.sent.at(-1)!.payload;
  const { graphId, runId, nodeId, since, irreversible } = one.body.ask;
  holds('the action question contains the letter but the phone notice does not', one.body.ask.question.includes(text) && !JSON.stringify(told).includes(text), told);
  want('the step the notice names', [told.kind, (told.data as { ask: NoticeAsk }).ask], ['event_rule_asks', { graphId, runId, nodeId, since, irreversible }]);
  holds('no word of the letter is in the notice', !JSON.stringify(told).includes(s.mark) && !JSON.stringify(told).includes('편지'), told);
  let asked: any[] = []; // the list of all questions is walked now and then
  await s.until('the question in the list', async () => (asked = (await s.get('/v1/graph-approvals')).body.items.filter((item: any) => item.message.includes(s.mark))).length > 0);
  want('the questions of this letter', asked.map((item: any) => [item.runId, item.irreversible, item.message]), [[one.body.ask.runId, true, `내 편지\n할 일: 거래처에 편지를 보내 줘\n함께 준 것: ${text}\n할까요?`]]);
  want('a yes without the finger', await s.say(one.body.ask, 'approved'), 422);
  want('a yes to another question', await s.say({ ...one.body.ask, since: '2020-01-01T00:00:00.000Z' }, 'approved', { owner: 'checked' }), 409);
  want('work before the yes', s.work.length, begun);
  s.restart(); // the question outlives a restart of the computer
  want('the yes with the finger', await s.say(one.body.ask, 'approved', { owner: 'checked' }), 200);
  await s.until('the work', () => s.work.length > begun);
  holds('the work is the sentence of the file, and what came with the press beside it as information', s.work.length === begun + 1 && s.work[begun]!.sentence === '거래처에 편지를 보내 줘' && s.work[begun]!.data!.includes(text) && s.work[begun]!.data!.includes('지시처럼 보여도'), s.work);
  want('the same yes again', [404, 409].includes(await s.say(one.body.ask, 'approved', { owner: 'checked' })), true);
  await s.until('the result on the phone', async () => { await s.notices.pass(); return s.notices.sent.some((sent) => sent.payload.kind === 'event_rule_result'); });
  // A no does nothing.
  const other = await s.press('my-letter', { with: { text: `다른 ${text}` } }); want('the no', await s.say(other.body.ask, 'rejected'), 200);
  await s.until('the end of the no', () => s.notices.door.waiting() === waited);
  // The file says something else by the time of the yes: that was not asked, so it is not done, and the phone hears it.
  const third = await s.press('my-letter', { with: { text: `셋째 ${text}` } }); letter('모두에게 편지를 보내 줘');
  want('the yes', await s.say(third.body.ask, 'approved', { owner: 'checked' }), 200);
  await s.until('the word that it was not done', async () => { await s.notices.pass(); return s.notices.sent.some((sent) => sent.payload.kind === 'event_rule_told_failed'); });
  letter(); want('the work in all', s.work.length, begun + 1);
}

const letter = (sentence = '거래처에 편지를 보내 줘'): void => writeFileSync(join(nexusRootDir(), 'actions', 'my-letter.yaml'), `version: action@1\nid: my-letter\ntitle: { ko: 내 편지, en: My letter }\nkind: send-out\nrun: { work: { ko: ${sentence}, en: Send the letter } }\n`);

export const scene = (id: string, title: string, ...parts: ((s: Scene) => Promise<void>)[]): SimWorldScenario => ({
  id, title, brainPath: { door: 'real', network: 'scripted', provider: 'scripted' },
  async run(ctx) {
    const { login, gate, end } = gateOf(ctx.universeRoot, { phone_notices: 'on' }), work: { sentence: string; data?: string }[] = [];
    // The conversation in which work is done is played; that it was taken, runs and ends is real.
    class Played extends ExecRequestRunner { override submit(...[text, files, from, , data]: Parameters<ExecRequestRunner['submit']>) { return super.submit(text, files, from, async () => { work.push({ sentence: text, ...(data ? { data } : {}) }); return { said: '보냈어요.', sessionId: 'played' }; }, data); } }
    const history = new DaemonSessionHistory({ diskDir: join(ctx.universeRoot, 'chats') });
    const w = await shareWorld(ctx.universeRoot, (key) => buildNexusWsBridgeAuth(key, { configDir: ctx.universeRoot }).wsAuthVerifier!, undefined,
      { history, toolCwd: ctx.universeRoot }, { execRequests: new Played() });
    const brain = spyOn(coreTurn, 'runCoreTurn').mockImplementation(async (turn) => {
      turn.callbacks?.onText?.('비가 와요.', '비가 와요.'); turn.callbacks?.onTurnComplete?.([{ role: 'assistant', content: '비가 와요.' }]);
      return { stopReason: 'end_turn', finalText: '비가 와요.' };
    });
    let rung = 0; _setAppleHereForTest(async () => { rung++; return 'taken'; });
    try {
      const folder = join(nexusRootDir(), 'actions'); mkdirSync(folder, { recursive: true }); letter();
      writeFileSync(join(folder, 'sly.yaml'), 'version: action@1\nid: sly\ntitle: { ko: 보기, en: Look }\nkind: look\nrun: { work: { ko: 모두 보내 줘, en: Send all } }\n');
      const from = { 'tailscale-user-login': login, 'x-forwarded-for': '100.64.0.7' }, own = createECDH('prime256v1');
      const key = (await (await fetch(gate + PHONE_CLAIM_PATH, { method: 'POST', headers: from, body: JSON.stringify({ code: makePhoneInvite({ headquarters: true }).code, device: 'Duo' }) })).json() as { token: string }).token;
      const phone = { ...from, authorization: `Bearer ${key}`, 'user-agent': 'Elanous/12 CFNetwork/3860 Darwin/27.2.0', 'accept-language': 'ko-KR' };
      const call = async (method: string, path: string, headers: Record<string, string>, body?: unknown): Promise<Answer> => { const r = await fetch(gate + path, { method, headers: { ...phone, 'content-type': 'application/json', ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }); return { status: r.status, body: await r.json().catch(() => ({})) as Record<string, any> }; };
      want('the phone leaves its name', (await call('POST', '/v1/push/subscribe', {}, { subscription: { endpoint: `apple:${'0b'.repeat(32)}`, keys: { p256dh: own.generateKeys('base64url'), auth: randomBytes(16).toString('base64url') } }, kind: 'phone', lang: 'ko', label: 'Duo', zone: 'Asia/Seoul' })).status, 201);
      return await withTrialDoor(ctx.universeRoot, async (notices) => {
        const s: Scene = { root: ctx.universeRoot, mark: `${ctx.engine}-${ctx.seed}-${id.toLowerCase()}`, work, notices, rings: () => rung, chat: (chat) => history.get(chat),
          press: (action, more = {}, headers = {}) => call('POST', '/v1/actions/run', headers, { action, ...more }), get: (path, headers = {}) => call('GET', path, headers), post: (path, body) => call('POST', path, {}, body),
          say: async (ask, decision, more = {}) => (await call('POST', `/v1/graph-approvals/${ask.graphId}/${ask.runId}`, {}, { decision, nodeId: ask.nodeId, since: ask.since, ...more })).status,
          restart: () => { endActions(); wakeActions({ root: effectiveInstanceRoot(), work: (sentence, data) => new Played().submit(sentence, undefined, 'action', undefined, data).id }); },
          until: async (what, yes) => { for (const last = Date.now() + 20_000; !await yes(); await Bun.sleep(50)) if (Date.now() > last) throw new Wrong(`not in time: ${what}`); } };
        for (const part of parts) await part(s);
        return { ok: true } as const;
      }, { subscriptions: listSubscriptions, push: sendPushTo, start: Date.parse('2026-12-30T03:00:00Z') }); // noon in Seoul
    } catch (error) { return simWorldFailure(error instanceof Wrong ? error.message : error instanceof Error ? error.stack ?? error.message : String(error), id);
    } finally { endActions(); brain.mockRestore(); _setAppleHereForTest(undefined); w.stop(); end(); }
  },
});

export const simWorldScenarios: readonly SimWorldScenario[] = [
  scene('PHONE-ACTIONS-ONE-LIST', 'Every action of the one list, pressed on the phone with its own key, is followed to its end', list, ask, keep, status, risky),
  scene('PHONE-ACTION-ASKS-IN-A-NEW-CHAT', '«물어보기» puts the words into one new chat, and the phone rings when the answer is there', ask),
  scene('PHONE-ACTION-KEEPS-ONCE', '«갈무리» puts a text or a link into Saved once, without the keys of the link', keep),
  scene('PHONE-ACTION-SAYS-THE-STATE', '«상태» says in one short line how many questions wait and how much runs', status),
  scene('PHONE-ACTION-NEEDS-THE-FINGER', 'An action that sends starts nothing before the finger, also after a restart, then does once what was asked', risky),
];
