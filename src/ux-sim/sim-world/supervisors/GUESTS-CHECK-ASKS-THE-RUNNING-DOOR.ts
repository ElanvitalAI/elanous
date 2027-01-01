import assert from 'node:assert/strict';
import { installedGraphs } from '../../../exec-requests/planner.js';
import { mkdirSync, writeFileSync, readdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { createServer } from 'node:net';
import { Command } from 'commander';
import { observeGuestDoor, registerGuestsCheckCommands } from '../../../cli/guests-check-cli.js';
import { setElanousConfigDir, resetElanousConfigDir, getElanousConfigDir, getElanousConfigDirOverrideSource } from '../../../elanous-config-dir.js';
import { canDoFile, HOME_GRAPHS } from '../../../device-door/can-do.js';
import { deviceLine, type LineNews } from '../../../device-door/device-line.js';
import { createHouseDevices } from '../../../device-door/house-devices.js';
import { type ReadyDeps } from '../../../device-door/ready-check.js';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { NexusEventBus } from '../../../nexus/api/event-bus.js';
import { startNexusHttpServer } from '../../../nexus/api/http-server.js';
import { createNexusState } from '../../../nexus/state/state.js';
import { TabRegistry } from '../../../nexus/state/tab-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GUESTS-CHECK-ASKS-THE-RUNNING-DOOR', title: 'Ask the running door without changing it',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'door-check'); mkdirSync(dirname(canDoFile(root)), { recursive: true });
    writeFileSync(canDoFile(root), JSON.stringify({ guests: false, ko: ['커피', '가게 한 줄', '그림', '방명록'], en: ['coffee'] }), { mode: 0o600 });
    writeFileSync(join(root, 'acp-token'), 'sim-owner');
    const oldSource = getElanousConfigDirOverrideSource(), oldConfig = oldSource ? getElanousConfigDir() : undefined, oldUrl = process.env.ELANOUS_NEXUS_URL;
    setElanousConfigDir(root);
    const undo: (() => void)[] = [];
    try {
      let clock = Date.now(), coffee = true;
      const runner = new ExecRequestRunner({ root, store: new ExecRequestStore(root), callLLM: async () => { throw new Error('Unexpected guest request'); } });
      const freePort = (): Promise<number> => new Promise((resolve) => { const s = createServer().listen(0, '127.0.0.1', () => { const p = (s.address() as { port: number }).port; s.close(() => resolve(p)); }); });
      const port = await freePort(), apiPort = await freePort();
      const house = createHouseDevices({ dir: root, root, runner: () => runner, ledger: new DecisionLedger({ stateDir: root }), federation: () => false, platform: 'darwin', network: async () => ({ id: 'home', address: '127.0.0.1' }), faces: () => 'home', port, now: () => clock, announce: () => () => {} });
      const state = createNexusState({ nexusVersion: 'test', phase: 'test' }), eventBus = new NexusEventBus(); state.bus = eventBus;
      const server = startNexusHttpServer({ state, eventBus, registry: new TabRegistry(state), startPort: apiPort, portProbe: () => 'available', metaApi: { bearerToken: 'sim-owner', noAuth: false }, execRequests: runner, houseDevices: house }); undo.push(() => server.stop());
      process.env.ELANOUS_NEXUS_URL = server.url;
      const request = (path: string, body: unknown) => fetch(`${server.url}/v1/house-devices${path}`, { method: 'POST', headers: { authorization: 'Bearer sim-owner' }, body: JSON.stringify(body) });
      const deps: ReadyDeps = { root, door: observeGuestDoor, graphs: async () => [...await installedGraphs(), ...(coffee ? [{ id: 'coffee', title: 'coffee', path: '' }] : [])], ai: async () => 'ready', internet: async () => true, power: async () => ({ ac: true, awake: true }), disk: async () => 2 * 1024 ** 3 };
      const run = async () => { const lines: string[] = []; let code = -1; const p = new Command(); registerGuestsCheckCommands(p, deps, (s) => lines.push(s), (n) => { code = n; }); await p.parseAsync(['guests', 'check'], { from: 'user' }); return { lines, code }; };
      const snapshot = (path: string): string[] => readdirSync(path, { withFileTypes: true }).sort((a,b) => a.name.localeCompare(b.name)).flatMap((d) => { const p = join(path, d.name); return d.isDirectory() ? snapshot(p) : [`${p.slice(root.length)}:${readFileSync(p).toString('base64')}`]; });
      const before = snapshot(root), closed = await run(), after = snapshot(root);
      assert.equal(closed.code, 1, `Expected closed door exit 1; observed ${JSON.stringify(closed)}`);
      assert.equal((await observeGuestDoor()).open, false, 'Expected switch-off door still closed; observed open');
      assert.deepEqual(after, before, `Expected no file changes; observed before ${JSON.stringify(before)} after ${JSON.stringify(after)}`);
      assert.equal((await request('/door', { on: true })).status, 200, 'Expected door open; observed refusal');
      const wait = async <T>(f: () => T | undefined, what: string): Promise<T> => { for (let i = 0; i < 600; i++) { const v = f(); if (v !== undefined) return v; await Bun.sleep(10); } throw new Error(`Expected ${what}; observed timeout`); };
      const connect = async (kind: 'lg' | 'ipad', name: string) => {
        const news: LineNews[] = [], line = deviceLine({ address: `127.0.0.1:${port}`, kind, name, news: (m) => news.push(m) }); undo.push(line.stop);
        let digits: LineNews; try { digits = await wait(() => news.find((m) => m.k === 'digits'), `${name} join digits`); } catch { throw new Error(`Expected ${name} digits; observed ${JSON.stringify(news)} door ${JSON.stringify(await observeGuestDoor())}`); }
        assert.equal((await request('/accept', { digits: (digits as { digits: string }).digits, may: ['see'] })).status, 200, `Expected ${name} accepted; observed refusal`);
        await wait(() => news.find((m) => m.k === 'welcome'), `${name} welcome`); return line;
      };
      const first = await connect('lg', '첫째'), second = await connect('ipad', '둘째');
      writeFileSync(canDoFile(root), JSON.stringify({ guests: true, graphs: HOME_GRAPHS, ko: ['커피', '가게 한 줄', '그림', '방명록'], en: ['coffee'] }), { mode: 0o600 });
      const good = await run(); assert.equal(good.code, 0, `Expected all green exit 0; observed ${JSON.stringify(good)}`); assert.ok(good.lines.every((l) => l.startsWith('🟢')), `Expected all green; observed ${JSON.stringify(good.lines)}`);
      coffee = false; const missing = await run(); const red = missing.lines.filter((l) => !l.startsWith('🟢')); assert.equal(missing.code, 1, `Expected missing coffee exit 1; observed ${JSON.stringify(missing)}`); assert.equal(red.length, 1, `Expected one missing coffee line; observed ${JSON.stringify(red)}`); assert.match(red[0]!, /커피.*coffee/u, `Expected coffee graph named; observed ${red[0]}`); coffee = true;
      second.stop();
      let seen = await observeGuestDoor();
      for (let i = 0; i < 300 && seen.devices.find((d) => d.name === '둘째')?.connected !== false; i++) { await Bun.sleep(10); seen = await observeGuestDoor(); }
      assert.equal(seen.devices.find((d) => d.name === '둘째')?.connected, false, `Expected second disconnected; observed ${JSON.stringify(seen)}`);
      clock += 46_000;
      const quiet = await run(); assert.equal(quiet.code, 1, `Expected disconnected and quiet exit 1; observed ${JSON.stringify(quiet)}`);
      assert.ok(quiet.lines.some((l) => l.startsWith('고칠 것:') && l.includes('첫째') && l.includes('대답이 없음')), `Expected first quiet; observed ${JSON.stringify(quiet.lines)}`);
      assert.ok(quiet.lines.some((l) => l.startsWith('고칠 것:') && l.includes('둘째') && l.includes('연결되지 않음')), `Expected second disconnected; observed ${JSON.stringify(quiet.lines)}`);
      first.stop();
      process.env.ELANOUS_NEXUS_URL = `http://127.0.0.1:${await freePort()}`;
      const offline = await run(); assert.equal(offline.code, 1, `Expected offline exit 1; observed ${JSON.stringify(offline)}`);
      for (const name of ['door', '첫째', '둘째']) assert.ok(offline.lines.some((l) => l.startsWith('고칠 것:') && l.includes(name) && l.includes('Elanous가 대답하지 않음') && l.includes('시작')), `Expected ${name} offline and start advice; observed ${JSON.stringify(offline.lines)}`);
      const slow = Bun.serve({ port: 0, hostname: '127.0.0.1', async fetch() { await Bun.sleep(4000); return Response.json({ open: true, devices: [] }); } }); undo.push(() => slow.stop(true));
      process.env.ELANOUS_NEXUS_URL = `http://127.0.0.1:${slow.port}`;
      const start = performance.now(), timed = await run(), elapsed = performance.now() - start;
      assert.ok(elapsed < 3900, `Expected timeout before slow reply; observed ${elapsed}ms`);
      assert.equal(timed.code, 1, `Expected timeout exit 1; observed ${JSON.stringify(timed)}`);
      for (const name of ['door', '첫째', '둘째']) assert.ok(timed.lines.some((l) => l.startsWith('고칠 것:') && l.includes(name) && l.includes('Elanous가 대답하지 않음')), `Expected ${name} timeout not green; observed ${JSON.stringify(timed.lines)}`);
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { for (const close of undo.reverse()) close(); if (oldConfig && oldSource) setElanousConfigDir(oldConfig, oldSource); else resetElanousConfigDir(); if (oldUrl === undefined) delete process.env.ELANOUS_NEXUS_URL; else process.env.ELANOUS_NEXUS_URL = oldUrl; }
  },
}];
