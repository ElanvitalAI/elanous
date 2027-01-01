import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { canDoFile, notYet, readCanDo } from '../../../device-door/can-do.js';
import { deviceLine, type LineNews } from '../../../device-door/device-line.js';
import { createDeviceList, doorKeys } from '../../../device-door/device-list.js';
import { createDeviceDoor } from '../../../device-door/door.js';
import { createElanousSources } from '../../../device-door/elanous-sources.js';
import { installedGraphs, planExecRequest } from '../../../exec-requests/planner.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { getElanousConfigDir, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { _setPushSubsPathForTest } from '../../../web-push/subscriptions.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GUEST-REFUSED-KINDLY-IN-FOUR-LANGUAGES',
  title: 'Kind words and impossible wishes in Japanese and Chinese',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'guest-four-languages'); mkdirSync(join(root, 'device-door'), { recursive: true });
    const oldSource = getElanousConfigDirOverrideSource(), oldConfig = oldSource ? getElanousConfigDir() : undefined;
    setElanousConfigDir(root); _setPushSubsPathForTest(join(root, 'no-subscriptions.json'));
    const undo: (() => void)[] = [];
    try {
      writeFileSync(join(root, 'occasion.txt'), 'opening');
      writeFileSync(canDoFile(root), JSON.stringify({ ko: ['글'], en: ['text'] }));
      const fallback = readCanDo(root);
      const check = (actual: unknown, expected: unknown, label: string) => assert.deepEqual(actual, expected, `${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`);
      check(notYet('空を飛ばしてください', fallback), 'それはまだできません。 短い文章、絵、芳名帳ならすぐにできます。', 'Japanese fallback');
      check(notYet('请让我飞上天', fallback), '这件事暂时还做不到。 短文、画、留言簿现在就可以做。', 'Chinese fallback');
      check(notYet('abc 空を飛ばしてください', fallback), 'それはまだできません。 短い文章、絵、芳名帳ならすぐにできます。', 'Japanese majority');
      check(notYet('hello world あ', fallback), "I can't do that one yet. Text I can do right away.", 'English majority');
      writeFileSync(canDoFile(root), JSON.stringify({ ko: ['글'], en: ['text'], ja: ['写真'], zh: ['照片'] }));
      check(notYet('空を飛ばしてください', readCanDo(root)), 'それはまだできません。 写真ならすぐにできます。', 'Japanese custom name');
      check(notYet('请让我飞上天', readCanDo(root)), '这件事暂时还做不到。 照片现在就可以做。', 'Chinese custom name');
      let calls = 0;
      const graphs = await installedGraphs();
      const graphId = ctx.scenarioId;
      check(graphs.some((graph) => graph.id === graphId), false, 'scenario is not an installed graph');
      const runner = new ExecRequestRunner({ root, store: new ExecRequestStore(root), graphs: async () => graphs, callLLM: async () => { calls++; return '[]'; }, plan: async (text) => planExecRequest(text, { graphs: async () => graphs, seats: () => ['COO'], judge: async () => { calls++; return [{ seat: 'COO', title: 'unavailable', graphId, inputs: {} }]; } }) });
      const door = createDeviceDoor({ keys: await doorKeys(root), devices: createDeviceList(root), lookMs: 15, sources: createElanousSources({ runner, ledger: new DecisionLedger({ stateDir: root }), root, configDir: root }) }); // not-policy: short local polling interval
      undo.push(() => door.close());
      const news: LineNews[] = [], line = deviceLine({ address: `127.0.0.1:${door.listen('127.0.0.1', 0)}`, kind: 'lg', name: 'guest', news: (m) => news.push(m) }); undo.push(line.stop);
      const wait = async <T>(find: () => T | undefined | false, label: string): Promise<T> => { for (let n = 0; n < 600; n++) { const v = find(); if (v) return v; await Bun.sleep(10); } throw new Error(`${label}: expected an event, observed none`); }; // wait-reason: local door and runner deliver asynchronous events
      const digits = await wait(() => news.find((m) => m.k === 'digits'), 'pairing digits');
      check(door.accept((digits as { digits: string }).digits, { may: ['see', 'say'], titles: true, answers: true }).ok, true, 'pairing');
      await wait(() => news.some((m) => m.k === 'welcome'), 'welcome');
      const works = () => news.flatMap((m) => m.k === 'work' ? [m.list] : []);
      for (const [text, expected] of [['恭喜', '谢谢您的祝贺。'], ['恭喜恭喜', '谢谢您的祝贺。'], ['おめでとうございます', 'お祝いありがとうございます。'], ['空を飛ばしてください', 'それはまだできません。 写真ならすぐにできます。'], ['请让我飞上天', '这件事暂时还做不到。 照片现在就可以做。']] as const) {
        const before = news.length, id = line.say(text);
        const ok = await wait(() => news.slice(before).find((m) => (m.k === 'ok' || m.k === 'no') && m.id === id), `accept ${text}`);
        check(ok.k, 'ok', `accept ${text}`);
        const run = (ok as { i?: string }).i;
        const result = await wait(() => works().at(-1)?.find((w) => w.i === run && w.result)?.result, `answer ${text}`);
        check(result.text, expected, `answer ${text}`);
        if (text === '恭喜' || text === '恭喜恭喜' || text === 'おめでとうございます') check(calls, 0, `no AI work for ${text}`);
      }
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { for (const f of undo.reverse()) f(); if (oldConfig && oldSource) setElanousConfigDir(oldConfig, oldSource); else resetElanousConfigDir(); _setPushSubsPathForTest(null); }
  },
}];
