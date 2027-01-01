import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { canDoFile } from '../../../device-door/can-do.js';
import { deviceLine, type KeptKey, type LineNews } from '../../../device-door/device-line.js';
import { createDeviceList, doorKeys } from '../../../device-door/device-list.js';
import { createDeviceDoor } from '../../../device-door/door.js';
import { createElanousSources } from '../../../device-door/elanous-sources.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PAD-EXAMPLES-TO-TAP', title: 'The guest tablet receives permitted sentences',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'pad-examples'); mkdirSync(join(root, 'device-door'), { recursive: true });
    const save = (ko: string[]) => writeFileSync(canDoFile(root), JSON.stringify({ guests: true, ko, en: ['a drawing'] }));
    save(['그림', '방명록']);
    const undo: (() => void)[] = [];
    // wait-reason: the real encrypted local socket delivers asynchronously; not-policy: generous local deadline
    const wait = async <T>(f: () => T | undefined | false, expected: string): Promise<T> => { for (let n = 0; n < 600; n++) { const v = f(); if (v) return v; await Bun.sleep(10); } throw new Error(`Expected ${expected}; observed timeout`); };
    try {
      const store = new ExecRequestStore(root);
      const runner = new ExecRequestRunner({ root, store, graphs: async () => [], plan: async () => [] });
      const devices = createDeviceList(root);
      const door = createDeviceDoor({ keys: await doorKeys(root), devices, sources: createElanousSources({ runner, ledger: new DecisionLedger({ stateDir: root }), root, configDir: root }), lookMs: 20 }); // not-policy: local polling
      undo.push(() => door.close()); const address = `127.0.0.1:${door.listen('127.0.0.1', 0)}`;
      const news: LineNews[] = []; const pad = deviceLine({ address, kind: 'ipad', name: 'Pad', news: m => news.push(m) }); undo.push(pad.stop);
      const digits = await wait(() => news.find(m => m.k === 'digits'), 'pairing digits');
      assert.ok(door.accept(digits.digits, { may: ['see', 'say'] }).ok, 'Expected pairing accepted; observed refusal');
      const welcome = await wait(() => news.find(m => m.k === 'welcome'), 'welcome');
      assert.deepEqual((welcome as unknown as { examples: string[] }).examples, ['그림 하나 만들어 주세요', '방명록 하나 부탁해요', '그림 하나 해 주세요'], `Expected three allowed sentences; observed ${JSON.stringify(welcome)}`);
      const id = pad.say('그림 하나 만들어 주세요');
      const answer = await wait(() => news.find(m => m.k === 'ok' && m.id === id), 'say accepted');
      assert.equal(answer.k, 'ok', `Expected say accepted; observed ${JSON.stringify(answer)}`);
      const job = await wait(() => store.list().find(w => w.id === answer.i), 'real runner job');
      assert.equal(job.text, '그림 하나 만들어 주세요', `Expected the exact sentence in the runner; observed ${JSON.stringify(job)}`);
      const next = await wait(() => (news as unknown as { k: string; examples?: string[] }[]).find(m => m.k === 'examples'), 'refreshed examples');
      assert.deepEqual(next.examples, ['방명록 하나 더 만들어 주세요', '그림 하나 보여 주세요', '방명록 하나 해 주실래요'], `Expected refreshed sentences; observed ${JSON.stringify(next)}`);
      const kept = (await wait(() => news.find(m => m.k === 'keep'), 'device key')).kept as KeptKey; pad.stop();
      save(['그림']); const backNews: LineNews[] = [];
      const back = deviceLine({ address, kind: 'ipad', name: 'Pad', kept, news: m => backNews.push(m) }); undo.push(back.stop);
      const backWelcome = await wait(() => backNews.find(m => m.k === 'welcome'), 'welcome after host change');
      assert.deepEqual((backWelcome as unknown as { examples: string[] }).examples, ['그림 하나 만들어 주세요', '그림 하나 부탁해요', '그림 하나 해 주세요'], `Expected only drawing after removal; observed ${JSON.stringify(backWelcome)}`);
      back.stop(); devices.set(kept.id, { may: ['see'] }); const silentNews: LineNews[] = [];
      const silent = deviceLine({ address, kind: 'ipad', name: 'Pad', kept, news: m => silentNews.push(m) }); undo.push(silent.stop);
      const silentWelcome = await wait(() => silentNews.find(m => m.k === 'welcome'), 'welcome without say right');
      assert.deepEqual((silentWelcome as unknown as { examples: string[] }).examples, [], `Expected no sentences without say right; observed ${JSON.stringify(silentWelcome)}`);
      return { ok: true };
    } catch (e) { return simWorldFailure(`Expected guest examples to work; observed ${e instanceof Error ? e.stack ?? e.message : String(e)}`); }
    finally { for (const stop of undo.reverse()) stop(); }
  },
}];
