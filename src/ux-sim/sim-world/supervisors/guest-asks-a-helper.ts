import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { deviceLine, type LineNews } from '../../../device-door/device-line.js';
import { createDeviceList, doorKeys } from '../../../device-door/device-list.js';
import { createDeviceDoor } from '../../../device-door/door.js';
import { createElanousSources } from '../../../device-door/elanous-sources.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GUEST-ASKS-A-HELPER', title: 'A guest asks a helper at the place',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'helper'); mkdirSync(root, { recursive: true });
    const undo: (() => void)[] = [];
    try {
      // not-policy: 600 polls of 10 ms bound a local asynchronous journey.
      const wait = async <T>(f: () => T | undefined | false, what: string): Promise<T> => { for (let n = 0; n < 600; n++) { const v = f(); if (v) return v; await Bun.sleep(10); } throw new Error(`expected ${what}; observed timeout`); }; // wait-reason: real sockets and the door's look run asynchronously
      const runner = new ExecRequestRunner({ root, store: new ExecRequestStore(root), graphs: async () => [], callLLM: async () => { throw new Error('unexpected model'); } });
      // not-policy: poll the local door quickly in this simulation.
      const door = createDeviceDoor({ root, keys: await doorKeys(root), devices: createDeviceList(root), lookMs: 15, sources: createElanousSources({ runner, ledger: new DecisionLedger({ stateDir: root }), root, configDir: root }) });
      undo.push(() => door.close()); const address = `127.0.0.1:${door.listen('127.0.0.1', 0)}`;
      const joinDevice = async (name: string, kind: 'ipad' | 'watch' | 'appletv', decide: boolean) => {
        const news: LineNews[] = [], line = deviceLine({ address, kind, name, news: (m) => news.push(m) }); undo.push(line.stop);
        const code = await wait(() => news.find((m) => m.k === 'digits'), `${name} joining digits`);
        const accepted = door.accept(code.digits, { may: kind === 'appletv' ? ['see'] : decide ? ['see', 'say', 'decide'] : ['see', 'say'], titles: true, answers: true });
        assert.equal(accepted.ok, true, `expected ${name} pairing accepted; observed ${JSON.stringify(accepted)}`);
        await wait(() => news.find((m) => m.k === 'welcome'), `${name} welcome`);
        const list = () => news.filter((m): m is Extract<LineNews, { k: 'work' }> => m.k === 'work').at(-1)?.list ?? [];
        return { line, news, list };
      };
      const guest = await joinDevice('창가', 'ipad', false), host = await joinDevice('손목', 'watch', true), other = await joinDevice('입구', 'ipad', false), room = await joinDevice('거실', 'appletv', false);
      const heard = () => room.news.filter((m) => (m as { k: string }).k === 'helper').map((m) => (m as unknown as { text: string }).text);
      const said = guest.line.say('조금 덥네요'), taken = await wait(() => guest.news.find((m): m is Extract<LineNews, { k: 'ok' | 'no' }> => m.k === 'ok' && m.id === said), 'guest request accepted');
      const id = taken.i!;
      await wait(() => guest.list().find((w) => w.i === id && w.result?.text === '도우미에게 전했어요'), 'the originating screen says 도우미에게 전했어요');
      const q = await wait(() => host.list().find((w) => w.i === id && w.s === 'ask'), 'the host receives a question');
      assert.equal(q.ask, '창가 손님: 조금 덥다고 하세요. 가 볼까요?', `expected the place and fixed task, observed ${q.ask}`);
      assert.equal(host.list().filter((w) => w.i === id && w.s === 'ask').length, 1, `expected exactly one host question; observed ${host.list().filter((w) => w.i === id && w.s === 'ask').length}`);
      assert.equal(guest.list().some((w) => w.s === 'ask' && w.i === id), false, `expected no host question on guest screen; observed ${JSON.stringify(guest.list())}`);
      assert.equal(other.list().some((w) => w.i === id), false, `expected no reply on another guest screen; observed ${JSON.stringify(other.list())}`);
      const again = guest.line.say('조금 덥네요 바보'); const againOk = await wait(() => guest.news.find((m): m is Extract<LineNews, { k: 'ok' | 'no' }> => m.k === 'ok' && m.id === again), 'duplicate accepted');
      assert.equal(againOk.i, id, `expected same request after duplicate, observed ${againOk.i}`);
      assert.equal(host.list().filter((w) => w.i === id && w.s === 'ask').length, 1, `expected one question after duplicate; observed ${host.list().filter((w) => w.i === id && w.s === 'ask').length}`);
      assert.equal(JSON.stringify(host.list()).includes('바보'), false, `expected insult absent from host question; observed ${JSON.stringify(host.list())}`);
      const rude = guest.line.say('의자 하나 더요 바보'); const rudeOk = await wait(() => guest.news.find((m): m is Extract<LineNews, { k: 'ok' | 'no' }> => m.k === 'ok' && m.id === rude), 'a request with an insult accepted');
      const rudeQuestion = await wait(() => host.list().find((w) => w.i === rudeOk.i && w.s === 'ask'), 'fixed chair question');
      assert.equal(rudeQuestion.ask, '창가 손님: 의자가 필요하다고 하세요. 가 볼까요?', `expected only the fixed chair task, observed ${rudeQuestion.ask}`);
      assert.equal(JSON.stringify(rudeQuestion).includes('바보'), false, `expected the insult to be absent from the first question; observed ${JSON.stringify(rudeQuestion)}`);
      // The screen of the room hears that somebody was told and that he comes: no place, no wish, no words of a guest, and no work.
      await wait(() => heard()[0] === '도우미에게 전했어요', 'the room says that a helper was told');
      host.line.rule(q.i, q.stamp!, true);
      await wait(() => heard().at(-1) === '도우미가 가고 있어요', 'the room says that a helper comes');
      await wait(() => guest.list().find((w) => w.i === id && w.result?.text === '금방 갈게요'), 'yes says 금방 갈게요 on originating screen');
      const coat = guest.line.say('외투 좀 맡아 주세요'), coatOk = await wait(() => guest.news.find((m): m is Extract<LineNews, { k: 'ok' | 'no' }> => m.k === 'ok' && m.id === coat), 'coat accepted');
      const q2 = await wait(() => host.list().find((w) => w.i === coatOk.i && w.s === 'ask'), 'coat question'); host.line.rule(q2.i, q2.stamp!, false);
      await wait(() => guest.list().find((w) => w.i === coatOk.i && w.result?.text === '그건 아직 못 해 드려요. 짧은 글이나 그림, 방명록은 바로 해 드릴게요.'), 'no says today’s kind line on originating screen');
      // A drink: a person hears which one and how many, at once. The AI of this house throws when it is asked, and no graph is installed.
      const drink = guest.line.say('커피 한 잔 주세요'), drinkOk = await wait(() => guest.news.find((m): m is Extract<LineNews, { k: 'ok' | 'no' }> => m.k === 'ok' && m.id === drink), 'drink accepted');
      const told = await wait(() => guest.list().find((w) => w.i === drinkOk.i && w.result), 'the guest reads what happens');
      assert.equal(told.result!.text, '도우미에게 전했어요. We told a helper.', `expected that a person was told, not that coffee is being made; observed ${told.result!.text}`);
      const q3 = await wait(() => host.list().find((w) => w.i === drinkOk.i && w.s === 'ask'), 'drink question');
      assert.equal(q3.ask, '창가 손님: 커피 한 잔을 원하세요. 가져다 드릴까요?', `expected the drink and the place; observed ${q3.ask}`);
      assert.ok(!other.list().some((w) => w.i === drinkOk.i), 'expected no reply on another guest screen');
      host.line.rule(q3.i, q3.stamp!, true); await wait(() => guest.list().find((w) => w.i === drinkOk.i && w.result?.text === '도우미가 가져다 드려요. A helper is bringing it.'), 'yes says that a person brings it');
      const all = heard(), onGlass = JSON.stringify(room.news);
      assert.deepEqual([...new Set(all)].sort(), ['도우미가 가고 있어요', '도우미에게 전했어요'], `expected only the two general lines in the room; observed ${JSON.stringify(all)}`);
      for (const word of ['창가', '더워', '덥', '외투', '의자', '커피', '바보']) assert.ok(!onGlass.includes(word), `expected «${word}» to stay away from the room; observed ${onGlass}`);
      assert.deepEqual(room.list(), [], `expected no work in the room; observed ${JSON.stringify(room.list())}`);
      for (const d of [guest, other, host]) assert.ok(!d.news.some((m) => (m as { k: string }).k === 'helper'), 'expected the general line only on a screen that looks');
      assert.equal(runner.get(drinkOk.i!), null, 'expected no request to the AI');
      return { ok: true };
    } catch (e) { return simWorldFailure(e instanceof Error ? e.stack ?? e.message : String(e)); }
    finally { for (const f of undo.reverse()) f(); }
  },
}];
