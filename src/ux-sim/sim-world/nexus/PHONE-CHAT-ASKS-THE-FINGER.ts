// The real card logic of the chat page, its real client, the real listener with a phone's key and the real chat server. Made up: the app around the page (its bridge
// and the secure chip) and the tool, which writes one line.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { claimPhoneInvite, listPhones, makePhoneInvite } from '../../../auth/phone-keys.js';
import type { FingerAsk } from '../../../auth/finger-proof.js';
import { answeredElsewhere, useToolApproval } from '../../../../apps/pwa/src/components/tool-approval/use-tool-approval.js';
import { DaemonClient, type AcpConnection } from '../../../../apps/pwa/src/lib/daemon-client.js';
import { setDebugEnabled } from '../../../../apps/pwa/src/lib/debug.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { fingerPhone } from './finger-phone.js';
import { chatWorld } from './PHONE-CHAT-YES-IS-REFUSED-HERE.js';

const { createElement } = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url))('react');
const { act, create } = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url))('react-test-renderer');
type Card = ReturnType<typeof useToolApproval>;

/** The phone app around the page: what it was asked to sign, and its answers. */
export function phoneApp() {
  const kept = ['window', 'document', 'navigator', 'IS_REACT_ACT_ENVIRONMENT'].map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const), asked: FingerAsk[] = [], marks = new Set(['data-phone-app', 'data-phone-finger']);
  const put = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  const page = { webkit: { messageHandlers: { elanousPhone: { postMessage: (wish: { act: string; ask: FingerAsk }) => { if (wish.act === 'finger') asked.push(wish.ask); } } } } } as { elanousFinger?: (number: string, signature: string | null) => void };
  put('IS_REACT_ACT_ENVIRONMENT', true); put('window', page); put('document', { documentElement: { hasAttribute: (name: string) => marks.has(name) } });
  put('navigator', { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 27_2 like Mac OS X) Mobile/15E148', language: 'ko' });
  return { asked, marks, answers: (ask: FingerAsk, signature: string | null) => act(async () => { page.elanousFinger!(ask.number, signature); }),
    end: () => { for (const [name, was] of kept) if (was) Object.defineProperty(globalThis, name, was); else Reflect.deleteProperty(globalThis, name); } };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PHONE-CHAT-ASKS-THE-FINGER',
  title: 'In the chat of the phone app a yes to a deletion is one press and one finger; stopping keeps the question, and a phone that cannot sign is told the ways out',
  async run(ctx) {
    setDebugEnabled(false);
    const root = ctx.universeRoot, w = await chatWorld(root), app = phoneApp(), lines: AcpConnection[] = [], trees: { unmount(): void }[] = [];
    const until = async (yes: () => boolean, what: string) => { for (let n = 0; n < 400; n += 1) { if (yes()) return; await act(async () => { await Bun.sleep(10); }); } throw new Error(`not in time: ${what}`); };
    /** One phone with its chat open. */
    const open = async (given?: string) => {
      const key = claimPhoneInvite(makePhoneInvite({ dir: root }).code, 'iPhone', { dir: root, ...(given ? { finger: given } : {}) })!.key;
      const acp = new DaemonClient({ baseUrl: w.own, token: key, provider: '' } as never).connectAcp(); lines.push(acp);
      const sessionId = (await acp.ready)!; let card!: Card;
      const Page = () => { card = useToolApproval({ acp, sessionId }); return null; };
      await act(async () => { trees.push(create(createElement(Page))); });
      return { get card() { return card; }, press: (choice: 'allow_once' | 'allow_always' | 'reject_once') => act(async () => { card.choose(card.pendingRequest!, choice); }),
        ask: async (command: string) => { w.nextCommand(command); void acp.send('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'go' }], _meta: { elanous: { chatWidgets: true } } }).catch(() => undefined); await until(() => !!card.pendingRequest, `the question: ${command}`); } };
    };
    try {
      const finger = fingerPhone(), phone = await open(finger.given.key), sign = (ask: FingerAsk) => app.answers(ask, finger.yes(ask).signature);
      assert.equal(listPhones({ dir: root })[0]!.finger, true);
      // One press, one finger.
      await phone.ask('rm old-photos.txt'); assert.equal(answeredElsewhere(phone.card.pendingRequest!), false); assert.equal(app.asked.length, 0, 'no finger before the press');
      await phone.press('allow_once'); await until(() => app.asked.length === 1, 'the app is asked for the finger'); assert.ok(app.asked[0]!.text.includes('rm old-photos.txt')); assert.deepEqual(w.ran, []);
      await sign(app.asked[0]!); await until(() => w.ran.length === 1, 'the signed yes counts'); assert.equal(app.asked.length, 1);
      // The person stops: nothing runs, the question stays, and the next press asks again. «Always» needs more than one finger, so it does nothing.
      await phone.ask('rm old-films.txt'); await phone.press('allow_always'); assert.equal(app.asked.length, 1);
      await phone.press('allow_once'); await until(() => app.asked.length === 2, 'asked again'); await app.answers(app.asked[1]!, null);
      assert.ok(phone.card.pendingRequest); assert.equal(w.ran.length, 1);
      // A signature that does not count: the card says so, and nobody is asked for the finger without a press.
      await phone.press('allow_once'); await until(() => app.asked.length === 3, 'the third time'); await app.answers(app.asked[2]!, 'AAAA');
      await until(() => phone.card.pendingRequest?.fingerSaid === 'again', 'the card says that it did not count'); assert.equal(app.asked.length, 3); assert.equal(w.ran.length, 1);
      await phone.press('allow_once'); await until(() => app.asked.length === 4, 'the fourth time'); await sign(app.asked[3]!); await until(() => w.ran.length === 2, 'the second yes counts');
      // An app that cannot sign (older, installed again): no yes here, a no as always.
      app.marks.delete('data-phone-finger'); await phone.ask('rm old-songs.txt');
      assert.equal(answeredElsewhere(phone.card.pendingRequest!), true); await phone.press('allow_once'); assert.ok(phone.card.pendingRequest); await phone.press('reject_once'); await until(() => !phone.card.pendingRequest, 'the no'); assert.equal(w.ran.length, 2);
      // The app has a key and this computer does not know it: one press tells, and it is not asked for ever.
      app.marks.add('data-phone-finger'); const other = await open(); await other.ask('rm old-books.txt');
      await other.press('allow_once'); await until(() => other.card.pendingRequest?.fingerSaid === 'no-key', 'the card says the ways out'); assert.equal(answeredElsewhere(other.card.pendingRequest!), true); assert.equal(app.asked.length, 4);
      await other.press('reject_once'); await Bun.sleep(50); assert.deepEqual(w.ran, ['rm old-photos.txt', 'rm old-films.txt']);
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error), 'PHONE-CHAT-ASKS-THE-FINGER'); }
    finally { for (const tree of trees) await act(async () => { tree.unmount(); }); for (const line of lines) line.close(); app.end(); await w.stop(); }
  },
}];
