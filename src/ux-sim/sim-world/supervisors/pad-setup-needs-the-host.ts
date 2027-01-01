// PAD-SETUP-NEEDS-THE-HOST — A guest cannot open the set-up of the tablet.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { HostSetupGate } from '../../../device-door/host-opens.js';
import { deviceLine, type LineNews } from '../../../device-door/device-line.js';
import { createDeviceList, doorKeys } from '../../../device-door/device-list.js';
import { createDeviceDoor } from '../../../device-door/door.js';
import type { WorkItem } from '../../../device-door/wire.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PAD-SETUP-NEEDS-THE-HOST', title: 'A guest cannot open the set-up of the tablet',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'pad-setup-needs-host'), devices = createDeviceList(root);
    // Made up: only the clock and an empty house. The door, its list of rules, the sealed lines and the rights are the shipped ones.
    let ahead = 0;
    const door = createDeviceDoor({ keys: await doorKeys(root), devices, lookMs: 25, root, now: () => Date.now() + ahead, sources: { work: async () => [], asks: async () => [], start: async () => { throw new Error('the set-up is no work'); }, answer: async () => 'gone' } }); // not-policy: a quick look for a scene
    const undo: (() => void)[] = [() => door.close()];
    try {
      const tabletNews: LineNews[] = [], hostNews: LineNews[] = [], port = door.listen('127.0.0.1', 0);
      const address = `127.0.0.1:${port}`;
      const tablet = deviceLine({ address, kind: 'ipad', name: '입구 태블릿', news: m => tabletNews.push(m) }); undo.push(tablet.stop);
      const host = deviceLine({ address, kind: 'ipad', name: '결정 기기', news: m => hostNews.push(m) }); undo.push(host.stop);
      const wait = async <T>(get: () => T | undefined, what: string): Promise<T> => {
        for (let n = 0; n < 300; n++) { const value = get(); if (value) return value; await Bun.sleep(10); } // wait-reason: asynchronous device-door delivery
        throw new Error(`expected ${what}`);
      };
      const tabletDigits = await wait(() => tabletNews.find(m => m.k === 'digits'), 'tablet pairing digits');
      const hostDigits = await wait(() => hostNews.find(m => m.k === 'digits'), 'host pairing digits');
      const tabletAccepted = door.accept(tabletDigits.digits, { may: ['see', 'say'], shared: true, titles: true, answers: true }), hostAccepted = door.accept(hostDigits.digits, { may: ['see', 'decide'], shared: false, titles: true, answers: true });
      assert.equal(tabletAccepted.ok, true, `expected tablet accepted, observed ${JSON.stringify(tabletAccepted)}`);
      assert.equal(hostAccepted.ok, true, `expected host accepted, observed ${JSON.stringify(hostAccepted)}`);
      await wait(() => tabletNews.find(m => m.k === 'welcome'), 'tablet welcome');
      await wait(() => hostNews.find(m => m.k === 'welcome'), 'host welcome');

      const answer = (list: LineNews[], id: string, what: string) => wait(() => list.find((m) => (m.k === 'ok' || m.k === 'no') && m.id === id) as { k: string; why?: string } | undefined, what);
      const opened = () => (tabletNews as unknown as { k: string }[]).filter((m) => m.k === 'setup').length;
      const question = () => (hostNews.filter((m) => m.k === 'work').at(-1) as { list: readonly WorkItem[] } | undefined)?.list.find((w) => w.i.startsWith('setup:'));
      const ask = async () => { const got = await answer(tabletNews, tablet.setup(), 'an answer to the gesture'); assert.equal(got.k, 'ok', `expected the gesture taken; observed ${JSON.stringify(got)}`); return await wait(question, 'the question on the deciding device'); };

      const first = await ask();
      assert.match(first.ask ?? '', /입구 태블릿.*설정을 열까요/u, `expected the tablet named in the question; observed ${first.ask}`);
      assert.ok(!JSON.stringify(tabletNews).includes('설정을 열까요'), 'expected no such question on the tablet of the guests; observed one');
      const own = await answer(tabletNews, tablet.rule(first.i, first.stamp!, true), 'the refusal of a yes from the tablet itself'); assert.equal(own.k, 'no', 'expected that the tablet cannot say yes to itself; observed that it did');
      assert.equal((await answer(hostNews, host.rule(first.i, first.stamp!, false), 'the no')).k, 'ok'); await wait(() => !question(), 'the question gone after the no');
      const soon = await answer(tabletNews, tablet.setup(), 'the refusal of a second try'); assert.equal(soon.why, 'wait', `expected a minute of rest after a no; observed ${JSON.stringify(soon)}`);
      assert.equal(opened(), 0, `expected the set-up closed after a no; observed ${opened()} openings`);

      const later = async (ms: number) => { for (let gone = 0; gone < ms; gone += 20_000) { ahead += 20_000; await answer(tabletNews, tablet.down('none'), 'a word on the line of the tablet'); await answer(hostNews, host.down('none'), 'a word on the line of the host'); } }; // not-policy: a line that says nothing for a minute is closed
      await later(60_000); const second = await ask(); await later(20_000); await wait(() => !question(), 'the question gone after twenty seconds');
      const late = await answer(hostNews, host.rule(second.i, second.stamp!, true), 'the refusal of a late yes'); assert.equal(late.k, 'no', 'expected a late yes refused; observed it taken'); assert.equal(opened(), 0, 'expected the set-up closed without an answer; observed it open');

      const third = await ask(); assert.equal((await answer(hostNews, host.rule(third.i, third.stamp!, true), 'the yes')).k, 'ok');
      await wait(() => opened() === 1, 'the tablet told to open its set-up'); await Bun.sleep(80); // wait-reason: a second message would come with the next looks
      assert.equal(opened(), 1, `expected one opening for one yes; observed ${opened()}`); assert.ok(!hostNews.some((m) => (m as { k: string }).k === 'setup'), 'expected that no other device hears the yes; observed one');
      assert.equal(HostSetupGate.holdSeconds(false), 10, `expected ten seconds of holding without a line; observed ${HostSetupGate.holdSeconds(false)}`);
      assert.equal(HostSetupGate.holdSeconds(true), 3, `expected three seconds with a line; observed ${HostSetupGate.holdSeconds(true)}`);
      return { ok: true };
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error));
    } finally { for (const stop of undo.reverse()) stop(); }
  },
}];
