import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { canDoFile } from '../../../device-door/can-do.js';
import { deviceLine, type LineNews } from '../../../device-door/device-line.js';
import { createDeviceList, doorKeys } from '../../../device-door/device-list.js';
import { createDeviceDoor } from '../../../device-door/door.js';
import { createElanousSources } from '../../../device-door/elanous-sources.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PAD-KNOWS-THE-WORDS-OF-THE-EVENING', title: 'A guest tablet hears expected words',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'expected-words'); mkdirSync(join(root, 'device-door'), { recursive: true });
    const save = (guests: boolean) => writeFileSync(canDoFile(root), JSON.stringify({ guests, ko: ['방명록', '건배사'], en: ['guest book'] }), { mode: 0o600 });
    const undo: (() => void)[] = [];
    // wait-reason: encrypted local socket delivery is asynchronous; not-policy: generous scene deadline
    const wait = async <T>(f: () => T | undefined, expected: string): Promise<T> => { for (let n = 0; n < 600; n++) { const v = f(); if (v) return v; await Bun.sleep(10); } throw new Error(`Expected ${expected}; observed timeout`); };
    try {
      const store = new ExecRequestStore(root), runner = new ExecRequestRunner({ root, store, graphs: async () => [], plan: async () => [] });
      writeFileSync(join(root, 'device-door', 'expected-words.json'), JSON.stringify({ facts: ['화장실 2층'], screens: ['엘라누스', '엘란'] }), { mode: 0o600 });
      const door = createDeviceDoor({ root, keys: await doorKeys(root), devices: createDeviceList(root), sources: createElanousSources({ runner, ledger: new DecisionLedger({ stateDir: root }), root, configDir: root }), lookMs: 20 }); // not-policy: prompt local polling
      undo.push(() => door.close()); const address = `127.0.0.1:${door.listen('127.0.0.1', 0)}`;
      save(true);
      assert.ok(door.openGuestAdmission(), 'Expected host admission window; observed it did not open');
      const news: LineNews[] = [], pad = deviceLine({ address, kind: 'ipad', name: '엘란', news: m => news.push(m) }); undo.push(pad.stop);
      const digits = await wait(() => news.find(m => m.k === 'digits'), 'pairing digits');
      assert.ok(door.accept(digits.digits, { may: ['see', 'say'] }).ok, 'Expected pairing acceptance; observed refusal');
      const welcome = await wait(() => news.find(m => m.k === 'welcome'), 'guest welcome');
      const hints = (welcome as unknown as { contextualStrings?: string[] }).contextualStrings;
      assert.deepEqual(hints, ['방명록', '건배사', '화장실', '층', '엘라누스', '엘란'], `Expected allowed wishes and host context as words without numbers; observed ${JSON.stringify(hints)}`);
      assert.ok(hints && hints.length <= 60, `Expected at most 60 hints; observed ${JSON.stringify(hints)}`); // not-policy: contract hint bound
      assert.deepEqual(welcome.invite, ['방명록', '건배사'], `Expected older device to receive its invitation despite the extra field; observed ${JSON.stringify(welcome)}`);
      const sentence = '손님의비밀문장'; const id = pad.say(sentence);
      await wait(() => news.find(m => (m.k === 'ok' || m.k === 'no') && m.id === id), 'guest sentence response');
      const kept = (await wait(() => news.find(m => m.k === 'keep'), 'device key')).kept; pad.stop();
      const againNews: LineNews[] = [], again = deviceLine({ address, kind: 'ipad', name: '엘란', kept, news: m => againNews.push(m) }); undo.push(again.stop);
      const againWelcome = await wait(() => againNews.find(m => m.k === 'welcome'), 'second guest welcome');
      assert.ok(!JSON.stringify(againWelcome).includes(sentence), `Expected no guest sentence; observed ${JSON.stringify(againWelcome)}`);
      again.stop(); save(false);
      const ordinaryNews: LineNews[] = [], ordinary = deviceLine({ address, kind: 'ipad', name: '엘란', kept, news: m => ordinaryNews.push(m) }); undo.push(ordinary.stop);
      const ordinaryWelcome = await wait(() => ordinaryNews.find(m => m.k === 'welcome'), 'ordinary welcome');
      assert.equal('contextualStrings' in ordinaryWelcome, false, `Expected no hint field on an ordinary day; observed ${JSON.stringify(ordinaryWelcome)}`);
      return { ok: true };
    } catch (e) { return simWorldFailure(`Expected recognizer hints to follow the guest welcome; observed ${e instanceof Error ? e.stack ?? e.message : String(e)}`); }
    finally { for (const stop of undo.reverse()) stop(); }
  },
}];
