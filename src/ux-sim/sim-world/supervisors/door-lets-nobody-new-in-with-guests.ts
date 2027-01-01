import assert from 'node:assert/strict';
import { join } from 'node:path';
import { deviceLine, type LineNews, type KeptKey } from '../../../device-door/device-line.js';
import { createServer } from 'node:net';
import { Command } from 'commander';
import { registerDeviceCommands } from '../../../cli/device-cli.js';
import { createHouseDevices } from '../../../device-door/house-devices.js';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { guestsOn, guestsOff } from '../../../device-door/guest-day.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DOOR-LETS-NOBODY-NEW-IN-WITH-GUESTS', title: 'Guest day closes the door to unknown devices',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'guest-door'); let now = 1_000_000; // not-policy: simulated clock origin
    const port = await new Promise<number>(resolve => { const server = createServer().listen(0, '127.0.0.1', () => { const n = (server.address() as { port: number }).port; server.close(() => resolve(n)); }); });
    const runner = new ExecRequestRunner({ root, store: new ExecRequestStore(root), graphs: async () => [], plan: async () => [] });
    const house = createHouseDevices({ dir: root, root, runner: () => runner, ledger: new DecisionLedger({ stateDir: root }), platform: 'darwin', federation: () => false, network: async () => ({ id: 'home', address: '127.0.0.1' }), port, now: () => now });
    const call = async (path: string, body?: unknown) => house.handle(new Request(`http://owner.invalid/v1/house-devices${path}`, body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }));
    const stops: (() => void)[] = [];
    try {
      assert.equal((await call('/door', { on: true })).status, 200, 'expected owner door open');
      const address = `127.0.0.1:${port}`;
      const state = async () => await (await call('')).json() as { waiting: unknown[] };
      const make = (kept?: KeptKey) => { const news: LineNews[] = []; const line = deviceLine({ address, kind: 'phone', name: 'Phone', ...(kept ? { kept } : {}), news: m => news.push(m) }); stops.push(line.stop); return { news, line }; };
      const wait = async <T>(get: () => T | undefined, what: string): Promise<T> => { for (let n = 0; n < 300; n++) { const v = get(); if (v) return v; await Bun.sleep(10); } throw new Error(`expected ${what}, observed timeout`); }; // wait-reason: asynchronous socket handshake
      const known = make();
      const digits = await wait(() => known.news.find(m => m.k === 'digits'), 'pairing digits before guest day');
      assert.equal((await call('/accept', { digits: digits.digits })).status, 200, 'expected initial device accepted');
      const key = await wait(() => known.news.find(m => m.k === 'keep'), 'device key');
      known.line.stop(); guestsOn(root, 'Guests');
      for (let i = 0; i < 6; i++) { // not-policy: six strangers exceed the waiting-list cap
        const stranger = make();
        const no = await wait(() => stranger.news.find((m): m is Extract<LineNews, { k: 'ok' | 'no' }> => m.k === 'no'), 'guest-day refusal');
        assert.equal(no.text, '지금은 새 기기를 받지 않습니다', `expected guest-day refusal, observed ${JSON.stringify(no)}`);
        const waiting = (await state()).waiting; assert.deepEqual(waiting, [], `expected empty waiting list, observed ${JSON.stringify(waiting)}`);
        stranger.line.stop();
      }
      const back = make(key.kept);
      await wait(() => back.news.find(m => m.k === 'welcome'), 'keyed welcome on guest day');
      assert.equal(back.news.some(m => m.k === 'digits'), false, `expected no approval request, observed ${JSON.stringify(back.news)}`);
      const lines: string[] = [], errors: string[] = [], cli = new Command();
      registerDeviceCommands(cli, { call: async (method, path, body) => { const r = await house.handle(new Request(`http://owner.invalid/v1/house-devices${path}`, { method, body: JSON.stringify(body) })); return { status: r.status, body: await r.json() as Record<string, unknown> }; }, out: x => lines.push(x), fail: x => errors.push(x) });
      await cli.parseAsync(['device', 'accept', '--now'], { from: 'user' });
      assert.deepEqual(errors, [], `expected CLI approval, observed ${JSON.stringify(errors)}`);
      assert.deepEqual(lines, ['One new device may connect within two minutes.']);
      const contenders = [make(), make()];
      await Promise.all(contenders.map(d => wait(() => d.news.find(m => m.k === 'digits' || m.k === 'no'), 'one pairing and one refusal')));
      const winners = contenders.filter(d => d.news.some(m => m.k === 'digits'));
      assert.equal(winners.length, 1, `expected one admission, observed ${JSON.stringify(contenders.map(d => d.news))}`);
      const losers = contenders.filter(d => d.news.some(m => m.k === 'no'));
      assert.equal(losers.length, 1, `expected one refusal, observed ${JSON.stringify(contenders.map(d => d.news))}`);
      assert.equal((await state()).waiting.length, 1, 'expected exactly one waiting device');
      const pair = winners[0]!.news.find(m => m.k === 'digits'); assert.ok(pair && pair.k === 'digits');
      assert.equal(pair.until, 1_120_000, `expected two-minute expiry, observed ${pair.until}`);
      assert.equal((await call('/accept', { digits: pair.digits })).status, 200, 'expected tablet accepted');
      await wait(() => winners[0]!.news.find(m => m.k === 'welcome'), 'tablet welcome');
      const again = make(); const refused = await wait(() => again.news.find((m): m is Extract<LineNews, { k: 'ok' | 'no' }> => m.k === 'no'), 'second refusal');
      assert.equal(refused.text, '지금은 새 기기를 받지 않습니다');
      const opened = await call('/accept', { now: true }); assert.equal(opened.status, 200, 'expected Settings admission');
      now += 120_000; // not-policy: advance exactly to the stated expiry
      const expired = make(); const no = await wait(() => expired.news.find((m): m is Extract<LineNews, { k: 'ok' | 'no' }> => m.k === 'no'), 'expiry refusal');
      assert.equal(no.text, '지금은 새 기기를 받지 않습니다');
      guestsOff(root); const normal = make(); await wait(() => normal.news.find(m => m.k === 'digits'), 'normal joining after guest day');
      return { ok: true };
    } catch (e) { return simWorldFailure(e instanceof Error ? e.stack ?? e.message : String(e)); }
    finally { for (const stop of stops) stop(); house.stop(); }
  },
}];
