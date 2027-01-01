// Many guests speak at once. Three wishes are worked on together; the others read on their own screen how many are before them. One table with six wishes does not keep
// the other tables waiting, and the owner stands in no line. The AI is played; runner, graphs and door are real.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { deviceLine, type LineNews } from '../../../device-door/device-line.js';
import { createDeviceList, doorKeys, type DeviceRights } from '../../../device-door/device-list.js';
import { createDeviceDoor } from '../../../device-door/door.js';
import { createElanousSources } from '../../../device-door/elanous-sources.js';
import { guestsOn } from '../../../device-door/guest-day.js';
import { getElanousConfigDir, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import type { Stream } from '../../../exec-requests/ask-model.js';
import { installedGraphs } from '../../../exec-requests/planner.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GUEST-TAKES-TURNS', title: 'Many guests at once: three wishes together, the others read their place, and nobody keeps the others waiting',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'turns'); mkdirSync(root, { recursive: true });
    const oldSource = getElanousConfigDirOverrideSource(), oldConfig = oldSource ? getElanousConfigDir() : undefined; setElanousConfigDir(root);
    const undo: (() => void)[] = [];
    try {
      const store = new ExecRequestStore(root);
      const wait = async <T>(find: () => T | undefined | false, what: string): Promise<T> => { for (let n = 0; n < 2_500; n += 1) { const got = find(); if (got) return got; await Bun.sleep(10); } throw new Error(`expected ${what}; observed ${JSON.stringify(store.list().slice(0, 1).map(({ status, note, summary, seats }) => ({ status, note, summary, seats: seats.map((x) => [x.graphId, x.status, x.reason]) })))}`); }; // wait-reason: a real socket and a real graph run
      await import('../../../llm.js'); // loaded before the played waits begin
      // Each played AI holds its wish until it is let go; which wish it is stands in the question.
      const open: { word: string; go: () => void }[] = [], begun: string[] = [], words = ['하나', '둘째', '셋째', '넷째', '다섯', '여섯', '일곱', '여덟']; let most = 0;
      const stream = (async (messages: { content: unknown }[], _tell: unknown, o: { signal: AbortSignal; onResolvedProvider?: (name: string, model: string) => void }) => {
        o.onResolvedProvider?.('openai-codex', 'played'); const word = words.find((one) => String(messages[0]!.content).includes(`${one} 선물`)) ?? '?'; begun.push(word);
        await new Promise<void>((go, no) => { open.push({ word, go }); most = Math.max(most, open.length); o.signal.addEventListener('abort', () => no(new Error('stopped'))); });
        return JSON.stringify({ outcome: 'ok', verdict: 'yes', ko: `${word} 선물`, en: `gift ${words.indexOf(word) + 1}` });
      }) as unknown as Stream;
      const letGo = (word: string) => { const at = open.findIndex((one) => one.word === word); assert.ok(at >= 0, `expected ${word} at work; observed ${open.map((one) => one.word)}`); open.splice(at, 1)[0]!.go(); };
      const time = { note: 100_000, end: 200_000 }; // not-policy: nothing ends by itself in this scene
      const all = await installedGraphs(), runner = new ExecRequestRunner({ root, store, graphs: async () => all, guestRoad: { stream, isAway: async () => false, wait: { second: 200_000, silent: 200_000 } }, guestTime: time }); // not-policy: played waits
      const door = createDeviceDoor({ root, keys: await doorKeys(root), devices: createDeviceList(root), lookMs: 20, sources: createElanousSources({ runner, ledger: new DecisionLedger({ stateDir: root }), root, configDir: root }) }); undo.push(() => door.close()); // not-policy: look often in a scene
      const address = `127.0.0.1:${door.listen('127.0.0.1', 0)}`;
      const join1 = async (name: string, shared = false) => { const kind = shared ? 'lg' as const : 'ipad' as const, rights: Partial<DeviceRights> = { ...(shared ? { shared: true } : {}), may: shared ? ['see'] : ['see', 'say'], titles: true, answers: true };
        const news: LineNews[] = [], line = deviceLine({ address, kind, name, news: (m) => news.push(m) }); undo.push(line.stop);
        const digits = await wait(() => news.find((m) => m.k === 'digits'), `the digits of ${name}`); assert.ok(door.accept((digits as { digits: string }).digits, rights).ok); await wait(() => news.some((m) => m.k === 'welcome'), `the welcome of ${name}`);
        const lists = () => news.flatMap((m) => m.k === 'work' ? [m.list] : []); return { line, news, lists, now: () => lists().at(-1) ?? [], ever: (words: string) => JSON.stringify(lists()).includes(words) };
      };
      const one = await join1('탁자 하나'), two = await join1('탁자 둘'), three = await join1('탁자 셋'), wall = await join1('벽', true);
      guestsOn(root, '개소식 저녁');
      const says = async (from: typeof one, text: string) => { const id = from.line.say(text), ok = await wait(() => from.news.find((m) => (m.k === 'ok' || m.k === 'no') && m.id === id), 'the sentence is taken'); assert.equal(ok.k, 'ok', `observed ${JSON.stringify(ok)}`); return (ok as { i?: string }).i!; };
      const place = (from: typeof one, i: string, n: number) => wait(() => from.now().find((w) => w.i === i && w.s === 'wait')?.result?.text?.includes(`앞에 부탁이 ${n}개`), `the place in line: ${n} before it`), ended = (from: typeof one, i: string) => wait(() => from.now().find((w) => w.i === i && w.s === 'done'), 'a finished wish');
      // The first table asks for six things in a row; then one from the second and one from the third.
      const first: string[] = []; for (const word of words.slice(0, 6)) first.push(await says(one, `${word} 선물 을 영어로 옮겨 줘`));
      const second = await says(two, '일곱 선물 을 영어로 옮겨 줘'), third = await says(three, '여덟 선물 을 영어로 옮겨 줘');
      await wait(() => begun.length === 3, 'three wishes at work'); assert.deepEqual([...begun].sort(), words.slice(0, 3).sort()); await place(two, second, 3); await place(three, third, 4);
      // The owner does not stand in line.
      const owner = runner.submit('뜰에 선물 을 영어로 옮겨 줘', undefined, 'phone').id; await wait(() => store.get(owner)?.status !== 'planning', 'the work of the owner to begin at once');
      // One place becomes free: not the fourth wish of the first table comes next, but the only one of the second, then that of the third.
      letGo('하나'); await ended(one, first[0]!); await wait(() => begun.length === 4, 'the next wish'); assert.equal(begun[3], '일곱'); await place(three, third, 3);
      letGo('둘째'); await wait(() => begun.length === 5, 'the next wish'); assert.equal(begun[4], '여덟');
      for (const [n, word] of ['셋째', '일곱', '여덟'].entries()) { letGo(word); await wait(() => begun.length === 6 + n, 'the next wish'); }
      for (const word of ['넷째', '다섯', '여섯']) letGo(word);
      for (const i of first) await ended(one, i); await ended(two, second); await ended(three, third);
      assert.equal(most, 3, `expected three at once and no more; observed ${most}`); assert.deepEqual([...begun].sort(), [...words].sort()); assert.ok(!wall.ever('앞에 부탁이'), 'expected a place in line only on the screen that asked');
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { for (const f of undo.reverse()) f(); if (oldConfig && oldSource) setElanousConfigDir(oldConfig, oldSource); else resetElanousConfigDir(); }
  },
}];
