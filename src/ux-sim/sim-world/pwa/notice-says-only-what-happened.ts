// NOTICE-SAYS-ONLY-WHAT-HAPPENED — two phones subscribe and an open page speaks over the real API; answers with an account number end, two tools
// ask, a task and a decision come. What would leave for the push service is caught, handed to the real service worker file, and read as a locked
// screen shows it. The door, its ledger, the list and the decisions are real; only its clock is moved by hand.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as webPushModule from 'web-push';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { renderCard } from '../../../decisions/decision-cards.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { NexusEventBus } from '../../../nexus/api/event-bus.js';
import { startNexusHttpServer } from '../../../nexus/api/http-server.js';
import { createNexusState } from '../../../nexus/state/state.js';
import { TabRegistry } from '../../../nexus/state/tab-registry.js';
import { notifyExecRequestTransition } from '../../../web-push/notify-exec-request.js';
import { notifyAgentTurnEnd } from '../../../web-push/notify-turn-end.js';
import { decisionNotices } from '../../../notices/decision-notices.js';
import { approvalWaits } from '../../../notices/chat-notices.js';
import { noticePolicy } from '../../../notices/notice-policy.js';
import { withTrialDoor } from '../../../notices/trial-door.js';
import { sendPushTo } from '../../../web-push/sender.js';
import { _setPushSubsPathForTest, listSubscriptions } from '../../../web-push/subscriptions.js';
import type { SimWorldScenario } from '../types.js';

const ACCOUNT = '110-222-333333', NAME = '한빛도예 계좌 이체';
const PWA = join(import.meta.dir, '../../../../apps/pwa');
const webpush = ((webPushModule as unknown as { default?: typeof webPushModule }).default ?? webPushModule) as { sendNotification: unknown };

interface Shown { title: string; options: { body?: string; tag?: string; icon?: string; badge?: string; silent?: boolean; data?: { url?: string } } }

/** The service worker file the phone runs, with only the browser around it made up. */
async function onThePhone(payload: string): Promise<Shown> {
  const handlers = new Map<string, (event: unknown) => void>();
  let shown: Shown | undefined, work: Promise<unknown> = Promise.resolve();
  const self = { addEventListener: (name: string, run: (event: unknown) => void) => { handlers.set(name, run); }, location: { origin: 'https://phone.invalid' },
    registration: { scope: 'https://phone.invalid/app/', showNotification: async (title: string, options: Shown['options']) => { shown = { title, options }; } } };
  new Function('self', 'importScripts', readFileSync(join(PWA, 'public/sw.js'), 'utf8'))(self, () => undefined);
  handlers.get('push')!({ data: { json: () => JSON.parse(payload) as unknown, text: () => payload }, waitUntil: (run: Promise<unknown>) => { work = run; } });
  await work;
  if (!shown) throw new Error('the service worker showed nothing');
  return shown;
}

