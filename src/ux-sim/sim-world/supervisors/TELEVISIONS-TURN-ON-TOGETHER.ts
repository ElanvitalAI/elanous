import { mkdirSync, readFileSync } from 'node:fs';
import { Command } from 'commander';
import { JSDOM } from 'jsdom';
import { registerHomeCommands } from '../../../cli/home-cli.js';
import { join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { deviceLine, type KeptKey, type LineNews } from '../../../device-door/device-line.js';
import { createDeviceList, doorKeys } from '../../../device-door/device-list.js';
import { createDeviceDoor } from '../../../device-door/door.js';
import { createElanousSources } from '../../../device-door/elanous-sources.js';
import { getElanousConfigDir, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { type TvOutside } from '../../../home/tv.js';
import { currentBackendId, getSecretAsync, useBackend } from '../../../nexus/config/secrets/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'TELEVISIONS-TURN-ON-TOGETHER';
const macs = ['aa:bb:cc:dd:ee:01', 'aa:bb:cc:dd:ee:02', 'aa:bb:cc:dd:ee:03']; // not-policy: three fictional televisions
const names = ['거실', '주방', '방'];
const keys = ['tv-private-0', 'tv-private-1', 'tv-private-2'];
function check(ok: boolean, label: string, expected: unknown, observed: unknown): void {
  if (!ok) throw new Error(`${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'Three televisions wake together and their pages reach the real door',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'televisions'); mkdirSync(root, { recursive: true });
    const source = getElanousConfigDirOverrideSource(), previous = source ? getElanousConfigDir() : undefined, backend = currentBackendId();
    setElanousConfigDir(root); useBackend('file');
    const undo: (() => void)[] = [];
    try {
      const runner = new ExecRequestRunner({ root, store: new ExecRequestStore(root), graphs: async () => [], callLLM: async () => '{}' });
      const door = createDeviceDoor({ keys: await doorKeys(root), devices: createDeviceList(root), lookMs: 15, sources: createElanousSources({ runner, ledger: new DecisionLedger({ stateDir: root }), root, configDir: root }) }); // not-policy: short local observation interval
      undo.push(() => door.close());
      const address = `127.0.0.1:${door.listen('127.0.0.1', 0)}`;
      const wait = async <T>(get: () => T | undefined, label: string): Promise<T> => {
        for (let n = 0; n < 600; n++) { const value = get(); if (value !== undefined) return value; await Bun.sleep(10); } // not-policy: local handshake bound. // wait-reason: await real door handshake
        throw new Error(`${label}: expected a real door message, observed none`);
      };
      const kept: KeptKey[] = [];
      for (let n = 0; n < names.length; n++) {
        const news: LineNews[] = [];
        const line = deviceLine({ address, kind: n === 0 ? 'lg' : 'samsung', name: names[n]!, news: m => news.push(m) });
        undo.push(line.stop);
        const digits = await wait(() => news.find(m => m.k === 'digits'), 'pairing digits');
        if (digits.k !== 'digits') throw new Error('pairing digits: expected digits, observed another message');
        const admitted = door.accept(digits.digits, { may: ['see'], titles: false, answers: false });
        check(admitted.ok, 'page admission', true, admitted.ok);
        const key = await wait(() => news.find(m => m.k === 'keep'), 'page key');
        if (key.k !== 'keep') throw new Error('page key: expected keep, observed another message');
        kept.push(key.kept);
        await wait(() => news.find(m => m.k === 'welcome'), 'first welcome');
        line.stop();
      }
      let pairing = 0, failing = false;
      const opened: string[] = [], woke: string[] = [], welcomes = new Set<string>();
      const outside: TvOutside = {
        async pair() { const n = pairing++; return { approved: true, mac: macs[n]!, brand: n === 0 ? 'lg' : 'samsung', key: keys[n]! }; },
        async wake(mac) {
          woke.push(mac); const n = macs.indexOf(mac);
          if (failing && n === 2) return new Promise<void>(() => {});
          await Bun.sleep(n === 0 ? 30 : 200); // not-policy: simulated 3 s and 20 s at 1/100 scale. // wait-reason: represent different wake times
        },
        async find(mac) { return mac === macs[0] ? '192.168.1.99' : undefined; },
        async open(tv, key) {
          const n = macs.indexOf(tv.mac); check(key === keys[n], 'key supplied to television', true, key === keys[n]);
          opened.push(tv.address);
          const page = new JSDOM('<!doctype html><body><nav></nav><main></main></body>', { url: `http://tv${n}.local/`, runScripts: 'outside-only' });
          undo.push(() => page.window.close());
          const win = page.window as any;
          if (n !== 0) win.tizen = {};
          win.localStorage.setItem('elanous-home', JSON.stringify(kept[n]));
          win.ELANOUS_LINE = { deviceLine: (options: Parameters<typeof deviceLine>[0]) => {
            const line = deviceLine({ ...options, news: message => {
              options.news(message);
              if (message.k === 'welcome' && win.HOME.cover === null) welcomes.add(tv.mac);
            } });
            undo.push(line.stop);
            return line;
          } };
          for (const file of ['gallery.js', 'home.js', 'mine.js']) win.eval(readFileSync(join(process.cwd(), 'apps/stage-devices/tv/home', file), 'utf8'));
        },
        async atDoor(tv) { await wait(() => welcomes.has(tv.mac) ? true : undefined, 'real door welcome'); },
      };
      const command = async (args: string[], deadlineMs: number): Promise<string[]> => {
        const output: string[] = [];
        const program = new Command();
        program.exitOverride();
        registerHomeCommands(program, undefined, { print: line => output.push(line) }, undefined, { outside, deadlineMs });
        await program.parseAsync(['home', 'tv', ...args], { from: 'user' });
        for (const key of keys) check(!output.some(line => line.includes(key)), 'C2 command output contains no key', false, output.some(line => line.includes(key)));
        return output;
      };
      for (let n = 0; n < names.length; n++) await command(['add', names[n]!, '--address', `192.168.1.${n + 2}`], 2000); // not-policy: local test deadline
      const list = await getSecretAsync('home.tv.list');
      for (let n = 0; n < keys.length; n++) {
        const saved = await getSecretAsync(`home.tv.key.${macs[n]!.replaceAll(':', '')}`);
        check(saved === keys[n], 'C2 key in secret store', true, saved === keys[n]);
        check(!list?.includes(keys[n]!), 'C2 list contains no key', false, !!list?.includes(keys[n]!));
        const deviceFile = readFileSync(join(root, 'devices.json'), 'utf8');
        check(!deviceFile.includes(keys[n]!), 'C2 device file contains no television key', false, deviceFile.includes(keys[n]!));
      }
      let commandEnded = false;
      const pending = command(['on'], 2000).then(result => { commandEnded = true; return result; }); // not-policy: local door handshake allowance. // wait-reason: stop a page that cannot reach the real door
      await Bun.sleep(50); // not-policy: simulated five seconds at 1/100 scale. // wait-reason: observe the command before the 20-second television wakes
      check(!commandEnded, 'C1 command waits for every page', false, commandEnded);
      const all = await pending;
      const expectedAll = names.map(name => `${name}: 켜짐`);
      check(JSON.stringify(all) === JSON.stringify(expectedAll) && welcomes.size === 3, 'C1 real door', { output: expectedAll, welcomes: 3 }, { output: all, welcomes: welcomes.size });
      check(opened.includes('192.168.1.99'), 'E2 changed address', '192.168.1.99', opened);
      welcomes.clear(); woke.length = 0; failing = true;
      const started = Date.now();
      const partial = await command(['on'], 600); // not-policy: simulated 60 seconds at 1/100 scale. // wait-reason: model a television that never wakes
      const elapsed = Date.now() - started;
      const expectedPartial = [`${names[0]}: 켜짐`, `${names[1]}: 켜짐`, `${names[2]}: 응답 없음`];
      check(JSON.stringify(partial) === JSON.stringify(expectedPartial), 'E1 U1 named timeout and other screens on', expectedPartial, partial);
      check(elapsed >= 600, 'E1 deadline elapsed', 'at least 600 ms (simulated minute)', elapsed); // not-policy: simulated minute at 1/100 scale
      check(welcomes.size === 2, 'E1 other pages at door', 2, welcomes.size); // not-policy: two responsive televisions
      check(woke.length === 3, 'U1 all wake attempts', 3, woke.length);
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { for (const stop of undo.reverse()) stop(); useBackend(backend); if (previous && source) setElanousConfigDir(previous, source); else resetElanousConfigDir(); }
  },
}];
