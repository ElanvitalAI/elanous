import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { deviceLine, type LineNews } from '../../../device-door/device-line.js';
import { createDeviceList, doorKeys } from '../../../device-door/device-list.js';
import { createDeviceDoor } from '../../../device-door/door.js';
import { createElanousSources } from '../../../device-door/elanous-sources.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { nearTrial } from '../../../home/near.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-GREETS-WHO-COMES-NEAR', title: 'The door sends nearness to the entrance Apple TV',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'elan-greets'); mkdirSync(root, { recursive: true });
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
      const a: LineNews[] = [], b: LineNews[] = [];
      const first = deviceLine({ address, kind: 'appletv', name: '입구', news: (m) => a.push(m) }); undo.push(first.stop);
      const pair = async (news: LineNews[]) => { const d = await wait(() => news.find(m => m.k === 'digits'), 'pairing digits'); const result = door.accept(d.digits, { may: ['see', 'say'] }); assert.ok(result.ok, `Expected pairing accepted; observed ${JSON.stringify(result)}`); await wait(() => news.find(m => m.k === 'work'), 'initial work'); };
      await pair(a);
      const second = deviceLine({ address, kind: 'lg', name: '다른 화면', news: (m) => b.push(m) }); undo.push(second.stop); await pair(b);
      await wait(() => opens > 0 && stream, 'Hue stream opened');
      const count = (news: LineNews[]) => news.filter(m => (m as { k: string }).k === 'near').length;
      motion(); await wait(() => count(a) === 1, 'one near message on Apple TV');
      assert.equal(count(b), 0, `Expected no near message on other screen; observed ${count(b)}`);
      for (let i = 0; i < 5; i++) motion(); // not-policy: repeated events during the door cooldown
      await Bun.sleep(150); // wait-reason: let events traverse the encrypted line
      assert.equal(count(a), 1, `Expected one near message during cooldown; observed ${count(a)}`);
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
