// Whoever takes his wish back gives his place to the next one, at work and in line, and so does a wish that fails. Nobody waits for a wish that no longer exists.
// The AI is played, and one of them goes on writing whatever it is told; runner, line, graphs and store are real.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { guestsOn } from '../../../device-door/guest-day.js';
import { getElanousConfigDir, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import type { Stream } from '../../../exec-requests/ask-model.js';
import { installedGraphs } from '../../../exec-requests/planner.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GUEST-PLACE-IS-FREED', title: 'A wish taken back or failed frees its place at once, at work and in line',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'freed'); mkdirSync(root, { recursive: true });
    const oldSource = getElanousConfigDirOverrideSource(), oldConfig = oldSource ? getElanousConfigDir() : undefined; setElanousConfigDir(root);
    const open = new Map<string, { go: () => void; no: (why: Error) => void }>();
    try {
      const store = new ExecRequestStore(root);
      const wait = async (find: () => unknown, what: string): Promise<void> => { for (let n = 0; n < 2_500; n += 1) { if (find()) return; await Bun.sleep(10); } throw new Error(`expected ${what}; observed ${JSON.stringify(store.list().map(({ text, status, note, summary }) => ({ text, status, note, summary })))}`); }; // wait-reason: real work of the runner; not-policy: 25 s on a busy computer
      await import('../../../llm.js'); // loaded before the played waits begin
      const words = ['하나', '둘째', '셋째', '넷째', '다섯', '여섯'], begun: string[] = [];
      const stream = (async (messages: { content: unknown }[], _tell: unknown, o: { onResolvedProvider?: (name: string, model: string) => void }) => {
        o.onResolvedProvider?.('openai-codex', 'played'); const word = words.find((one) => String(messages[0]!.content).includes(`${one} 선물`)) ?? '?'; if (!begun.includes(word)) begun.push(word);
        await new Promise<void>((go, no) => { open.set(word, { go, no }); }); // it does not listen to the end of its wish
        return JSON.stringify({ outcome: 'ok', verdict: 'yes', ko: `${word} 선물`, en: `gift ${words.indexOf(word) + 1}` });
      }) as unknown as Stream;
      const time = { note: 100_000, end: 200_000 }; // not-policy: nothing ends by itself in this scene
      guestsOn(root, '개소식 저녁'); const all = await installedGraphs();
      const runner = new ExecRequestRunner({ root, store, graphs: async () => all, guestRoad: { stream, isAway: async () => false, second: async () => undefined, wait: { second: 200_000, silent: 200_000 } }, guestTime: time }); // not-policy: played waits
      const ask = (text: string, guest: string) => runner.submit(text, undefined, 'device', undefined, undefined, guest).id, gift = (word: string) => ask(`${word} 선물 을 영어로 옮겨 줘`, word);
      const before = (id: string, n: number) => wait(() => store.get(id)?.note?.includes(`앞에 부탁이 ${n}개`), `${n} wishes before ${store.get(id)?.text}`);
      const [one, two, three] = [gift('하나'), gift('둘째'), gift('셋째')]; await wait(() => begun.length === 3, 'three wishes at work');
      // In line: a toast, which needs two places, and three guests behind it.
      const toast = ask('건배사 써 줘', '건배'); await before(toast, 3); const four = gift('넷째'); await before(four, 4); const five = gift('다섯'); await before(five, 5); const six = gift('여섯'); await before(six, 6);
      // Taken back while it waits: everybody behind it moves up, and one free place is enough for the next.
      assert.equal(runner.stopDevice(toast), 'stopped'); await before(four, 3); await before(six, 5);
      open.get('하나')!.go(); await wait(() => store.get(one)?.status === 'done', 'the first gift'); await wait(() => begun[3] === '넷째', 'the fourth at work'); await before(five, 3);
      // Taken back at work, by an AI that goes on: its place is free at once, and what it says later is not shown.
      assert.equal(runner.stopDevice(two), 'stopped'); await wait(() => begun[4] === '다섯', 'the fifth at work'); open.get('둘째')!.go();
      // A failed one frees its place too.
      open.get('셋째')!.no(new Error('broke')); await wait(() => store.get(three)?.status === 'failed', 'the third to fail'); await wait(() => begun[5] === '여섯', 'the sixth at work');
      for (const word of words.slice(3)) open.get(word)!.go();
      for (const id of [four, five, six]) await wait(() => store.get(id)?.status === 'done', 'the last gifts');
      assert.deepEqual([toast, two].map((id) => [store.get(id)?.status, store.get(id)?.results.length, store.get(id)?.note]), [['failed', 0, undefined], ['failed', 0, undefined]]);
      assert.deepEqual(begun, words, `expected no word of the toast; observed ${begun}`);
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { for (const one of open.values()) one.go(); if (oldConfig && oldSource) setElanousConfigDir(oldConfig, oldSource); else resetElanousConfigDir(); }
  },
}];
