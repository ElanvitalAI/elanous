import assert from 'node:assert/strict';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { generateDaemonKeyPair } from '../../../relay/channel.js';
import { createDeviceList } from '../../../device-door/device-list.js';
import { deviceLine, type LineNews } from '../../../device-door/device-line.js';
import { createDeviceDoor } from '../../../device-door/door.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOST-WELCOMES-ON-ALL-SCREENS', title: 'The host greets connected screens',
  async run(ctx) {
    let now = 1000, starts = 0; // not-policy: simulated clock
    const root = join(ctx.universeRoot, 'house');
    const door = createDeviceDoor({ keys: await generateDaemonKeyPair(), devices: createDeviceList(root), root, now: () => now, lookMs: 20, sources: {
      work: async () => [], asks: async () => [], start: async () => { starts++; return 'work'; }, answer: async () => 'done',
    } });
    const stop: (() => void)[] = [];
    const wait = async <T>(f: () => T | undefined, what: string): Promise<T> => {
      for (let n = 0; n < 300; n++) { const v = f(); if (v !== undefined) return v; await Bun.sleep(10); } // wait-reason: local socket delivery
      throw new Error(`Expected ${what}; observed timeout`);
    };
    try {
      const address = `127.0.0.1:${door.listen('127.0.0.1', 0)}`;
      const joinDevice = async (may: ('see' | 'say')[], kind: 'lg' | 'ipad') => {
        const news: LineNews[] = [], line = deviceLine({ address, kind, name: kind, news: m => news.push(m) }); stop.push(line.stop);
        const raw = news as unknown as Record<string, unknown>[];
        const digits = await wait(() => raw.find(m => m.k === 'digits'), 'join digits');
        assert.equal(door.accept(String(digits.digits), { may, titles: true, answers: true }).ok, true);
        await wait(() => raw.find(m => m.k === 'welcome'), 'welcome');
        return { line, raw };
      };
      const phone = await joinDevice(['say'], 'ipad'), tv = await joinDevice(['see'], 'lg'), tablet = await joinDevice(['see'], 'ipad');
      // Real TV page and scripts, with only its clock and network outside the page faked.
      const page = new JSDOM('<nav></nav><main></main>', { url: 'http://tv.local/', runScripts: 'outside-only' });
      stop.push(() => page.window.close());
      const w = page.window as unknown as { eval(code: string): void; setTimeout: (f: () => void, ms: number) => number; clearTimeout: (id: number) => void; HOME: { take(m: unknown): void }; document: Document };
      let clock = 0, next = 0; const timers = new Map<number, { at: number; run: () => void }>();
      w.setTimeout = (run, ms) => { const id = ++next; timers.set(id, { at: clock + ms, run }); return id; };
      w.clearTimeout = id => { timers.delete(id); };
      const advance = (ms: number) => { clock += ms; for (const [id, t] of timers) if (t.at <= clock) { timers.delete(id); t.run(); } };
      for (const file of ['gallery.js', 'near.js', 'home.js']) w.eval(ctx.readProduct(`apps/stage-devices/tv/home/${file}`));
      const greeting = () => w.document.querySelector('.near') as HTMLElement;
      const deliver = (m: Record<string, unknown>) => w.HOME.take(m);
      const send = async (d: typeof phone, id: string) => {
        assert.equal(d.line.send({ k: 'greet', id }), true, 'Expected greet sent; observed disconnected line');
        return wait(() => d.raw.find(m => m.id === id && (m.k === 'ok' || m.k === 'no')), `answer to ${id}`);
      };
      assert.equal((await send(tablet, 'denied')).k, 'no', 'Expected view-only refusal');
      assert.equal((await send(phone, 'first')).k, 'ok', 'Expected speak-authorized success');
      for (const d of [tv, tablet]) assert.deepEqual(await wait(() => d.raw.find(m => m.k === 'near'), 'near greeting'), { k: 'near', text: '어서 오세요' });
      deliver(tv.raw.find(m => m.k === 'near')!);
      assert.equal(greeting().textContent, '어서 오세요', 'Expected idle greeting text');
      assert.equal(greeting().hidden, false, 'Expected idle greeting visible');
      assert.equal(greeting().classList.contains('near-busy'), false, 'Expected idle full greeting');
      advance(19_999); // not-policy: one millisecond before the twenty-second boundary
      assert.equal(greeting().hidden, false, 'Expected greeting until twenty seconds');
      advance(1); assert.equal(greeting().hidden, true, 'Expected rest at twenty seconds');
      deliver({ k: 'work', list: [{ i: 'w1', name: 'Working', s: 'run' }] });
      const main = w.document.querySelector('main')!, before = main.innerHTML;
      deliver(tablet.raw.find(m => m.k === 'near')!);
      assert.equal(greeting().textContent, '어서 오세요', 'Expected busy greeting text');
      assert.equal(greeting().classList.contains('near-busy'), true, 'Expected small busy greeting');
      assert.equal(main.innerHTML, before, 'Expected work view unchanged by greeting');
      advance(20_000); assert.equal(greeting().hidden, true, 'Expected busy greeting to expire');
      assert.equal(main.innerHTML, before, 'Expected work retained after expiry');
      assert.equal((await send(phone, 'repeat')).k, 'ok');
      await Bun.sleep(50); // wait-reason: allow unexpected socket messages to arrive
      for (const d of [tv, tablet]) assert.equal(d.raw.filter(m => m.k === 'near').length, 1, 'Expected one greeting inside cooldown');
      const late = await joinDevice(['see'], 'lg');
      await Bun.sleep(50); // wait-reason: allow an incorrect replay to arrive
      assert.equal(late.raw.filter(m => m.k === 'near').length, 0, 'Expected no replay for late screen');
      now += 10_000; // not-policy: exact cooldown boundary
      assert.equal((await send(phone, 'boundary')).k, 'ok');
      await wait(() => late.raw.find(m => m.k === 'near'), 'greeting at cooldown boundary');
      assert.equal(starts, 0, 'Expected no request starts');
      ctx.recorder.event('greet.door', { delivered: 2, refused: true });
      return { ok: true };
    } catch (error) { return simWorldFailure('door greeting evidence failed', String(error)); }
    finally { for (const f of stop.reverse()) f(); door.close(); }
  },
}];
