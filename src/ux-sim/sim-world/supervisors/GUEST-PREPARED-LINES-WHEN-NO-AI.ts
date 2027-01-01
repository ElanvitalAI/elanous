// Every AI is silent and guests stand in the room. A toast written beforehand is shown and says what it is. A line for the guest book goes to the host: until
// his yes no screen of the room shows a word of it, after his no it is nowhere. The AIs are played; the runner, the graphs, the door and the book are real.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { deviceLine, type LineNews } from '../../../device-door/device-line.js';
import { createDeviceList, doorKeys, type DeviceRights } from '../../../device-door/device-list.js';
import { createDeviceDoor } from '../../../device-door/door.js';
import { createElanousSources } from '../../../device-door/elanous-sources.js';
import { guestsOn } from '../../../device-door/guest-day.js';
import { getElanousConfigDir, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { GUEST_NO_ANSWER, NO_ANSWER, type Stream } from '../../../exec-requests/ask-model.js';
import { guestBookFile, NOT_SHOWN } from '../../../exec-requests/guest-book.js';
import { HELD } from '../../../exec-requests/guest-prepared.js';
import { installedGraphs } from '../../../exec-requests/planner.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GUEST-PREPARED-LINES-WHEN-NO-AI', title: 'No AI answers: a prepared toast says that it is one, and a line for the guest book waits for the host',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'prepared-lines'); mkdirSync(root, { recursive: true });
    const oldSource = getElanousConfigDirOverrideSource(), oldConfig = oldSource ? getElanousConfigDir() : undefined; setElanousConfigDir(root);
    const undo: (() => void)[] = [];
    try {
      const wait = async <T>(find: () => T | undefined | false, what: string): Promise<T> => { for (let n = 0; n < 1_500; n += 1) { const got = find(); if (got) return got; await Bun.sleep(10); } throw new Error(`expected ${what}; observed nothing in time`); }; // wait-reason: a real socket and a real graph run
      await import('../../../llm.js'); // loaded before the played waits begin
      const stream = (async (_m: unknown, _t: unknown, o: { signal: AbortSignal; onResolvedProvider?: (name: string, model: string) => void }) => { o.onResolvedProvider?.('openai-codex', 'played'); return new Promise((_go, no) => o.signal.addEventListener('abort', () => no(new Error('stopped')))); }) as unknown as Stream;
      const all = await installedGraphs(), store = new ExecRequestStore(root), runner = new ExecRequestRunner({ root, store, graphs: async () => all, guestRoad: { stream, isAway: async () => false, wait: { second: 50, silent: 300 } } }); // not-policy: played waits
      const door = createDeviceDoor({ root, keys: await doorKeys(root), devices: createDeviceList(root), lookMs: 20, sources: createElanousSources({ runner, ledger: new DecisionLedger({ stateDir: root }), root, configDir: root }) }); undo.push(() => door.close()); // not-policy: look often in a scene
      const address = `127.0.0.1:${door.listen('127.0.0.1', 0)}`;
      const join1 = async (kind: 'lg' | 'ipad' | 'phone', rights: Partial<DeviceRights>) => {
        const news: LineNews[] = [], line = deviceLine({ address, kind, name: kind, news: (m) => news.push(m) }); undo.push(line.stop);
        const digits = await wait(() => news.find((m) => m.k === 'digits'), `the digits of ${kind}`); assert.ok(door.accept((digits as { digits: string }).digits, rights).ok); await wait(() => news.some((m) => m.k === 'welcome'), `the welcome of ${kind}`);
        const lists = () => news.flatMap((m) => m.k === 'work' ? [m.list] : []); return { line, news, lists, now: () => lists().at(-1) ?? [], ever: (words: string) => JSON.stringify(lists()).includes(words) };
      };
      const wall = await join1('lg', { shared: true, may: ['see'], titles: true, answers: true }), pad = await join1('ipad', { may: ['see', 'say'], titles: true, answers: true }), host = await join1('phone', { may: ['see', 'say', 'decide'], titles: true, answers: true });
      guestsOn(root, '개소식 저녁'); const rooms = [wall, pad];
      const says = async (text: string) => { const id = pad.line.say(text), ok = await wait(() => pad.news.find((m) => (m.k === 'ok' || m.k === 'no') && m.id === id), 'the sentence is taken'); assert.equal(ok.k, 'ok', `observed ${JSON.stringify(ok)}`); return (ok as { i?: string }).i!; };

      const toast = await says('건배사 하나 해 줘'), shown = await wait(() => wall.now().find((w) => w.i === toast && w.s === 'done'), 'a toast on the wall');
      assert.ok(shown.result?.kind === 'line' && shown.result.text?.includes('미리 써 둔') && shown.result.text.includes('잔을') && shown.result.voices === undefined, `expected a prepared toast that claims no writers; observed ${JSON.stringify(shown.result)}`);

      const words = '오래오래 번창하세요', first = await says(`방명록에 ${words} 라고 남겨 줘`), held = await wait(() => pad.now().find((w) => w.i === first && w.s === 'done'), 'a word for the guest');
      assert.equal(held.result?.text, HELD); const ask = await wait(() => host.now().find((w) => w.s === 'ask' && w.why === words), 'the question to the host, with the words'); assert.deepEqual(ask.can, ['yes', 'no']);
      await wait(() => wall.now().some((w) => w.i === first && w.s === 'done'), 'the wall to know of the line'); for (const room of rooms) assert.ok(!room.ever(words) && !room.now().some((w) => w.s === 'ask'), 'expected no word of the guest and no question on a screen of the room before the yes');
      // Three minutes later it is asked anew.
      const old = store.get(first)!; store.save({ ...old, createdAt: new Date(Date.parse(old.createdAt) - 181_000).toISOString() }); // not-policy: just over three minutes ago
      const again = await wait(() => host.now().find((w) => w.s === 'ask' && w.i === ask.i && w.stamp !== ask.stamp), 'the question once more'); assert.ok(again.ask?.includes('아직 기다려요'), `observed ${again.ask}`);
      host.line.rule(again.i, again.stamp!, true); await wait(() => wall.now().find((w) => w.i === first && w.result?.text === words), 'the line on the wall after the yes');
      assert.ok(readFileSync(guestBookFile(root), 'utf8').includes(words), 'expected the line in the book'); await wait(() => !host.now().some((w) => w.i === ask.i), 'the question to be gone');

      const bad = '저 집은 맛이 없어요', second = await says(`방명록에 ${bad} 라고 남겨 줘`), refuse = await wait(() => host.now().find((w) => w.s === 'ask' && w.why === bad), 'the second question');
      host.line.rule(refuse.i, refuse.stamp!, false); await wait(() => pad.now().find((w) => w.i === second && w.result?.text === NOT_SHOWN), 'the guest hears that it is not shown');
      for (const room of rooms) assert.ok(!room.ever(bad), 'expected a refused line on no screen'); assert.ok(!readFileSync(guestBookFile(root), 'utf8').includes(bad), 'expected a refused line not in the book'); assert.ok(!readFileSync(join(store.dir, `${second}.json`), 'utf8').includes('"held"'), 'expected nothing left to answer');

      // Not plain enough to find the words: the kind sentence, and never the one about a subscription.
      const none = await says('방명록에 남겨 줘'), kind = await wait(() => pad.now().find((w) => w.i === none && w.s === 'failed'), 'an end of a line without words'); assert.ok(JSON.stringify(kind).includes(GUEST_NO_ANSWER), `observed ${JSON.stringify(kind)}`);
      for (const room of rooms) assert.ok(!room.ever(NO_ANSWER), 'expected no word about a subscription on a screen of the room');
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { for (const f of undo.reverse()) f(); if (oldConfig && oldSource) setElanousConfigDir(oldConfig, oldSource); else resetElanousConfigDir(); }
  },
}];
