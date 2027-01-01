import assert from 'node:assert/strict';
import { installedGraphs } from '../../../exec-requests/planner.js';
import { mkdirSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { deviceLine, type LineNews } from '../../../device-door/device-line.js';
import { deviceListLine } from '../../../device-door/lost-screens.js';
import { createHouseDevices } from '../../../device-door/house-devices.js';
import { checkReady } from '../../../device-door/ready-check.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { getElanousConfigDir, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { _setPushSubsPathForTest } from '../../../web-push/subscriptions.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PAD-TELLS-ITS-CHARGE-AND-LOCK',
  title: 'A tablet tells its host its charge and whether it is locked to the app',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'tablet-condition'); mkdirSync(root, { recursive: true });
    const oldSource = getElanousConfigDirOverrideSource(), oldConfig = oldSource ? getElanousConfigDir() : undefined;
    setElanousConfigDir(root); _setPushSubsPathForTest(join(root, 'no-subscriptions.json'));
    const undo: (() => void)[] = [];
    let notices: string[] = [];
    try {
      const wait = async <T>(find: () => T | undefined, what: string): Promise<T> => {
        for (let n = 0; n < 600; n++) { const result = find(); if (result !== undefined) return result; await Bun.sleep(10); }
        throw new Error(`Expected ${what}; observed timeout`);
      }; // wait-reason: real socket and encrypted messages complete asynchronously
      const port = await new Promise<number>((resolve) => { const socket = createServer().listen(0, '127.0.0.1', () => { const number = (socket.address() as { port: number }).port; socket.close(() => resolve(number)); }); });
      const runner = new ExecRequestRunner({ root, store: new ExecRequestStore(root), graphs: async () => [], callLLM: async () => 'ready' });
      const house = createHouseDevices({ dir: root, root, runner: () => runner, ledger: new DecisionLedger({ stateDir: root }), platform: 'darwin', federation: () => false, network: async () => ({ id: 'home', address: '127.0.0.1' }), port, announce: () => () => {}, notifyCondition: (text) => notices.push(text) });
      undo.push(house.stop);
      const call = async (path: string, body?: unknown) => {
        const response = await house.handle(new Request(`http://owner.invalid/v1/house-devices${path}`, body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }));
        return { status: response.status, body: await response.json() as Record<string, any> };
      };
      const opened = await call('/door', { on: true }); assert.equal(opened.status, 200, `Expected open door; observed ${JSON.stringify(opened)}`);
      const joinDevice = async (name: string, kind: 'ipad' | 'lg') => {
        const news: LineNews[] = [], pongs: unknown[] = [];
        const line = deviceLine({ address: `127.0.0.1:${port}`, kind, name, news: (m) => news.push(m), pong: (t) => pongs.push(t) }); undo.push(line.stop);
        const digits = await wait(() => news.find((m) => m.k === 'digits'), `${name} join digits`);
        assert.equal(digits.k, 'digits', `Expected digits; observed ${JSON.stringify(digits)}`);
        const accepted = await call('/accept', { digits: digits.digits }); assert.equal(accepted.status, 200, `Expected ${name} accepted; observed ${JSON.stringify(accepted)}`);
        await wait(() => news.find((m) => m.k === 'welcome'), `${name} welcome`);
        return { line, news, pongs, id: accepted.body.id as string };
      };
      const pad = await joinDevice('Tablet', 'ipad'), silent = await joinDevice('Silent tablet', 'ipad');
      const send = async (who: typeof pad, t: number, condition?: unknown) => {
        assert.equal(who.line.send({ k: 'ping', t, ...(condition === undefined ? {} : { condition }) }), true, `Expected ping ${t} sent; observed closed line`);
        await wait(() => who.pongs.includes(t) ? true : undefined, `pong ${t}`);
      };
      const list = async () => (await call('')).body.devices as Array<{ id: string; name: string; kind: string; may: string[]; titles: boolean; answers: boolean; lastSeen: string; condition?: { charge?: number; charging?: boolean; locked?: boolean } }>;
      await send(silent, 1); // not-policy: distinct sample message id
      let devices = await list();
      assert.equal(devices.find((d) => d.id === silent.id)?.condition, undefined, `Expected silent device without condition; observed ${JSON.stringify(devices)}`);
      await send(pad, 2, { charge: 19, charging: true, locked: false }); // not-policy: sample timestamp and low battery
      assert.deepEqual(notices, [], `Expected no host line when charging; observed ${JSON.stringify(notices)}`);
      // The socket callback can append after the empty-array assertion; do not retain its narrowing.
      notices = notices as string[];
      devices = await list(); let tablet = devices.find((d) => d.id === pad.id)!;
      assert.deepEqual(tablet.condition, { charge: 19, charging: true, locked: false }, `Expected tablet charge and unlocked state; observed ${JSON.stringify(tablet)}`);
      const formatted = deviceListLine(tablet); assert.ok(formatted.includes('19%') && formatted.includes('not locked to app'), `Expected charge and unlocked state in list; observed ${formatted}`);
      const readiness = (await call('/readiness')).body as { open: boolean; devices: Array<{ id: string; name: string; connected: boolean; condition?: typeof tablet.condition }> };
      const ready = await checkReady({ root, door: async () => readiness, graphs: installedGraphs, ai: async () => 'ready', internet: async () => true, power: async () => ({ ac: true, awake: true }), disk: async () => 2 ** 31 }); // not-policy: sufficient simulated disk
      const readyLine = ready.lines.find((l) => l.id === `device:${pad.id}`)?.text ?? '';
      assert.ok(readyLine.includes('19%') && readyLine.includes('not locked to app'), `Expected check to show charge and unlocked state; observed ${readyLine}`);
      for (const [t, charge] of [[3, 22], [4, 19], [5, 20], [6, 19], [7, 18]] as const) await send(pad, t, { charge, charging: false, locked: true }); // not-policy: falling and threshold-chatter samples
      assert.equal(notices.length, 1, `Expected one host line after falling below 20%; observed ${JSON.stringify(notices)}`);
      assert.ok(notices[0]?.includes('Tablet') && notices[0]?.includes('19%'), `Expected tablet and 19% in host line; observed ${JSON.stringify(notices)}`);
      devices = await list(); tablet = devices.find((d) => d.id === pad.id)!;
      assert.deepEqual(tablet.condition, { charge: 18, charging: false, locked: true }, `Expected last charge and locked state; observed ${JSON.stringify(tablet)}`);
      assert.equal(devices.find((d) => d.id === silent.id)?.condition, undefined, `Expected silent device still without condition; observed ${JSON.stringify(devices)}`);
      assert.ok(pad.pongs.includes(7), `Expected pong to tablet for last ping; observed ${JSON.stringify(pad.pongs)}`); // not-policy: sample message id
      assert.ok(!JSON.stringify(pad.news).includes('battery') && !JSON.stringify(silent.news).includes('battery'), `Expected no host notice on guest devices; observed ${JSON.stringify({ pad: pad.news, silent: silent.news })}`);
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { for (const f of undo.reverse()) f(); if (oldConfig && oldSource) setElanousConfigDir(oldConfig, oldSource); else resetElanousConfigDir(); _setPushSubsPathForTest(null); }
  },
}];
