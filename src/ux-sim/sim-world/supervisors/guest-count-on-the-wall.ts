import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { deviceLine, type LineNews } from '../../../device-door/device-line.js';
import { guestsOn, guestsOff } from '../../../device-door/guest-day.js';
import { readFileSync } from 'node:fs';
import { createHouseDevices } from '../../../device-door/house-devices.js';
import { registerGuestsCountCommands } from '../../../cli/guests-count-cli.js';
import { Command } from 'commander';
import { setElanousConfigDir, resetElanousConfigDir, getElanousConfigDir, getElanousConfigDirOverrideSource } from '../../../elanous-config-dir.js';
import { NexusEventBus } from '../../../nexus/api/event-bus.js';
import { startNexusHttpServer } from '../../../nexus/api/http-server.js';
import { createNexusState } from '../../../nexus/state/state.js';
import { TabRegistry } from '../../../nexus/state/tab-registry.js';
import { createServer } from 'node:net';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GUEST-COUNT-ON-THE-WALL', title: 'A person counts guests at the door',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'count'); mkdirSync(root, { recursive: true });
    const undo: (() => void)[] = [];
    const oldSource = getElanousConfigDirOverrideSource(), oldConfig = oldSource ? getElanousConfigDir() : undefined, oldUrl = process.env.ELANOUS_NEXUS_URL;
    setElanousConfigDir(root);
    try {
      const runner = new ExecRequestRunner({ root, store: new ExecRequestStore(root), callLLM: async () => { throw new Error('Unexpected model call'); } });
      const freePort = (): Promise<number> => new Promise((resolve) => { const server = createServer().listen(0, '127.0.0.1', () => { const p = (server.address() as { port: number }).port; server.close(() => resolve(p)); }); });
      const port = await freePort(), apiPort = await freePort();
      const house = createHouseDevices({ dir: root, root, runner: () => runner, ledger: new DecisionLedger({ stateDir: root }), federation: () => false, platform: 'darwin', network: async () => ({ id: 'home', address: '127.0.0.1' }), faces: () => 'home', port });
      const state = createNexusState({ nexusVersion: 'test', phase: 'test' }), eventBus = new NexusEventBus(); state.bus = eventBus;
      const server = startNexusHttpServer({ state, eventBus, registry: new TabRegistry(state), startPort: apiPort, portProbe: () => 'available', metaApi: { bearerToken: 'sim-owner', noAuth: false }, execRequests: runner, houseDevices: house }); undo.push(() => server.stop());
      const call = (path: string, body: unknown, token = 'sim-owner') => fetch(`${server.url}/v1/house-devices${path}`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
      assert.equal((await call('/door', { on: true })).status, 200, 'Expected open door; observed refusal');
      assert.equal((await call('/guest-count', { direction: 'in' }, 'not-owner')).status, 401, 'Expected unauthorized owner tap refused');
      writeFileSync(join(root, 'acp-token'), 'sim-owner'); process.env.ELANOUS_NEXUS_URL = server.url;
      const cli = async (direction: string) => { const program = new Command().exitOverride(); registerGuestsCountCommands(program); await program.parseAsync(['guests', direction], { from: 'user' }); };
      const address = `127.0.0.1:${port}`;
      const wait = async <T>(f: () => T | undefined, what: string): Promise<T> => { for (let i = 0; i < 300; i++) { const v = f(); if (v !== undefined) return v; await Bun.sleep(10); } throw new Error(`Expected ${what}; observed timeout`); }; // wait-reason: local encrypted device handshake
      const connect = async (kind: 'lg' | 'ipad', may: ('see' | 'say' | 'decide')[]) => {
        const news: LineNews[] = [], line = deviceLine({ address, kind, name: kind, news: (m) => news.push(m) }); undo.push(line.stop);
        const d = await wait(() => news.find((m) => m.k === 'digits'), 'join digits');
        assert.equal((await call('/accept', { digits: (d as { digits: string }).digits, may })).status, 200, 'Expected accepted device; observed rejection');
        await wait(() => news.find((m) => m.k === 'welcome'), 'welcome'); return { news, line };
      };
      const tv = await connect('lg', ['see', 'say']), pad = await connect('ipad', ['see', 'decide']);
      await Bun.sleep(100); // wait-reason: observe several idle looks
      assert.equal(tv.news.filter((m) => m.k === 'house').length, 0, 'Expected no number before a tap; observed a house message');
      const tap = async (d: typeof tv, k: string, id: string) => { d.line.send({ k, id }); return await wait(() => d.news.find((m) => (m.k === 'ok' || m.k === 'no') && m.id === id), `reply to ${id}`); };
      assert.equal((await tap(tv, 'guest-in', 'denied')).k, 'no', 'Expected see/say device refused; observed acceptance');
      const question = await wait(() => pad.news.flatMap((m) => m.k === 'work' ? m.list : []).find((w) => w.i === 'house-guest-count'), 'tablet count buttons');
      assert.deepEqual(question.can, ['yes', 'no'], 'Expected both tablet buttons');
      const press = async (yes: boolean) => { const id = pad.line.rule(question.i, question.stamp!, yes); const r = await wait(() => pad.news.find((m) => (m.k === 'ok' || m.k === 'no') && m.id === id), 'tablet button reply'); assert.equal(r.k, 'ok', 'Expected button accepted'); };
      await cli('in'); await cli('in'); await press(true);
      const beforeOut = performance.now(); await cli('out');

      for (const d of [tv, pad]) await wait(() => d.news.find((m) => m.k === 'house' && (m as unknown as { inside: number }).inside === 2), 'inside 2 on every screen');
      assert.ok(performance.now() - beforeOut < 1500, `Expected broadcast within one normal look (1500ms), observed ${performance.now() - beforeOut}ms`); // not-policy: production door look interval
      assert.equal((await tap(tv, 'guest-out', 'denied-again')).k, 'no', 'Expected see/say exit refused; observed acceptance');
      await press(false); await press(false);
      for (const d of [tv, pad]) await wait(() => d.news.find((m) => m.k === 'house' && (m as unknown as { inside: number }).inside === 0), 'inside 0 on every screen');
      const before = tv.news.length; await tap(pad, 'guest-out', 'below-zero');
      await wait(() => tv.news.slice(before).find((m) => m.k === 'house' && (m as unknown as { inside: number }).inside === 0), 'zero after an extra exit');
      guestsOn(root, 'first evening'); await cli('in'); await cli('in');
      for (const d of [tv, pad]) await wait(() => d.news.slice(before).find((m) => m.k === 'house' && (m as { inside: number }).inside === 2), 'first evening count of 2');
      guestsOff(root); guestsOn(root, 'second evening');
      const mark = tv.news.length;
      await Bun.sleep(1600); // wait-reason: a full normal door look after starting a new evening
      assert.equal(tv.news.slice(mark).filter((m) => m.k === 'house').length, 0, 'Expected no count in the new evening before a tap; observed a house message');
      await cli('in');
      const fresh = await wait(() => tv.news.slice(mark).find((m) => m.k === 'house'), 'first count of new evening');
      assert.equal((fresh as { inside: number }).inside, 1, 'Expected first arrival of new evening to yield 1; observed a different count');
      const stored = JSON.parse(readFileSync(join(root, 'device-door', 'guest-count.json'), 'utf8'));
      assert.deepEqual(Object.keys(stored).sort(), ['at', 'inside'], `Expected only count and time stored; observed ${JSON.stringify(stored)}`);
      return { ok: true };
    } catch (e) { return simWorldFailure(e instanceof Error ? e.message : String(e), String(e)); }
    finally { for (const close of undo.reverse()) close(); if (oldConfig && oldSource) setElanousConfigDir(oldConfig, oldSource); else resetElanousConfigDir(); if (oldUrl === undefined) delete process.env.ELANOUS_NEXUS_URL; else process.env.ELANOUS_NEXUS_URL = oldUrl; }
  },
}];