const pageExists = (url: string | undefined): boolean => {
  const path = new URL(url ?? '/', 'https://phone.invalid').pathname;
  return path.startsWith('/app/') && existsSync(join(PWA, 'src/app', path.slice('/app/'.length), 'page.tsx'));
};
const pictureExists = (path: string | undefined): boolean => !!path && existsSync(join(PWA, 'public', path.replace(/^\/app\//, '')));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'NOTICE-SAYS-ONLY-WHAT-HAPPENED',
  title: 'One event calls one device once; the locked phone says only what kind of thing happened; an answered question is gone everywhere',
  run: (ctx) => withTrialDoor(ctx.universeRoot, async (trial) => {
    setElanousConfigDir(ctx.universeRoot);
    _setPushSubsPathForTest(join(ctx.universeRoot, 'push-subs.json'));
    const real = webpush.sendNotification, { road, looking } = noticePolicy();
    const sent: { to: string; payload: string }[] = [];
    webpush.sendNotification = async (to: { endpoint: string }, payload: string) => { sent.push({ to: new URL(to.endpoint).pathname, payload }); return { statusCode: 201 }; };
    const state = createNexusState({ nexusVersion: 'sim', phase: 'sim' });
    const eventBus = new NexusEventBus();
    state.bus = eventBus;
    const server = startNexusHttpServer({ state, eventBus, registry: new TabRegistry(state), startPort: 47000 + Math.floor(ctx.random() * 900),
      portProbe: () => 'available', metaApi: { bearerToken: 'sim-owner', noAuth: false } });
    const call = (path: string, body?: unknown, token = 'sim-owner') => fetch(`${server.url}${path}`, { method: body ? 'POST' : 'GET',
      headers: { 'content-type': 'application/json', 'sec-fetch-site': 'cross-site', authorization: `Bearer ${token}` }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const problems: string[] = [];
    const must = (ok: boolean, problem: string) => { if (!ok) problems.push(problem); };
    const page = { page: 'p1', device: 'mac', kind: 'computer', front: true, idleMs: 0, places: ['chat:shop'], can: true, zone: 'Asia/Seoul' };
    const beat = async (change: object = {}) => (await call('/v1/notices/here', { ...page, ...change })).json() as Promise<{ waiting: number; show: { key: string; name: string }[]; over: string[] }>;
    const goAway = async () => { await beat({ front: false, idleMs: looking.hands_off_ms, places: [] }); };
    const answer = (sessionId = 'shop') => notifyAgentTurnEnd({ sessionId, finalText: `입금은 ${ACCOUNT} 로 받아요.`, stopReason: 'end_turn' });
    try {
      for (const lang of ['ko-KR', 'en-US']) {
        const made = await call('/v1/push/subscribe', { subscription: { endpoint: `https://push.invalid/${lang}`, keys: { p256dh: 'synthetic', auth: 'synthetic' } }, label: lang, lang });
        if (made.status !== 201) return { ok: false, diff: `subscribing answered ${made.status}` };
      }
      await answer(); await trial.pass();
      const away = sent.splice(0);
      const strange = [(await call('/v1/notices/here', page, 'somebody-else')).status, (await call('/v1/notices', undefined, 'somebody-else')).status];
      must(away.length === 2, 'an answer that ended while nobody was there did not call both phones once');
      must(strange.join() === '401,401', `a stranger could read or say where the person is (${strange.join()})`);

      await beat(); await answer(); await trial.pass(); const reading = await beat(); await trial.pass(looking.stays_ms);
      must(sent.length === 0 && reading.show.length === 0, 'the chat that is open in front of the person was announced');
      await answer(); await trial.pass(); await trial.pass(looking.stays_ms); await trial.pass(looking.hands_off_ms);
      const closed = sent.splice(0);
      must(closed.length === 2, 'an answer that ended as its window closed was never announced');

      await beat({ front: false }); await answer('other'); await trial.pass();
      const elsewhere = await beat({ front: false });
      must(elsewhere.show.length === 1 && elsewhere.show[0]!.key === 'chat:other' && sent.length === 0, 'the computer in use did not show it, or the phone rang as well');

      const said: boolean[] = [];
      const answered = approvalWaits({ sessionId: 'shop', toolCallId: 'edit', toolName: 'Edit', args: { file_path: '/shop/menu.md' }, answer: (yes) => { said.push(yes); } });
      approvalWaits({ sessionId: 'shop', toolCallId: 'send', toolName: 'Bash', answer: () => undefined });
      const list = await (await call('/v1/notices')).json() as { waiting: number; items: { key: string; waits: boolean; answers: boolean }[] };
      const press = await Promise.all(['approval:edit', 'approval:send'].map(async key => (await call('/v1/notices/answer', { key, yes: true })).status));
      answered();
      const after = await beat({ front: false });
      ctx.recorder.event('notice.list', { list, press, said, after });
      must(list.waiting === 2 && list.items.slice(0, 2).every(one => one.waits) && list.items.some(one => !one.waits), 'the list does not have what waits for the person first');
      must(press.join() === '200,409' && said.join() === 'true', `one press did not answer what can be taken back, and only that (${press.join()})`);
      must(after.waiting === 1 && after.over.includes('approval:edit'), 'the answered question was not taken back');

      await goAway(); await trial.pass(looking.hands_off_ms); sent.splice(0);
      const task = { id: 'er-1', text: NAME, pendingApprovals: 0 };
      for (const change of [{ to: 'done' }, { to: 'failed' }, { to: 'running', pendingApprovals: 1 }] as const) { await notifyExecRequestTransition({ ...task, from: 'running', ...change }); await trial.pass(); }
      const ledger = new DecisionLedger({ stateDir: ctx.universeRoot, pointToBus: () => undefined, resolveVersion: () => ({ released: '0', dev: '0', codename: null }) });
      const decision = ledger.raise({ title: NAME, category: 'money', scqa: { s: '거래처가 기다려요', c: `${ACCOUNT} 이체를 정해야 해요` },
        options: [{ key: 'a', label: `${ACCOUNT} 보내기`, consequence: '지금 나가요' }, { key: 'b', label: '미루기', consequence: '내일' }],
        recommendation: { option: 'a', why: '기한' }, raisedBy: { agent: 'sim' } });
      const cards = decisionNotices(ledger);
      await cards.send('notices', renderCard(decision)); await trial.pass(); await trial.pass(road.follow_ms);
      ledger.decide(decision.id, 'a', { kind: 'human' });
      await cards.edit({ chat: 'notices', message: decision.id }, renderCard(ledger.show(decision.id)));
      await Bun.sleep(20); // the word to the phones is not waited for by who answers

      const all = [...away, ...closed, ...sent.splice(0)];
      const screens = await Promise.all(all.map(async one => ({ to: one.to, ...await onThePhone(one.payload) })));
      ctx.recorder.event('notice.locked-screens', { screens });
      for (const secret of [ACCOUNT, NAME, '이체', '입금']) must(!all.some(one => one.payload.includes(secret)), `«${secret}» left for the push service`);
      must(screens.length === 14, `${screens.length} notices came instead of 14`);
      for (const one of screens) {
        const korean = /[가-힣]/.test(one.title + (one.options.body ?? ''));
        must(korean === (one.to === '/ko-KR'), `${one.to} got «${one.title}»`);
        must(pageExists(one.options.data?.url), `«${one.title}» opens ${one.options.data?.url}, which is no page`);
        must(pictureExists(one.options.icon) && pictureExists(one.options.badge), `«${one.title}» has no picture (${one.options.icon})`);
      }
      const over = screens.at(-1), asked = screens.at(-3);
      must(over?.options.silent === true && over.options.tag === asked?.options.tag, 'the answered decision does not take the place of its question without a sound');
      return problems.length ? { ok: false, diff: [...new Set(problems)].join(' · ') } : { ok: true };
    } finally {
      server.stop();
      webpush.sendNotification = real;
      _setPushSubsPathForTest(null);
      resetElanousConfigDir();
    }
  }, { subscriptions: listSubscriptions, push: sendPushTo }),
}];
