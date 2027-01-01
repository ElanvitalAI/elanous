// A-HELD-MESSAGE-TWO-HOLES — «Send» on a message that Stop kept back. (1) While another window is still answered the message has not gone
// out: the tab keeps its copy. (2) On the road of a page without a line (`/v1/prompt/stream`) a message that arrived, but whose
// connection was lost before the answer, is not run twice. (3) A page whose service began anew does not send it again by itself. Real: the chat page, both roads, the chat service. Synthetic: the browser
// around the page (jsdom) and the model.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createSession, sessionRoot } from '../../../session/index.js';
import type { SimWorldScenario } from '../types.js';
import { same, until, withStoppedChat, words } from './STOP-KEEPS-THE-WAITING-MESSAGES.js';

/** The service cannot write its list for this conversation: the page holds the messages itself. */
const noList = (chat: string) => mkdirSync(join(sessionRoot(), `${Buffer.from(chat).toString('base64url')}.held-messages.json`, 'full'), { recursive: true });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'A-HELD-MESSAGE-WAITS-WITH-ITS-COPY',
  title: 'A held message that is sent while another window is answered stays with the page until it goes out',
  run: (ctx) => withStoppedChat(ctx, async ({ page, other, starts, still, restart, kept }) => {
    const chat = createSession().id;
    noList(chat);
    const talker = await other(chat);
    void talker.say('first'); await starts('first');
    let a = await page(chat);
    a.say('mine'); await until('it can be stopped', () => a.stoppable()); await still('it waits at the service', () => undefined);
    await still('Stop', () => a.press('chat-stop'));
    same(a.held(), ['mine'], 'the page holds it');
    void talker.say('long').catch(() => undefined); await starts('long');
    await still('Send behind the other window', () => a.press('Send 1'));
    assert(kept().includes('"mine"'), 'while it only waits, the tab keeps the message');
    await still('the service ends and the page is read again', async () => { await restart(); a = await page(chat); });
    same(a.held(), ['mine'], 'it is in the list again');
    a.press('Send 1'); await starts('mine');
    await until('it went out', () => !kept().includes('"mine"') || a.stoppable());
    same(words().filter((text) => text === 'mine'), ['mine'], 'it went once');
  }),
}, {
  id: 'A-HELD-MESSAGE-RUNS-ONCE-WITHOUT-A-LINE',
  title: 'A held message that arrived over the stream road is not run twice when its connection was lost',
  run: (ctx) => withStoppedChat(ctx, async ({ page, starts, ends, still, daemon, kept }) => {
    const chat = createSession().id, a = await page(chat);
    a.say('first'); await starts('first');
    a.say('one'); a.say('two'); await until('two wait', () => a.next().length === 2);
    await still('Stop', () => a.press('chat-stop'));
    same(a.held(), ['one', 'two'], 'the page holds them');
    // On this road the service writes the stopped answer to its end; until then it takes no other message.
    await still('the end of the stopped answer', () => ends('first'));

    // Its answer ends where this page cannot hear it.
    daemon().deaf(true);
    a.press('Send 1'); await starts('one');
    await until('it stands again: nobody knows whether it arrived', () => a.held().length === 2);
    assert(kept().includes('"one"'));
    daemon().deaf(false);
    await still('the end of an answer nobody hears', () => ends('one'));
    await still('Send once more', () => a.press('Send 1'));
    await until('its answer is here', () => !a.stoppable());
    same([words().filter((text) => text === 'one'), a.held()], [['one'], ['two']], 'it ran once, and only the other one is left');
    same(a.talk().at(-1)?.text, 'ok', 'the answer of the first try');

    // The same while the first try is still answered.
    daemon().deaf(true);
    a.press('Send 1'); await starts('two');
    await until('it stands again', () => a.held().length === 1);
    daemon().deaf(false);
    await still('Send during the answer', () => a.press('Send 1'));
    await ends('two'); await until('the list is empty', () => !a.stoppable() && a.held().length === 0);
    same(words(), ['first', 'one', 'two'], 'each ran once');
  }, true),
}, {
  id: 'A-HELD-MESSAGE-WAITS-FOR-THE-PERSON-AFTER-A-RESTART',
  title: 'A held message whose service began anew before the answer is not sent again by itself',
  run: (ctx) => withStoppedChat(ctx, async ({ page, starts, still, renew }) => {
    const chat = createSession().id, a = await page(chat);
    a.say('first'); await starts('first');
    a.say('one'); await until('it waits', () => a.next().length === 1);
    await still('Stop', () => a.press('chat-stop'));
    a.press('Send 1'); await starts('one');
    await still('the service begins anew', async () => { await renew(); await until('the page has asked again', () => a.held().length === 1 || words().length > 2); });
    same(a.held(), ['one'], 'the person decides');
  }),
}];
