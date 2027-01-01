import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { deviceLine, type LineNews } from '../../../device-door/device-line.js';
import { createDeviceList, doorKeys } from '../../../device-door/device-list.js';
import { createDeviceDoor } from '../../../device-door/door.js';
import { createElanousSources } from '../../../device-door/elanous-sources.js';
import { installedGraphs } from '../../../exec-requests/planner.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { getElanousConfigDir, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { _setPushSubsPathForTest } from '../../../web-push/subscriptions.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PHONE-SHORTCUT-WELCOMES-GUESTS',
  title: 'A phone greets both screens through the device door',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'phone-shortcut'); mkdirSync(root, { recursive: true });
    const oldSource = getElanousConfigDirOverrideSource(), oldConfig = oldSource ? getElanousConfigDir() : undefined;
    const undo: (() => void)[] = [];
    setElanousConfigDir(root); _setPushSubsPathForTest(join(root, 'no-subscriptions.json'));
    try {
      let source: string;
      try { source = ctx.readProduct('apps/stage-devices/apple/Pad/Greet.swift'); }
      catch (error) { throw new Error(`expected a wired App Intent; observed no readable Pad/Greet.swift: ${String(error)}`); }
      assert.ok(source.includes('Greeting.run') && source.includes('door.told.greet'), 'expected the App Intent to invoke Greeting and the device door; observed missing wiring');
      const wait = async <T>(find: () => T | undefined | false, expected: string): Promise<T> => {
        // not-policy: bound asynchronous local socket setup; wait-reason: the door must finish its handshake.
        for (let n = 0; n < 600; n += 1) { const value = find(); if (value) return value; await Bun.sleep(10); }
        throw new Error(`expected ${expected}; observed no matching message`);
      };
      const all = await installedGraphs();
      const runner = new ExecRequestRunner({ root, store: new ExecRequestStore(root), graphs: async () => all, callLLM: async () => { throw new Error('unexpected AI call'); } });
      const door = createDeviceDoor({ keys: await doorKeys(root), devices: createDeviceList(root), lookMs: 15, sources: createElanousSources({ runner, ledger: new DecisionLedger({ stateDir: root }), root, configDir: root }) }); // not-policy: local test polling interval
      undo.push(() => door.close());
      const address = `127.0.0.1:${door.listen('127.0.0.1', 0)}`;
      const connect = async (kind: 'phone' | 'lg', name: string) => {
        const news: LineNews[] = [];
        const line = deviceLine({ address, kind, name, news: m => news.push(m) }); undo.push(line.stop);
        const digits = await wait(() => news.find(m => m.k === 'digits'), `${name} pairing digits`);
        const accepted = door.accept((digits as { digits: string }).digits, { may: ['see', 'say'], titles: true, answers: true });
        assert.ok(accepted.ok, `expected ${name} to join; observed ${JSON.stringify(accepted)}`);
        await wait(() => news.find(m => m.k === 'welcome'), `${name} welcome`);
        return { line, news };
      };
      const first = await connect('lg', 'first screen'), second = await connect('lg', 'second screen'), phone = await connect('phone', 'host phone');
      const sent = phone.line.send({ k: 'greet', id: 'shortcut-greet' });
      assert.equal(sent, true, `expected one greeting frame to be sent; observed ${sent}`);
      const answer = await wait(() => phone.news.find(m => (m.k === 'ok' || m.k === 'no') && m.id === 'shortcut-greet'), 'greeting acknowledgment');
      assert.equal(answer.k, 'ok', `expected greeting accepted; observed ${JSON.stringify(answer)}`);
      for (const [name, screen] of [['first', first], ['second', second]] as const) {
        const received = await wait(() => screen.news.find(m => (m as unknown as { k: string }).k === 'near'), `${name} screen greeting`);
        assert.equal((received as unknown as { text?: string }).text, '어서 오세요', `expected ${name} screen to greet; observed ${JSON.stringify(received)}`);
      }
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { for (const f of undo.reverse()) f(); if (oldConfig && oldSource) setElanousConfigDir(oldConfig, oldSource); else resetElanousConfigDir(); _setPushSubsPathForTest(null); }
  },
}];
