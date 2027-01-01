import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { deviceLine, type LineNews } from '../../../device-door/device-line.js';
import { createDeviceList, doorKeys } from '../../../device-door/device-list.js';
import { createDeviceDoor } from '../../../device-door/door.js';
import { createElanousSources } from '../../../device-door/elanous-sources.js';
import { setTakenDown } from '../../../device-door/taken-down.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { installedGraphs } from '../../../exec-requests/planner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TV-IDLE-RAISES-GUEST-LINES',
  title: 'The entrance door cycles eligible guest-book lines',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'book-lines'); mkdirSync(root, { recursive: true });
    const store = new ExecRequestStore(root);
    const fixtures = [['First', 'Ada'], ['Second', 'Bo'], ['Third', 'Cy'], ['Fourth', 'Dee'], ['Fifth', 'Eve']] as const;
    const graphs = await installedGraphs();
    const runner = new ExecRequestRunner({ root, store, graphs: async () => graphs, callLLM: async (prompt) => {
      const fixture = fixtures.find(([line]) => prompt.includes(line));
      if (!fixture) throw new Error('Unexpected guest-book model prompt');
      return JSON.stringify({ outcome: 'ok', verdict: 'yes', line: fixture[0], guest: fixture[1] });
    } });
    const door = createDeviceDoor({ root, keys: await doorKeys(root), devices: createDeviceList(root), sources: createElanousSources({ runner, ledger: new DecisionLedger({ stateDir: root }), root, configDir: root }) });
    const news: LineNews[] = [];
    const page = new JSDOM('<nav></nav><main></main>', { url: 'http://tv.local', runScripts: 'outside-only' });
    const screen = page.window as unknown as any; let now = 0; const ticks: Array<() => void> = [];
    screen.Date.now = () => now; screen.setInterval = (fn: () => void) => { ticks.push(fn); return ticks.length; };
    for (const file of ['gallery.js', 'book.js', 'home.js']) screen.eval(readFileSync(join(process.cwd(), 'apps/stage-devices/tv/home', file), 'utf8'));
    const line = deviceLine({ address: `127.0.0.1:${door.listen('127.0.0.1', 0)}`, kind: 'lg', name: 'Entrance', news: (m) => { news.push(m); if (m.k === 'welcome') { screen.HOME.may = m.may; screen.HOME.place = m.place; screen.HOME.draw(); } else if (m.k === 'work' || (m as { k: string }).k === 'book-lines') screen.HOME.take(m); } });
    screen.HOME.answer = (m: { e: string; after: string; token: number }) => { if (m.e === 'book-lines') line.send({ k: m.e, after: m.after, token: m.token }); };
    const advance = (ms: number) => { now += ms; for (const tick of ticks) tick(); };
    // source: 내부 문서 `SIMKIT` — bound the wait for the real local device connection.
    const wait = async <T>(find: () => T | undefined | false): Promise<T> => { for (let n = 0; n < 600; n++) { const value = find(); if (value) return value; await Bun.sleep(10); } throw new Error('Expected a response from the entrance door; observed timeout'); }; // wait-reason: the encrypted device connection and local socket answer asynchronously
    try {
      const digits = await wait(() => news.find((m) => m.k === 'digits'));
      const accepted = door.accept((digits as { digits: string }).digits, { may: ['see'], titles: true, answers: true }); assert.ok(accepted.ok);
      const devices = createDeviceList(root); assert.ok(devices.set(accepted.id, { place: 'words' }));
      await wait(() => news.find((m) => m.k === 'welcome'));
      await wait(() => news.find((m) => m.k === 'welcome' && m.place === 'words'));
      assert.equal(screen.HOME.place, 'words', 'Expected the host selection to reach the screen');
      const ids: string[] = [];
      for (const [words, name] of fixtures) {
        const w = runner.submit(`Please write ${words} in the guest book. ${name}`, undefined, 'device'); ids.push(w.id);
        const done = await wait(() => { const result = store.get(w.id); return result?.status === 'done' || result?.status === 'failed' ? result : undefined; });
        assert.equal(done.status, 'done', `Expected guest-book wish to complete; observed ${JSON.stringify(done)}`);
        assert.equal(done.summary, `${words} (${name})`);
      }
      let after = '';
      const observed: string[] = [];
      // source: 내부 문서 `SIMKIT` — five fixtures and one wrap demonstrate the door's order.
      for (let token = 0; token < 6; token++) {
        assert.ok(line.send({ k: 'book-lines', token, after }), 'Expected request to reach door; observed disconnected line');
        const response = await wait(() => news.find((m) => (m as unknown as { k: string; token?: number }).k === 'book-lines' && (m as unknown as { token?: number }).token === token)) as unknown as { item: { id: string; text: string } | null };
        assert.ok(response.item, 'Expected an eligible line; observed empty response');
        after = response.item.id; observed.push(response.item.text);
      }
      assert.equal(new Set(observed.slice(0, 5)).size, 5, `Expected five distinct lines; observed ${JSON.stringify(observed)}`);
      assert.equal(observed[5], observed[0], `Expected the first line after one round; observed ${JSON.stringify(observed)}`);
      // source: src/device-door/gallery.ts — the screen waits for its idle minute.
      advance(60000);
      const readScreen = () => screen.document.querySelector('.book-line')?.textContent as string | undefined;
      await wait(() => readScreen());
      const shown: string[] = [readScreen()!];
      // source: 내부 문서 `SIMKIT` — six turns include the invitation and all five fixtures.
      for (let turn = 1; turn < 6; turn++) {
        const count = news.length; advance(9999); assert.equal(readScreen(), shown.at(-1), `Expected a still line before ten seconds; observed ${readScreen()}`);
        advance(1);
        if (turn !== 4) await wait(() => news.slice(count).find((m) => (m as { k: string }).k === 'book-lines'));
        shown.push(readScreen()!);
      }
      assert.equal(shown[4], '방명록에 한마디 남겨 보세요', `Expected fifth-turn invitation; observed ${JSON.stringify(shown)}`);
      assert.deepEqual(new Set(shown.filter((_, i) => i !== 4)), new Set(['First (Ada)', 'Second (Bo)', 'Third (Cy)', 'Fourth (Dee)', 'Fifth (Eve)']), `Expected all five lines on screen; observed ${JSON.stringify(shown)}`);
      advance(10000); await wait(() => readScreen() === shown[0]);
      const wish = store.create('New wish', undefined, 'device');
      await wait(() => !readScreen());
      assert.equal(readScreen(), undefined, `Expected new wish to take over; observed ${readScreen()}`);
      assert.ok(screen.document.querySelector('main .w li'), `Expected active work to be visible; observed ${screen.document.querySelector('main').textContent}`);
      store.save({ ...wish, status: 'failed' });
      setTakenDown(root, ids[0]!, true);
      assert.ok(line.send({ k: 'book-lines', token: 106, after: '' }));
      const hidden = await wait(() => news.find((m) => (m as unknown as { k: string; token?: number }).k === 'book-lines' && (m as unknown as { token?: number }).token === 106)) as unknown as { item: { id: string } | null };
      assert.notEqual(hidden.item?.id, ids[0], 'Expected a removed line to stay hidden');
      for (const id of ids) setTakenDown(root, id, true);
      await wait(() => news.some((m) => m.k === 'work' && m.busy === false));
      advance(60000); await wait(() => readScreen() === '방명록에 한마디 남겨 보세요');
      assert.equal(readScreen(), '방명록에 한마디 남겨 보세요', 'Expected an invitation for an empty book');
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { page.window.close(); line.stop(); door.close(); }
  },
}];
