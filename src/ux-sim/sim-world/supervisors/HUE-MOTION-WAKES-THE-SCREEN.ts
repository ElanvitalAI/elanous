import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { deviceLine, type LineNews } from '../../../device-door/device-line.js';
import { createDeviceList, doorKeys } from '../../../device-door/device-list.js';
import { createDeviceDoor } from '../../../device-door/door.js';
import { createElanousSources } from '../../../device-door/elanous-sources.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { GREETING, nearTrial } from '../../../home/near.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HUE-MOTION-WAKES-THE-SCREEN', title: 'A local Hue motion wakes only the named resting screen',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'hue-motion'); mkdirSync(root, { recursive: true });
    const undo: (() => void)[] = [];
    // wait-reason: encrypted local sockets and real runner news arrive asynchronously; not-policy: bounded deadline
    const wait = async <T>(find: () => T | undefined | false, expected: string, limit = 2000): Promise<T> => {
      const until = Date.now() + limit;
      while (Date.now() < until) { const result = find(); if (result) return result; await Bun.sleep(10); }
      throw new Error(`Expected ${expected}; observed timeout after ${limit}ms`);
    };
    try {
      let now = 1_000_000, opens = 0, stream: ReadableStreamDefaultController<Uint8Array> | undefined; // not-policy: simulated clock
      const encoder = new TextEncoder();
      nearTrial(root, { sensors: { sensor: '입구' }, now: () => now, open: async (signal) => {
        opens++;
        return new ReadableStream<Uint8Array>({ start(controller) { stream = controller; signal.addEventListener('abort', () => { try { controller.close(); } catch {} }, { once: true }); } });
      } }); undo.push(() => nearTrial(root));
      const motion = () => stream!.enqueue(encoder.encode('data: [{"type":"update","data":[{"type":"motion","id":"sensor","motion":{"motion":true,"motion_valid":true}}]}]\n\n'));
      const store = new ExecRequestStore(root);
      const runner = new ExecRequestRunner({ root, store, graphs: async () => [], plan: async () => await new Promise(() => {}) });
      const door = createDeviceDoor({ root, keys: await doorKeys(root), devices: createDeviceList(root), sources: createElanousSources({ runner, ledger: new DecisionLedger({ stateDir: root }), root, configDir: root }), lookMs: 20 }); // not-policy: local polling cadence
      undo.push(() => door.close());
      const address = `127.0.0.1:${door.listen('127.0.0.1', 0)}`;
      const page = () => {
        const p = new JSDOM('<nav></nav><main></main>', { url: 'http://tv.local', runScripts: 'outside-only' }); undo.push(() => p.window.close());
        for (const file of ['gallery.js', 'near.js', 'home.js']) p.window.eval(readFileSync(join(process.cwd(), 'apps/stage-devices/tv/home', file), 'utf8'));
        return p;
      };
      const entrance = page(), other = page(), a: LineNews[] = [], b: LineNews[] = [];
      const line = (name: string, news: LineNews[], p: JSDOM) => deviceLine({ address, kind: 'lg', name, news: (m) => { news.push(m); (p.window as any).HOME.take(m); } });
      const first = line('입구', a, entrance); undo.push(first.stop);
      const pair = async (news: LineNews[]) => { const d = await wait(() => news.find(m => m.k === 'digits'), 'pairing digits'); const result = door.accept(d.digits, { may: ['see', 'say'] }); assert.ok(result.ok, `Expected pairing accepted; observed ${JSON.stringify(result)}`); await wait(() => news.find(m => m.k === 'work'), 'initial work'); };
      await pair(a);
      const second = line('다른 화면', b, other); undo.push(second.stop); await pair(b);
      await wait(() => opens > 0 && stream, 'Hue stream opened');
      const count = (news: LineNews[]) => news.filter(m => (m as { k: string }).k === 'near').length;
      const el = entrance.window.document.querySelector('.near') as HTMLElement, otherEl = other.window.document.querySelector('.near') as HTMLElement;
      const start = Date.now(); motion(); await wait(() => count(a) === 1, 'one greeting on entrance');
      assert.ok(Date.now() - start < 2000, `Expected greeting within 2000ms; observed ${Date.now() - start}ms`); // not-policy: contract deadline
      assert.equal(el.textContent, GREETING, `Expected greeting and example; observed ${JSON.stringify(el.textContent)}`);
      assert.equal(el.hidden, false, `Expected entrance greeting visible; observed hidden=${el.hidden}`);
      assert.equal(count(b), 0, `Expected no greeting on other screen; observed ${count(b)}`);
      assert.equal(otherEl.hidden, true, `Expected other screen unchanged; observed hidden=${otherEl.hidden}`);
      for (let i = 0; i < 5; i++) motion(); // not-policy: repeated motions in one minute
      await Bun.sleep(150); // wait-reason: let duplicate events traverse the real encrypted line
      assert.equal(count(a), 1, `Expected one greeting during a minute; observed ${count(a)}`);
      const beforeBreakA = a.length, beforeBreakB = b.length;
      stream!.close(); await wait(() => opens >= 2, 'bridge stream reopened', 2500); // not-policy: retry deadline
      assert.deepEqual(a.slice(beforeBreakA), [], `Expected no visible bridge failure on entrance; observed ${JSON.stringify(a.slice(beforeBreakA))}`);
      assert.deepEqual(b.slice(beforeBreakB), [], `Expected no visible bridge failure on other screen; observed ${JSON.stringify(b.slice(beforeBreakB))}`);
      assert.equal(count(a), 1, `Expected no stream-failure message on entrance; observed ${count(a)} greetings`);
      assert.equal(count(b), 0, `Expected no stream-failure message on other screen; observed ${count(b)} greetings`);
      now += 61_000; motion(); await wait(() => count(a) === 2, 'greeting after reconnect'); // not-policy: advance beyond cooldown
      const work = first.say('작업 하나 해 주세요'); await wait(() => a.find(m => m.k === 'ok' && m.id === work), 'work accepted');
      await wait(() => a.some(m => m.k === 'work' && m.list.some(w => w.s === 'run' || w.s === 'wait')), 'running work visible');
      now += 61_000; const before = count(a); motion(); await Bun.sleep(150); // not-policy: advance beyond cooldown; wait-reason: event delivery
      assert.equal(count(a), before, `Expected no greeting during work; observed ${count(a) - before} new greetings`);
      assert.equal(count(b), 0, `Expected other screen never greets; observed ${count(b)}`);
      return { ok: true };
    } catch (e) { return simWorldFailure(`Expected motion greeting contract; observed ${e instanceof Error ? e.stack ?? e.message : String(e)}`); }
    finally { for (const stop of undo.reverse()) stop(); }
  },
}];
