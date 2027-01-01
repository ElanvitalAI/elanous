import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { createElanousSources } from '../../../device-door/elanous-sources.js';
import { installedGraphs } from '../../../exec-requests/planner.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { getElanousConfigDir, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { _setPushSubsPathForTest } from '../../../web-push/subscriptions.js';
import { deviceLine, type LineNews } from '../../../device-door/device-line.js';
import { createDeviceList, doorKeys } from '../../../device-door/device-list.js';
import { createDeviceDoor } from '../../../device-door/door.js';
import type { RawWork } from '../../../device-door/what-it-sees.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOST-CHOOSES-WHAT-A-SCREEN-SHOWS', title: 'Each screen has a place',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'places'), devices = createDeviceList(root), undo: (() => void)[] = [];
    const oldSource = getElanousConfigDirOverrideSource(), oldConfig = oldSource ? getElanousConfigDir() : undefined;
    let now = Date.now();
    const work: RawWork[] = []; let reads = 0;
    try {
      const wait = async <T>(f: () => T | undefined | false, expected: string): Promise<T> => { for (let n = 0; n < 600; n++) { const v = f(); if (v) return v; await Bun.sleep(10); } throw new Error(`expected ${expected}; observed no matching message`); }; // not-policy: simulation bound; wait-reason: socket messages arrive asynchronously
      // Real runner and store: make a drawing and words while two televisions are connected.
      const realRoot = join(root, 'real'); mkdirSync(realRoot, { recursive: true });
      setElanousConfigDir(realRoot); _setPushSubsPathForTest(join(realRoot, 'no-subscriptions.json'));
      const graphs = await installedGraphs(), store = new ExecRequestStore(realRoot), realDevices = createDeviceList(realRoot);
      let voice = 0;
      const runner = new ExecRequestRunner({ root: realRoot, store, graphs: async () => graphs, callLLM: async (prompt) => prompt.includes('맺는 사람') ? JSON.stringify({ answer: '함께 웃는 오늘에 잔을 듭니다' }) : prompt.includes('자료:') ? JSON.stringify({ answer: `따뜻한 웃음소리 ${++voice}` }) : ['yes', '푸른 고래', '<svg viewBox="0 0 160 90">', ...Array.from({ length: 12 }, (_, n) => `<circle cx="${10 + n * 11}" cy="45" r="6" fill="#789A83"/>`), '</svg>'].join('\n') }); // not-policy: enough shapes for a complete made-up picture
      const realDoor = createDeviceDoor({ keys: await doorKeys(realRoot), devices: realDevices, lookMs: 15, sources: createElanousSources({ runner, ledger: new DecisionLedger({ stateDir: realRoot }), root: realRoot, configDir: realRoot }) }); // not-policy: responsive local observation; wait-reason: runner and encrypted lines are asynchronous
      undo.push(() => realDoor.close());
      const realAddress = `127.0.0.1:${realDoor.listen('127.0.0.1', 0)}`;
      async function realConnect(name: string, kind: 'lg' | 'ipad') {
        const news: LineNews[] = [], line = deviceLine({ address: realAddress, name, kind, news: (m) => news.push(m) }); undo.push(line.stop);
        const digits = await wait(() => news.find((m) => m.k === 'digits'), `${name} pairing`);
        const accepted = realDoor.accept((digits as { digits: string }).digits, { may: ['see', 'say'], shared: kind === 'lg', titles: true, answers: true });
        assert.ok(accepted.ok, `expected ${name} accepted; observed ${JSON.stringify(accepted)}`);
        await wait(() => news.some((m) => m.k === 'welcome'), `${name} welcome`);
        return { line, news, id: (accepted as { id: string }).id, latest: () => news.filter((m) => m.k === 'work').at(-1) as Extract<LineNews, { k: 'work' }> | undefined };
      }
      const realDrawing = await realConnect('Real drawing screen', 'lg'), realWords = await realConnect('Real words screen', 'lg'), author = await realConnect('Real author', 'ipad');
      realDevices.set(realDrawing.id, { place: 'drawings' }); realDevices.set(realWords.id, { place: 'words' });
      const say = async (text: string) => { const id = author.line.say(text); const reply = await wait(() => author.news.find((m) => (m.k === 'ok' || m.k === 'no') && m.id === id), `accepted ${text}`); assert.equal(reply.k, 'ok', `expected accepted ${text}; observed ${JSON.stringify(reply)}`); return (reply as { i: string }).i; };
      const drawingId = await say('푸른 고래 그려 줘');
      await wait(() => realDrawing.latest()?.list.some((w) => w.i === drawingId && w.s === 'done' && w.result?.kind === 'poster'), 'finished real drawing');
      const wordsId = await say('모두를 위한 건배사 하나 해 주세요');
      await wait(() => realWords.latest()?.list.some((w) => w.i === wordsId && w.s === 'done' && w.result?.kind === 'list'), 'finished real toast');
      await wait(() => realDrawing.latest()?.list.some((w) => w.i === drawingId && w.s === 'done'), 'real drawing screen after toast');
      assert.deepEqual(realDrawing.latest()!.list.map((w) => [w.i, w.result?.kind]), [[drawingId, 'poster']], `C1 expected only the real drawing after toast; observed ${JSON.stringify(realDrawing.latest()?.list)}`);
      assert.ok(!realDrawing.news.filter((m) => m.k === 'work').some((m) => m.list.some((w) => w.i === wordsId)), `C1 expected no toast ever sent to drawing screen; observed ${JSON.stringify(realDrawing.news.filter((m) => m.k === 'work'))}`);
      assert.ok(store.list().some((w) => w.id === drawingId && w.status === 'done') && store.list().some((w) => w.id === wordsId && w.status === 'done'), `U1 expected both real jobs stored; observed ${JSON.stringify(store.list())}`);
      const door = createDeviceDoor({ keys: await doorKeys(root), devices, now: () => now, lookMs: 3_600_000, sources: { work: async () => { reads++; return work; }, asks: async () => [], start: async () => 'words', answer: async () => 'gone' } }); // not-policy: controlled simulation; wait-reason: manual looks isolate the next lookup
      undo.push(() => door.close()); const address = `127.0.0.1:${door.listen('127.0.0.1', 0)}`;
      async function connect(name: string, kind: 'lg' | 'ipad') {
        const news: LineNews[] = [], line = deviceLine({ address, name, kind, news: (m) => news.push(m) }); undo.push(line.stop);
        const digits = await wait(() => news.find((m) => m.k === 'digits'), `${name} digits`);
        const accepted = door.accept((digits as { digits: string }).digits, { may: ['see', 'say'], shared: kind === 'lg', titles: true, answers: true });
        assert.ok(accepted.ok, `expected accepted, observed ${JSON.stringify(accepted)}`);
        await wait(() => news.some((m) => m.k === 'welcome'), `${name} welcome`);
        return { line, news, id: (accepted as { id: string }).id, latest: () => news.filter((m) => m.k === 'work').at(-1) as Extract<LineNews, { k: 'work' }> | undefined };
      }
      const drawing = await connect('Drawing screen', 'lg'), words = await connect('Words screen', 'lg'), drinks = await connect('Drinks screen', 'lg'), tablet = await connect('Tablet', 'ipad');
      devices.set(drawing.id, { place: 'drawings' }); devices.set(words.id, { place: 'words' });
      await door.look();
      await wait(() => drawing.latest()?.list[0]?.i === 'place-drawings' && words.latest()?.list[0]?.i === 'place-words', 'connected screens await their separate work');
      assert.equal(work.length, 0, 'U1: expected no work before both role-assigned televisions are connected');
      work.push({ id: 'drawing', text: 'A drawing', picture: '<svg></svg>', status: 'done', start: 2, summary: '', seats: [] });
      await door.look();
      await wait(() => drawing.latest()?.list[0]?.i === 'drawing', 'drawing made while screens connected');
      work.push({ id: 'words', text: 'Some words', pair: ['hello', 'world'], status: 'done', start: 1, summary: '', seats: [] });
      await door.look();
      await wait(() => words.latest()?.list[0]?.i === 'words' && drinks.latest()?.list.some((w) => w.i === 'words'), 'words made while screens connected');
      assert.deepEqual(drinks.latest()!.list.map((w) => w.i).sort(), ['drawing', 'words'], 'E2: expected legacy screen to show both items');
      devices.set(drinks.id, { place: 'drinks' }); await door.look();
      await wait(() => drinks.latest()?.list[0]?.i === 'place-drinks', 'drink invitation');
      assert.deepEqual(drinks.latest()!.list.map((w) => w.name), ['마실 것을 부탁해 보세요'], 'expected drink invitation without unrelated work');
      assert.deepEqual(drawing.latest()!.list.map((w) => w.i), ['drawing'], 'C1: expected only drawing');
      assert.deepEqual([drawing.latest()!.list.map((w) => w.i), words.latest()!.list.map((w) => w.i)], [['drawing'], ['words']], 'U1: both connected televisions show their own newly made result');
      await door.look(); // settle the prior look before changing the place
      const beforeReads = reads, beforeMessages = drawing.news.filter((m) => m.k === 'work').length;
      devices.set(drawing.id, { place: 'words' });
      await door.look();
      await wait(() => drawing.news.filter((m) => m.k === 'work').length > beforeMessages, 'first screen message after one look');
      assert.equal(reads - beforeReads, 1, 'C2: expected exactly one lookup after changing place');
      assert.deepEqual((drawing.news.filter((m) => m.k === 'work')[beforeMessages] as Extract<LineNews, { k: 'work' }>).list.map((w) => w.i), ['words'], 'C2: first message on the next lookup reflects the new place');
      devices.set(drawing.id, { place: 'drawings' }); devices.said(tablet.id, 'own', 'words');
      await door.look();
      await wait(() => drawing.latest()?.list.length === 1 && drawing.latest()?.list[0]?.i === 'drawing', 'drawing place before named transfer');
      const id = tablet.line.say('show it on the Drawing screen');
      const reply = await wait(() => tablet.news.find((m) => (m.k === 'ok' || m.k === 'no') && m.id === id), 'named transfer reply');
      assert.equal(reply.k, 'ok', `E1: expected transfer accepted; observed ${JSON.stringify(reply)}`);
      await wait(() => drawing.latest()?.list[0]?.i === 'words' && drawing.latest()?.list[0]?.front, 'named result in front');
      now += 59_999; // not-policy: immediately before the existing one-minute display boundary
      work[1] = { ...work[1]!, pair: ['still here', 'world'] }; // forces a new actual screen message on this look
      await door.look();
      await wait(() => drawing.latest()?.list[0]?.result?.text === 'still here', 'named result on a fresh look just before expiry');
      assert.deepEqual(drawing.latest()!.list.map((w) => [w.i, !!w.front]), [['words', true], ['drawing', false]], 'E1: named result remains in front despite the drawings place until one minute');
      now += 1; // not-policy: reach the existing one-minute display boundary
      await door.look();
      await wait(() => drawing.latest()?.list.length === 1 && drawing.latest()?.list[0]?.i === 'drawing', 'named result expires');
      assert.deepEqual(drawing.latest()!.list.map((w) => w.i), ['drawing'], 'E1: expected drawing after one minute');
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { for (const f of undo.reverse()) f(); if (oldConfig && oldSource) setElanousConfigDir(oldConfig, oldSource); else resetElanousConfigDir(); _setPushSubsPathForTest(null); }
  },
}];
