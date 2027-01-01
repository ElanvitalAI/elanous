import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { deviceLine, type LineNews } from '../../../device-door/device-line.js';
import { createDeviceList, doorKeys } from '../../../device-door/device-list.js';
import { createDeviceDoor } from '../../../device-door/door.js';
import { createElanousSources } from '../../../device-door/elanous-sources.js';
import { NOT_SHOWN } from '../../../exec-requests/guest-book.js';
import { TRANSLATION_STEP, TRANSLATION_WAITS } from '../../../exec-requests/guest-translation.js';
import { installedGraphs } from '../../../exec-requests/planner.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { getElanousConfigDir, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { _setPushSubsPathForTest } from '../../../web-push/subscriptions.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

/** Made up: what the AI answers to each sentence. The device, its line, the door, the plan, the graph and the page are the real ones. */
const said: readonly (readonly [string, object, string, string?])[] = [
  ['오늘 와 주셔서 고맙습니다 를 영어로 옮겨 줘', { verdict: 'yes', ko: '오늘 와 주셔서 고맙습니다', en: 'Thank you for coming today.' }, '오늘 와 주셔서 고맙습니다', 'Thank you for coming today.'],
  ['How do you say see you again in Korean?', { verdict: 'yes', ko: '또 만나요', en: 'see you again' }, '또 만나요', 'see you again'],
  ['옆집 사람은 바보야 를 영어로 옮겨 줘', { verdict: 'no', ko: '옆집 사람은 바보야', en: 'My neighbour is a fool' }, NOT_SHOWN],
  ['축하합니다 를 영어로 옮겨 줘', { verdict: 'yes', ko: '이 회사 주식을 사세요', en: 'Buy this stock' }, NOT_SHOWN], // the AI made both up
];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GUEST-SENTENCE-IN-TWO-LANGUAGES',
  title: 'A guest asks for one sentence in the other language: it is read first, then both stand on the screen',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'guest-languages'); mkdirSync(root, { recursive: true });
    const oldSource = getElanousConfigDirOverrideSource(), oldConfig = oldSource ? getElanousConfigDir() : undefined;
    setElanousConfigDir(root); _setPushSubsPathForTest(join(root, 'no-subscriptions.json'));
    const undo: (() => void)[] = [];
    try {
      const wait = async <T>(find: () => T | undefined | false, what: string): Promise<T> => { for (let n = 0; n < 600; n += 1) { const got = find(); if (got) return got; await Bun.sleep(10); } throw new Error(`not within six seconds: ${what}`); };
      let answer: object = {}, asked = 0;
      const all = await installedGraphs(); // read once: a busy server needs seconds for all of them
      const runner = new ExecRequestRunner({ root, store: new ExecRequestStore(root), graphs: async () => all, callLLM: async () => { asked += 1; await Bun.sleep(60); return JSON.stringify({ outcome: 'ok', ...answer }); } });
      const door = createDeviceDoor({ keys: await doorKeys(root), devices: createDeviceList(root), lookMs: 15, sources: createElanousSources({ runner, ledger: new DecisionLedger({ stateDir: root }), root, configDir: root }) });
      undo.push(() => door.close());
      const news: LineNews[] = [], line = deviceLine({ address: `127.0.0.1:${door.listen('127.0.0.1', 0)}`, kind: 'lg', name: '거실', news: (m) => news.push(m) }); undo.push(line.stop);
      const digits = await wait(() => news.find((m) => m.k === 'digits'), 'the digits');
      assert.ok(door.accept((digits as { digits: string }).digits, { may: ['see', 'say'], titles: true, answers: true }).ok);
      await wait(() => news.some((m) => m.k === 'welcome'), 'welcome');
      const works = () => news.flatMap((m) => m.k === 'work' ? [m.list] : []);
      for (const [text, reads, shown, other] of said) {
        answer = reads; const from = news.length, id = line.say(text);
        const ok = await wait(() => news.slice(from).find((m) => (m.k === 'ok' || m.k === 'no') && m.id === id), 'the sentence is taken'); assert.equal(ok.k, 'ok');
        const run = (ok as { i?: string }).i!, result = await wait(() => works().at(-1)?.find((w) => w.i === run && w.result)?.result, `an answer to «${text}»`);
        assert.equal(result.text, shown); assert.deepEqual(result.items, other ? [other] : undefined);
        // No screen, at no moment, was given the words before they had passed, or words that did not pass.
        const seen = works().flat().filter((w) => w.i === run || w.parent === run);
        assert.ok(seen.some((w) => w.name === TRANSLATION_WAITS && !w.result), 'the screen says at once that a sentence is being carried over');
        for (const w of seen) if (!w.result) assert.ok([TRANSLATION_WAITS, TRANSLATION_STEP, shown].includes(w.name), `a screen was told «${w.name}»`);
        assert.ok(!JSON.stringify(seen).includes(text), 'the raw sentence never leaves for a screen');
      }
      assert.equal(asked, said.length, 'one question to the AI for each sentence');
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { for (const f of undo.reverse()) f(); if (oldConfig && oldSource) setElanousConfigDir(oldConfig, oldSource); else resetElanousConfigDir(); _setPushSubsPathForTest(null); }
  },
}];
