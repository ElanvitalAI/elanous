// A guest's wish that takes too long: he hears on his own screen that it goes on, later that it ended, in kind words. What was finished stays. The AI of an ended wish is
// stopped, not only ignored. The AI and the length of the evening are played; the runner, the graphs and the door are real.
import assert from 'node:assert/strict';
import { mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { deviceLine, type LineNews } from '../../../device-door/device-line.js';
import { createDeviceList, doorKeys, type DeviceRights } from '../../../device-door/device-list.js';
import { createDeviceDoor } from '../../../device-door/door.js';
import { createElanousSources } from '../../../device-door/elanous-sources.js';
import { guestsOn } from '../../../device-door/guest-day.js';
import { getElanousConfigDir, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { GUEST_TOO_LONG, type Stream } from '../../../exec-requests/ask-model.js';
import { drawingsFolder, GUEST_DRAWING_GRAPH } from '../../../exec-requests/guest-drawing.js';
import { TRANSLATION_GRAPH } from '../../../exec-requests/guest-translation.js';
import { GUEST_NOTE } from '../../../exec-requests/guest-time.js';
import { installedGraphs } from '../../../exec-requests/planner.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GUEST-WISH-HAS-AN-END', title: 'A wish that takes too long says so and ends; what is done stays, and no AI writes on behind it',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'wish-end'); mkdirSync(root, { recursive: true });
    const oldSource = getElanousConfigDirOverrideSource(), oldConfig = oldSource ? getElanousConfigDir() : undefined; setElanousConfigDir(root);
    const undo: (() => void)[] = [];
    try {
      const store = new ExecRequestStore(root);
      const wait = async <T>(find: () => T | undefined | false, what: string): Promise<T> => { for (let n = 0; n < 2_500; n += 1) { const got = find(); if (got) return got; await Bun.sleep(10); } throw new Error(`expected ${what}; observed ${JSON.stringify(store.list().slice(0, 1).map(({ status, note, summary, seats }) => ({ status, note, summary, seats: seats.map((x) => [x.graphId, x.status, x.reason]) })))}`); }; // wait-reason: a real socket and a real graph run
      await import('../../../llm.js'); // loaded before the played waits begin
      let writing = 0, endless = false; const shape = (n: number) => `<circle cx="${20 + (n % 7) * 20}" cy="40" r="5" fill="#3F7770"/>\n`;
      const stream = (async (messages: { content: unknown }[], tell: (part: string, whole: string) => void, o: { signal: AbortSignal; onResolvedProvider?: (name: string, model: string) => void }) => {
        o.onResolvedProvider?.('openai-codex', 'played'); const asked = String(messages[0]!.content), draws = asked.includes('<svg');
        if (asked.startsWith('COO 역할')) return JSON.stringify([GUEST_DRAWING_GRAPH, TRANSLATION_GRAPH].map((graphId) => ({ seat: 'CMO', title: '한 가지', graphId, inputs: {} })));
        let whole = draws ? 'yes\n고래\n<svg viewBox="0 0 160 90">\n' : ' '; writing += 1;
        try {
          for (let n = 0; ; n += 1) { if (o.signal.aborted) throw new Error('stopped'); if (draws && !endless && n > 7) return `${whole}</svg>`; whole += draws ? shape(n) : ' '; tell('', whole); await Bun.sleep(20); } // wait-reason: a played AI writes on
        } finally { writing -= 1; }
      }) as unknown as Stream;
      const time = { note: 500, end: 2_000 }; // not-policy: a played evening; what must be finished in time gets more of it below
      const all = await installedGraphs(), runner = new ExecRequestRunner({ root, store, graphs: async () => all, guestRoad: { stream, isAway: async () => false }, guestTime: time }); // not-policy: played waits
      const door = createDeviceDoor({ root, keys: await doorKeys(root), devices: createDeviceList(root), lookMs: 20, sources: createElanousSources({ runner, ledger: new DecisionLedger({ stateDir: root }), root, configDir: root }) }); undo.push(() => door.close()); // not-policy: look often in a scene
      const address = `127.0.0.1:${door.listen('127.0.0.1', 0)}`;
      const join1 = async (kind: 'lg' | 'ipad', rights: Partial<DeviceRights>) => {
        const news: LineNews[] = [], line = deviceLine({ address, kind, name: kind, news: (m) => news.push(m) }); undo.push(line.stop);
        const digits = await wait(() => news.find((m) => m.k === 'digits'), `the digits of ${kind}`); assert.ok(door.accept((digits as { digits: string }).digits, rights).ok); await wait(() => news.some((m) => m.k === 'welcome'), `the welcome of ${kind}`);
        const lists = () => news.flatMap((m) => m.k === 'work' ? [m.list] : []); return { line, news, lists, now: () => lists().at(-1) ?? [], ever: (words: string) => JSON.stringify(lists()).includes(words) };
      };
      const wall = await join1('lg', { shared: true, may: ['see'], titles: true, answers: true }), pad = await join1('ipad', { may: ['see', 'say'], titles: true, answers: true });
      guestsOn(root, '개소식 저녁');
      const says = async (text: string) => { const id = pad.line.say(text), ok = await wait(() => pad.news.find((m) => (m.k === 'ok' || m.k === 'no') && m.id === id), 'the sentence is taken'); assert.equal(ok.k, 'ok', `observed ${JSON.stringify(ok)}`); return (ok as { i?: string }).i!; };

      // A translation that never comes: the guest hears on his own screen that it goes on, the wall is not bothered; then it ends in kind words, and nobody writes on.
      const slow = await says('고마워요 를 영어로 옮겨 줘'); await wait(() => pad.now().find((w) => w.i === slow && w.result?.text === GUEST_NOTE), 'a word that it goes on');
      const over = await wait(() => pad.now().find((w) => w.i === slow && w.s === 'failed'), 'the end of the wish'); assert.equal(over.why, GUEST_TOO_LONG); assert.ok(!wall.ever(GUEST_NOTE), 'expected the word only where it was asked');
      await wait(() => writing === 0, 'every AI of the ended wish to be stopped');
      // One part is done, the other never comes: the picture stays, and the wish ends.
      time.end = 9_000; const both = await says('고래 그려 주고 고마워요 를 영어로 옮겨 줘'), half = await wait(() => pad.now().find((w) => w.i === both && w.s === 'done'), 'the end of the wish of two parts, shown with the part that is done');
      assert.ok(half.result?.svg, 'expected the finished picture on the screen'); const kept = store.get(both)!; assert.deepEqual(kept.seats.map((s) => s.status).sort(), ['done', 'failed'], `observed ${JSON.stringify(kept.seats)}`);
      assert.ok(readdirSync(drawingsFolder(root)).includes(`${kept.seats.find((s) => s.status === 'done')!.runId}.svg`), 'expected the finished picture to stay');
      // The next one is served as ever.
      time.end = 60_000; const next = await says('고래 그려 줘'); await wait(() => wall.now().some((w) => w.i === next && w.s === 'done' && w.result?.svg), 'the next picture on the wall');
      // A painting that goes on and on is ended too, and nothing of it comes afterwards.
      endless = true; time.end = 4_000; const long = await says('고래 그려 줘'); await wait(() => wall.now().some((w) => w.i === long && w.s === 'run' && w.result?.svg), 'a picture being painted');
      await wait(() => wall.now().some((w) => w.i === long && w.s === 'failed'), 'the end of the endless painting'); await wait(() => writing === 0, 'the painter to be stopped');
      const at = JSON.stringify(store.get(long)); await Bun.sleep(300); assert.equal(JSON.stringify(store.get(long)), at, 'expected no change after the end'); assert.equal(runner.written(long), undefined); // wait-reason: time for a late word, if there were one
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { for (const f of undo.reverse()) f(); if (oldConfig && oldSource) setElanousConfigDir(oldConfig, oldSource); else resetElanousConfigDir(); }
  },
}];
